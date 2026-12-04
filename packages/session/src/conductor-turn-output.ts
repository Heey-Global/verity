import { SANDBOX_NOT_READY_ERROR_KIND, type AgentEvent } from '@verity/events';
import { isUsageLimitError, type RunResult } from './backend-contract.js';
import type { ConductorDeps } from './conductor-deps.js';
import { buildVisibleMediaRepairEvent } from './visible-media-repair.js';

interface TurnOutputDependencies {
  store: Pick<ConductorDeps['store'], 'getEventsAfter' | 'appendEvent'>;
  bus: ConductorDeps['bus'];
  isDeleting: (sessionId: string) => boolean;
}

/** Trailing stderr kept in the crash row the app shows when an agent dies silently.
 * Matches the technical-detail tail the app renders (`TECHNICAL_LIMIT` in
 * packages/mobile/src/ui/agentEvent.ts); more would be cut off there anyway. */
const CRASH_STDERR_EXCERPT_CHARS = 2000;

export function isExternalInterruptionExitCode(exitCode: number): boolean {
  // POSIX shells report signal exits as 128 + signal. SIGINT=2, SIGTERM=15.
  return exitCode === 130 || exitCode === 143;
}

/**
 * The `error` kinds that mean the TURN itself ended — a spawn/run failure or the
 * synthetic crash marker. The adapters ALSO emit per-line normalization errors
 * (`parse_error`, `adapter_schema_mismatch`, `adapter_invalid_event`) and the
 * sealed-store recovery error mid-stream WITHOUT ending the turn, so `t: 'error'`
 * alone must never be read as "the turn settled".
 *
 * `sandbox_not_ready` belongs here for the same reason `run_failed` does — the
 * turn is over either way, and recovery must not append a second terminal marker
 * beside it. What differs is only how it READS: the status projection badges it
 * `idle` instead of `crashed`, and it fires no crash push.
 */
export const TERMINAL_ERROR_KINDS: ReadonlySet<string> = new Set([
  'spawn_failed',
  'run_failed',
  'crashed',
  SANDBOX_NOT_READY_ERROR_KIND,
]);

/**
 * Whether an event settles the turn: a `result`, an operator `interrupted`, or an
 * `error` of a turn-terminal {@link TERMINAL_ERROR_KINDS} kind. Recovery uses this
 * (not a bare `t === 'error'`) so a mid-stream adapter error left in the tail by a
 * crash is NOT mistaken for a finished turn — that mistake would drop the
 * `interrupted` marker an abandoned turn needs (the CR-3 / stale-codex-resume bug).
 */
export function isTurnTerminalEvent(event: AgentEvent): boolean {
  return (
    event.t === 'result' ||
    event.t === 'interrupted' ||
    (event.t === 'error' && TERMINAL_ERROR_KINDS.has(event.kind))
  );
}

export class ConductorTurnOutput {
  constructor(private readonly deps: TurnOutputDependencies) {}

  /**
   * Persist + fan out the terminal `interrupted` marker for an operator-cancelled
   * turn (issue #79), so the transcript shows the turn ended by operator action
   * (any partial output before it stays). Same persist→publish path as the prompt.
   */
  async emitInterrupted(sessionId: string): Promise<void> {
    if (this.deps.isDeleting(sessionId)) return;
    const event = { t: 'interrupted' as const };
    const { seq, ts } = await this.deps.store.appendEvent(sessionId, event);
    this.deps.bus?.publish(sessionId, { seq, ts, event });
  }

  /**
   * Safety net: if a turn's backend process exits non-zero WITHOUT emitting a
   * terminal event (and wasn't operator-cancelled), the session would badge
   * `running` forever — e.g. codex crashing before `thread.started` writes no
   * `error`/`result` at all. Append a synthetic terminal `error` so EVERY
   * non-zero exit settles, whatever the backend did. No-op when the turn
   * succeeded, was operator-cancelled, or the backend already wrote a terminal
   * marker (result/error/interrupted) since `sinceSeq` (the pre-run event seq) —
   * so a backend that DOES report its own crash (e.g. claude) is never
   * double-marked.
   */
  async ensureTerminalMarker(
    sessionId: string,
    sinceSeq: number,
    result: RunResult,
  ): Promise<void> {
    if (this.deps.isDeleting(sessionId) || result.aborted || result.exitCode === 0) return;
    const after = await this.deps.store.getEventsAfter(sessionId, sinceSeq);
    const settled = after.some((e) => isTurnTerminalEvent(e.event));
    if (settled) return;
    if (isExternalInterruptionExitCode(result.exitCode)) {
      await this.emitInterrupted(sessionId);
      return;
    }
    // A provider refusal may close ACP before it can persist its own terminal
    // event. Keep that failure out of the crash row's diagnostic stderr tail.
    // Earlier refusals can precede an unrelated fatal error in the same stream.
    const lastErrorLine = result.stderr.trimEnd().split(/\r?\n/u).at(-1) ?? '';
    if (result.exitCode !== 137 && isUsageLimitError(lastErrorLine)) {
      for (const event of [
        { t: 'error', kind: 'usage_limit', message: 'Usage limit reached' },
        { t: 'status', state: 'completed' },
      ] as const) {
        const { seq, ts } = await this.deps.store.appendEvent(sessionId, event);
        this.deps.bus?.publish(sessionId, { seq, ts, event });
      }
      return;
    }
    // Long enough for an adapter's error line above the stack trace it prints
    // before exiting: Codex ACP reports a rejected app-server request as a Node
    // stack plus "Internal error", which alone filled the former 500 characters.
    const tail = result.stderr ? `: ${result.stderr.slice(-CRASH_STDERR_EXCERPT_CHARS)}` : '';
    const memoryGuardKill =
      result.exitCode === 137 && result.stderr.split(/\r?\n/u).includes('VERITY_MEMORY_GUARD_KILL');
    const event = {
      t: 'error' as const,
      kind: memoryGuardKill ? 'memory_limit' : 'crashed',
      message: memoryGuardKill
        ? 'Memory limit reached — the memory guard stopped the agent.'
        : result.exitCode === 137
          ? 'Agent was killed (SIGKILL, exit 137); possible memory pressure.'
          : `agent exited with code ${result.exitCode} without a terminal event${tail}`,
    };
    const { seq, ts } = await this.deps.store.appendEvent(sessionId, event);
    this.deps.bus?.publish(sessionId, { seq, ts, event });
  }

  async repairVisibleMediaOutput(
    sessionId: string,
    prompt: string,
    sinceSeq: number,
  ): Promise<void> {
    if (this.deps.isDeleting(sessionId)) return;
    const events = (await this.deps.store.getEventsAfter(sessionId, sinceSeq)).map((e) => e.event);
    const event = buildVisibleMediaRepairEvent(prompt, events);
    if (event === undefined) return;
    const { seq, ts } = await this.deps.store.appendEvent(sessionId, event);
    this.deps.bus?.publish(sessionId, { seq, ts, event });
  }
}
