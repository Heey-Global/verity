import type { AgentEvent, BrokeredGrantChannel } from '@verity/events';
import type { PermissionDecision, PermissionRequest } from '@verity/adapter-claude';
import type { Backend } from './backend.js';
import type { RunResult, RunTurnOptions } from './backend-contract.js';
import { SessionWriter } from './ingest.js';

const ZERO_USAGE = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
} as const;

/** The live window of a scripted turn, handed to {@link TurnScript.during}. */
interface ScriptedTurn {
  /** The turn's options, exactly as the Conductor built them. */
  readonly opts: RunTurnOptions;
  /** Persist one canonical event through the run's own writer. */
  write: (event: AgentEvent) => Promise<void>;
  /** Persist a chunk of assistant prose. */
  text: (delta: string) => Promise<void>;
  /** Raise a mid-turn permission prompt the way a real backend does (#27): record
   *  it in the transcript, surface it to the Conductor, and park the turn until the
   *  decision comes back (or the turn is aborted, which fails it safe to deny). */
  permission: (request: PermissionRequest) => Promise<PermissionDecision>;
}

/**
 * What one scripted run does between binding a session and settling.
 *
 * These tests used to drive a fake `claude` process and read the Conductor's
 * decisions back off the argv the native runner built from them. That runner went
 * with the native transport (ADR 0012) — and the seam it stood in for was always
 * one level up: what the Conductor owns is the {@link RunTurnOptions} it hands a
 * backend and the events that backend persists. Each transport's own translation
 * of those options is covered by that backend's tests.
 */
export interface TurnScript {
  /** Backend session id this run binds; defaults to the Verity session id it was
   *  asked to persist under. `null` binds nothing — the run that dies before the
   *  agent protocol ever names a session. */
  sessionId?: string | null;
  /** Model recorded on the `session` event; defaults to the turn's own. */
  model?: string;
  /** Prose persisted right after the bind. Omit for a turn that says nothing. */
  text?: string;
  /** Persist no terminal `result` — a run that ends mid-turn. */
  omitResult?: boolean;
  /** Stay in flight until the operator's cancel signal fires, then settle the way
   *  a killed agent does: no terminal `result`, `aborted`, 128 + SIGTERM. */
  abortable?: boolean;
  exitCode?: number;
  stderr?: string;
  failedBeforeExecution?: true;
  /** Transport {@link ScriptedTurn.permission} stamps on the prompts it raises
   *  (ADR 0014 D3). Defaults to the restricted `acp` channel; a script standing in
   *  for a backend that declares a native `runnerSupervisorBackend` must say so,
   *  or the persisted card and the channel the grant redeems on disagree. */
  grantChannel?: BrokeredGrantChannel;
  /** The live window: runs after the bind (and after {@link text}), before the
   *  turn settles. */
  during?: (turn: ScriptedTurn) => void | Promise<void>;
}

/**
 * Run one scripted turn through {@link SessionWriter} — the same writer every real
 * backend persists through, so session binding, the store-session-id remap, the
 * pre-init buffer, and persist-before-publish stay real rather than simulated.
 */
export async function runScript(opts: RunTurnOptions, script: TurnScript): Promise<RunResult> {
  const writer = new SessionWriter(
    opts.store,
    {
      ...(opts.bus !== undefined ? { bus: opts.bus } : {}),
      ...(opts.onSession !== undefined ? { onSession: opts.onSession } : {}),
    },
    opts.storeSessionId,
  );
  const turn: ScriptedTurn = {
    opts,
    write: (event) => writer.write(event),
    text: (delta) => writer.write({ t: 'text', delta }),
    permission: async (request) => {
      // Grant channel is the CALLER's transport (ADR 0014 D3) — the script's, since
      // it is the one standing in for a backend here.
      await writer.writePermission(request, script.grantChannel ?? 'acp');
      const denied: PermissionDecision = { behavior: 'deny', message: 'turn ended' };
      if (opts.onPermissionRequest === undefined) return denied;
      return new Promise<PermissionDecision>((resolve) => {
        opts.onPermissionRequest?.(request, resolve);
        opts.signal?.addEventListener('abort', () => resolve(denied), { once: true });
      });
    },
  };
  if (script.sessionId !== null) {
    await writer.write({
      t: 'session',
      id: script.sessionId ?? opts.resumeSessionId ?? opts.storeSessionId ?? 's1',
      model: script.model ?? opts.model ?? 'm',
      worktree: opts.worktree,
    });
  }
  if (script.text !== undefined) await turn.text(script.text);
  await script.during?.(turn);
  if (script.abortable === true) {
    await new Promise<void>((resolve) => {
      if (opts.signal?.aborted === true) resolve();
      else opts.signal?.addEventListener('abort', () => resolve(), { once: true });
    });
    await writer.finish();
    return { sessionId: writer.currentSessionId, exitCode: 143, stderr: '', aborted: true };
  }
  if (script.omitResult !== true) {
    await writer.write({ t: 'result', usage: ZERO_USAGE, stopReason: 'end_turn' });
  }
  await writer.finish();
  return {
    sessionId: writer.currentSessionId,
    exitCode: script.exitCode ?? 0,
    stderr: script.stderr ?? '',
    aborted: false,
    ...(script.failedBeforeExecution !== undefined ? { failedBeforeExecution: true } : {}),
  };
}

/** A backend that runs {@link runScript} for every turn and records the options it
 *  was handed. `script` may be a function to vary per attempt. */
export function scriptedBackend(
  script: TurnScript | ((opts: RunTurnOptions, attempt: number) => TurnScript) = {},
): { backend: Backend; calls: RunTurnOptions[]; last: () => RunTurnOptions } {
  const calls: RunTurnOptions[] = [];
  const backend: Backend = {
    run: (opts) => {
      calls.push(opts);
      return runScript(opts, typeof script === 'function' ? script(opts, calls.length) : script);
    },
  };
  return {
    backend,
    calls,
    last: () => {
      const options = calls.at(-1);
      if (options === undefined) throw new Error('backend was never run');
      return options;
    },
  };
}

/** What the user wrote, without the state Verity adds to the message (turn-state.ts). */
export function userText(opts: { prompt?: string | undefined }): string {
  return (opts.prompt ?? '').split('\n\n# Current Verity state')[0]!;
}
