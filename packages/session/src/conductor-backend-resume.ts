import type { Backend } from './backend.js';
import type { RunResult } from './backend-contract.js';
import { isNoSessionInitFailure } from './ingest.js';

/** One dispatch of a turn against a backend — the outcome plus what the retry
 *  paths need to decide whether to run another attempt. */
export interface BackendTurnAttempt {
  result: RunResult;
  backendSessionId: string | undefined;
  backend: Backend;
}

/** Claude's own wording when `--resume` names a conversation it does not have. */
const CLAUDE_MISSING_CONVERSATION = /No conversation found with session ID/i;
/** The ACP adapter's wording for the same thing. It answers `session/load` for a
 * conversation it cannot restore with JSON-RPC `-32002`, whose message carries the
 * requested id as the missing resource's uri. */
const ACP_RESOURCE_NOT_FOUND = /Resource not found:\s*(\S+)/i;

/**
 * True when `text` — a backend's stderr or a run failure's message — says the
 * conversation Verity tried to resume is gone.
 *
 * The ACP wording is accepted ONLY when it names the very id this turn resumed.
 * `-32002` is the adapter's generic answer for ANY missing resource, so treating
 * it as a stale-resume verdict on its own would discard a perfectly live thread
 * the moment some unrelated lookup failed. Claude's missing-conversation line is
 * unambiguous on its own and needs no such pin.
 */
function namesMissingConversation(text: string, resumeSessionId: string): boolean {
  if (CLAUDE_MISSING_CONVERSATION.test(text)) return true;
  return ACP_RESOURCE_NOT_FOUND.exec(text)?.[1] === resumeSessionId;
}
function isStaleCodexResume(result: RunResult, resumeSessionId: string): boolean {
  if (result.exitCode === 0 || result.aborted || result.executionObserved === true) return false;
  if (result.staleResume === true) return true;
  if (/thread\/resume failed|no rollout found for thread id/i.test(result.stderr)) return true;
  // codex-acp can accept the load of a thread it never materialized, from live
  // app-server state that is gone by the time the prompt starts the turn. Codex
  // then rejects `turn/start` for that very thread, so no turn ran and nothing
  // the cold retry repeats has happened yet. Any other thread id is not this.
  // The rejection reaches stderr as codex-acp logs it, or as the ACP error the
  // backend appends when the adapter answered the prompt instead of exiting.
  // That second form does not name the request; it is read as the prompt's
  // because a load refused this way is already a `staleResume` above, and
  // setup requests after the load do not look threads up by this id.
  const rejected = [
    `Prompt for session ${resumeSessionId} failed: Error: thread not found: ${resumeSessionId}`,
    `Internal error: thread not found: ${resumeSessionId}`,
  ];
  return result.stderr
    .split(/\r?\n/u)
    .some((line) => rejected.some((suffix) => line.trimEnd().endsWith(suffix)));
}

function isStaleClaudeResume(result: RunResult, resumeSessionId: string): boolean {
  if (result.aborted || result.executionObserved === true) return false;
  return namesMissingConversation(result.stderr, resumeSessionId);
}

/**
 * The same stale-resume verdict for a turn that failed hard instead of returning a
 * {@link RunResult}: the backend exited before `system/init`, so there is no stderr
 * to read except what the runner folded into the error. Keyed on the backend's own
 * "the conversation is gone" line, NOT on the missing init alone — that symptom is
 * also what a stream truncated after real work looks like, and re-running such a
 * turn would repeat its side effects.
 */
function isDeadClaudeResumeError(error: unknown, resumeSessionId: string): boolean {
  if (!isNoSessionInitFailure(error)) return false;
  return error instanceof Error && namesMissingConversation(error.message, resumeSessionId);
}

interface BackendResumeRecoveryOptions {
  sessionId: string;
  backendKind: string;
  resumeSessionId: string | undefined;
  execute: (resumeId: string | undefined) => Promise<BackendTurnAttempt>;
  clearBackendState: () => Promise<void>;
  markRetryRunning: () => Promise<void>;
  persistBackendState: (backendSessionId: string | undefined) => Promise<void>;
}

export async function runWithBackendResumeRecovery({
  sessionId,
  backendKind,
  resumeSessionId,
  execute,
  clearBackendState,
  markRetryRunning,
  persistBackendState,
}: BackendResumeRecoveryOptions): Promise<RunResult> {
  let first: BackendTurnAttempt;
  try {
    first = await execute(resumeSessionId);
  } catch (error) {
    // A resume that names a conversation the backend does not have never opens a
    // session: the backend prints its "No conversation found" line and exits before
    // `system/init`, so ingest THROWS instead of returning a RunResult — and the
    // stale-resume check below, which reads `result.stderr`, never runs. Without
    // this branch the session is wedged for good: every later turn re-resumes the
    // same dead id and fails identically.
    //
    // Gated on the backend's own "No conversation found" line (folded into the
    // error by the runner), not on the missing init alone: a stream truncated
    // after the backend had already acted presents the same symptom, and cold
    // retrying THAT would repeat its side effects. With the reason confirmed, the
    // backend provably never opened the conversation, so nothing can be repeated.
    if (
      backendKind !== 'claude' ||
      resumeSessionId === undefined ||
      !isDeadClaudeResumeError(error, resumeSessionId)
    ) {
      throw error;
    }
    await clearBackendState();
    await markRetryRunning();
    const retry = await execute(undefined);
    await persistBackendState(retry.backendSessionId);
    return retry.result;
  }
  if (
    backendKind === 'claude' &&
    resumeSessionId !== undefined &&
    isStaleClaudeResume(first.result, resumeSessionId)
  ) {
    first.backend.closeSession?.(resumeSessionId);
    await clearBackendState();
    await markRetryRunning();
    const retry = await execute(undefined);
    await persistBackendState(retry.backendSessionId);
    return retry.result;
  }

  // Codex reads BOTH signals into its own ladder below rather than letting the
  // neutral branch have them: that ladder tries the Verity session id before
  // giving up on a native thread, and a refused `session/load` whose stderr
  // happens not to match the phrasebook would otherwise skip straight to a cold
  // start and lose a conversation the second rung can still find.
  const codexStale =
    backendKind === 'codex' &&
    resumeSessionId !== undefined &&
    isStaleCodexResume(first.result, resumeSessionId);

  // The backend-neutral stale resume: the agent ANSWERED the resume with an error,
  // so the conversation this session is bound to is not one it can restore. Unlike
  // the two branches above, this needs no per-backend stderr phrasebook — the
  // backend reports it as {@link RunResult.staleResume} off the protocol itself.
  //
  // Without it such a session is wedged for good, because the bind is only ever
  // REPLACED by a later one and a refused resume mints no id to replace it with:
  // every subsequent turn re-resumes the same dead pointer and fails identically.
  // The case that made this concrete is a session bound before ADR 0012 Amendment 4
  // moved OpenCode onto ACP — those ids belong to the retired `opencode serve`
  // transport, and no `opencode acp` will ever know one — but nothing here is
  // specific to it: an agent that pruned its own history lands in the same place.
  //
  // Ordering: this sits after the two claude branches, which are gated on their
  // own backend and cannot both fire, and before `maybeAutoResume` further out,
  // which replays a `failedBeforeExecution` turn. Those two classifications are
  // disjoint by construction — `failedBeforeExecution` is an auth/quota refusal
  // read off stderr, `staleResume` an answered `resourceNotFound` — and the
  // backend tests pin it, but the ordering makes the overlap harmless anyway:
  // this cold retry runs first and its own result is what the replay sees.
  if (
    !codexStale &&
    resumeSessionId !== undefined &&
    first.result.staleResume === true &&
    first.result.executionObserved !== true
  ) {
    first.backend.closeSession?.(resumeSessionId);
    await clearBackendState();
    await markRetryRunning();
    const retry = await execute(undefined);
    await persistBackendState(retry.backendSessionId);
    return retry.result;
  }

  if (!codexStale) {
    await persistBackendState(first.backendSessionId);
    return first.result;
  }

  await clearBackendState();
  const retryResumeIds = resumeSessionId !== sessionId ? [sessionId, undefined] : [undefined];
  for (const retryResumeId of retryResumeIds) {
    // Re-anchor the in-flight marker PAST the discarded attempt's durably-persisted
    // events (its `session` + terminal `run_failed` error). Otherwise a crash mid-retry
    // leaves that superseded terminal error as the tail after the ORIGINAL anchor, and
    // recovery would read it as a settled turn instead of interrupting the abandoned one
    // (the stale-codex-resume hole this Phase-1 fix closes). Best-effort like every mark.
    await markRetryRunning();
    const retry = await execute(retryResumeId);
    if (retryResumeId !== undefined && isStaleCodexResume(retry.result, retryResumeId)) continue;
    await persistBackendState(retry.backendSessionId);
    return retry.result;
  }

  await persistBackendState(first.backendSessionId);
  return first.result;
}
