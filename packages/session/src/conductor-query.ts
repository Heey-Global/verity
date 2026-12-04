import { randomUUID } from 'node:crypto';
import type { AttachmentUpload } from '@verity/events';
import type { Backend } from './backend.js';
import type { ConductorDeps } from './conductor-deps.js';
import type { RunnerClientFactory } from './runner-contract.js';

/** Run a meta-query through a backend's native one-shot support when available,
 * otherwise through a transient supervised turn. The latter restores ACP-only
 * Claude auto-title/refinement without spawning `claude -p` in the Server. */
export async function queryWithBackend(
  deps: Pick<ConductorDeps, 'spawner' | 'command' | 'env' | 'runner' | 'store'>,
  runnerFor: RunnerClientFactory,
  backend: Backend,
  input: {
    prompt: string;
    cwd: string;
    model?: string | undefined;
    signal?: AbortSignal | undefined;
    toolless?: boolean | undefined;
    attachments?: readonly AttachmentUpload[] | undefined;
  },
  context: { sessionId: string | null; projectId: string | null; worktree: string },
): Promise<string | undefined> {
  const attachments = input.attachments ?? [];
  // Native one-shots take a prompt string only; answering an image request
  // without the image would return a confident, invented transcript.
  if (backend.query !== undefined && attachments.length === 0 && input.toolless !== true) {
    const direct = await backend.query({
      prompt: input.prompt,
      cwd: input.cwd,
      ...(input.model !== undefined ? { model: input.model } : {}),
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
      ...(deps.spawner !== undefined ? { spawner: deps.spawner } : {}),
      ...(deps.command !== undefined ? { command: deps.command } : {}),
      ...(deps.env !== undefined ? { env: deps.env } : {}),
    });
    if (direct !== undefined) return direct;
  }
  if (backend.runnerSupervisorBackend === undefined || deps.runner === undefined) {
    return undefined;
  }
  const chunks: string[] = [];
  const turnId = randomUUID();
  try {
    const runner = await runnerFor(backend, {
      ...context,
      ephemeralEventSink: (event) => {
        if (event.t === 'text' && event.parentToolId === undefined) chunks.push(event.delta);
      },
    });
    const turn = runner.startTurn(
      {
        store: deps.store,
        worktree: input.cwd,
        cwd: input.cwd,
        prompt: input.prompt,
        turnId,
        startCommandId: randomUUID(),
        storeSessionId: `query-${turnId}`,
        permissionMode: 'dontAsk',
        // Untrusted content must not gain project tools through a meta-query.
        ...(attachments.length > 0 || input.toolless === true
          ? { attachments, toolless: true }
          : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.signal !== undefined ? { signal: input.signal } : {}),
      },
      {},
    );
    const result = await turn.result;
    if (result.exitCode !== 0 || result.aborted) return undefined;
  } catch {
    return undefined;
  }
  const text = chunks.join('').trim();
  return text.length === 0 ? undefined : text;
}
