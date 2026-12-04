import {
  CHOICES_SYSTEM_PROMPT,
  DELEGATION_SYSTEM_PROMPT,
  MEMORY_SYSTEM_PROMPT,
  TERMINOLOGY_SYSTEM_PROMPT,
  VISIBLE_MEDIA_SYSTEM_PROMPT,
} from '@verity/events';
import { createIsolatedTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Conductor } from './conductor.js';
import type { RunTurnOptions } from './backend-contract.js';
import type { Backend } from './backend.js';
import { NoSessionInitError } from './ingest.js';

let ctx: TestDb;

beforeAll(async () => {
  ctx = await createIsolatedTestDb();
});

afterAll(async () => {
  await ctx.close();
});

beforeEach(async () => {
  await truncateAll(ctx.db);
});

describe('Conductor — backend session state', () => {
  it('stores backend ids and resumes with the backend id, not the Verity session id', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'codex/default' });
    const seen: RunTurnOptions[] = [];
    let n = 0;
    const codex: Backend = {
      run: async (opts) => {
        seen.push(opts);
        await opts.onSession?.(`thread_${++n}`);
        return { sessionId: opts.storeSessionId, exitCode: 0, stderr: '', aborted: false };
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      codexBackend: codex,
      worktreeExists: async () => true,
    });

    await conductor.sendTurn('s1', 'one');
    await conductor.sendTurn('s1', 'two');

    expect(seen[0]?.storeSessionId).toBe('s1');
    expect(seen[0]?.resumeSessionId).toBeUndefined();
    expect(seen[0]?.appendSystemPrompt).toContain(CHOICES_SYSTEM_PROMPT);
    expect(seen[0]?.appendSystemPrompt).toContain(DELEGATION_SYSTEM_PROMPT);
    expect(seen[0]?.appendSystemPrompt).toContain(MEMORY_SYSTEM_PROMPT);
    expect(seen[0]?.appendSystemPrompt).toContain(TERMINOLOGY_SYSTEM_PROMPT);
    expect(seen[0]?.appendSystemPrompt).toContain(VISIBLE_MEDIA_SYSTEM_PROMPT);
    expect(seen[1]?.storeSessionId).toBe('s1');
    expect(seen[1]?.resumeSessionId).toBe('thread_1');
    expect(seen[1]?.appendSystemPrompt).toContain(TERMINOLOGY_SYSTEM_PROMPT);
    expect(seen[1]?.appendSystemPrompt).toContain(VISIBLE_MEDIA_SYSTEM_PROMPT);
    expect(seen[1]?.appendSystemPrompt).not.toContain(MEMORY_SYSTEM_PROMPT);
    expect(await ctx.store.getSessionBackendState('s1', 'codex')).toMatchObject({
      backendSessionId: 'thread_2',
    });
  });

  it('clears a stale Codex backend id and retries with the Verity session id', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'codex/default' });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'codex',
      backendSessionId: 'missing_thread',
      contextSeq: 5,
    });
    const seenResumeIds: Array<string | undefined> = [];
    const codex: Backend = {
      run: async (opts) => {
        seenResumeIds.push(opts.resumeSessionId);
        if (opts.resumeSessionId === 'missing_thread') {
          return {
            sessionId: opts.resumeSessionId,
            exitCode: 1,
            stderr: 'Error: thread/resume failed: no rollout found for thread id missing_thread',
            aborted: false,
          };
        }
        await opts.onSession?.(opts.resumeSessionId ?? 'thread_fresh');
        return {
          sessionId: opts.resumeSessionId ?? 'thread_fresh',
          exitCode: 0,
          stderr: '',
          aborted: false,
        };
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      codexBackend: codex,
      worktreeExists: async () => true,
    });

    const result = await conductor.sendTurn('s1', 'resume');

    expect(result.exitCode).toBe(0);
    expect(seenResumeIds).toEqual(['missing_thread', 's1']);
    expect(await ctx.store.getSessionBackendState('s1', 'codex')).toMatchObject({
      backendSessionId: 's1',
    });
  });

  it('sends a Codex resume the ACP agent refused down the same ladder', async () => {
    // The neutral `staleResume` signal reaches Codex too, and it must not overtake
    // the ladder above: `codex-acp` answers a load it cannot serve with -32002, and
    // the second rung — resume by the Verity session id — still finds the rollouts
    // of sessions from before Codex minted its own thread ids. Short-circuiting to
    // a cold start there would discard a conversation that was still reachable.
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'codex/default' });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'codex',
      backendSessionId: 'missing_thread',
      contextSeq: 5,
    });
    const seenResumeIds: Array<string | undefined> = [];
    const codex: Backend = {
      run: async (opts) => {
        seenResumeIds.push(opts.resumeSessionId);
        if (opts.resumeSessionId === 'missing_thread') {
          // No phrasebook match: the protocol answered, the stderr did not say so.
          return {
            sessionId: undefined,
            exitCode: 1,
            stderr: 'Resource not found: missing_thread',
            aborted: false,
            staleResume: true,
          };
        }
        await opts.onSession?.(opts.resumeSessionId ?? 'thread_fresh');
        return {
          sessionId: opts.resumeSessionId ?? 'thread_fresh',
          exitCode: 0,
          stderr: '',
          aborted: false,
        };
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      codexBackend: codex,
      worktreeExists: async () => true,
    });

    const result = await conductor.sendTurn('s1', 'resume');

    expect(result.exitCode).toBe(0);
    expect(seenResumeIds).toEqual(['missing_thread', 's1']);
    expect(await ctx.store.getSessionBackendState('s1', 'codex')).toMatchObject({
      backendSessionId: 's1',
    });
  });

  // A Codex thread whose first turn died before its prompt has no rollout, and
  // neither does the Verity id the second rung tries. codex-acp reports both only
  // through `staleResume`; the ladder has to reach the cold start, or the session
  // stays bound to a thread no turn can ever load.
  it('cold-starts Codex when the Verity id is just as unknown as the bound thread', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'codex/default' });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'codex',
      backendSessionId: 'unmaterialized_thread',
      contextSeq: 5,
    });
    const seenResumeIds: Array<string | undefined> = [];
    const codex: Backend = {
      run: async (opts) => {
        seenResumeIds.push(opts.resumeSessionId);
        if (opts.resumeSessionId !== undefined) {
          return {
            sessionId: undefined,
            exitCode: 1,
            stderr: 'Internal error',
            aborted: false,
            staleResume: true,
          };
        }
        await opts.onSession?.('thread_fresh');
        return { sessionId: 'thread_fresh', exitCode: 0, stderr: '', aborted: false };
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      codexBackend: codex,
      worktreeExists: async () => true,
    });

    const result = await conductor.sendTurn('s1', 'resume');

    expect(result.exitCode).toBe(0);
    expect(seenResumeIds).toEqual(['unmaterialized_thread', 's1', undefined]);
    expect(await ctx.store.getSessionBackendState('s1', 'codex')).toMatchObject({
      backendSessionId: 'thread_fresh',
    });
  });

  // codex-acp can accept the load of a thread it never materialized and only fail
  // when the prompt starts the turn. That rejection names the bound thread, so no
  // turn ran in it; the same message about another thread is a different failure.
  it.each(
    (['adapter log', 'ACP error'] as const).flatMap((shape) => [
      [shape, 'the bound thread', 'dead_thread', ['dead_thread', 's1', undefined], 'thread_fresh'],
      [shape, 'another thread', 'other_thread', ['dead_thread'], 'dead_thread'],
      // A longer id that merely starts with the bound one is still another thread.
      [shape, 'a thread named after it', 'dead_thread_2', ['dead_thread'], 'dead_thread'],
    ]) as Array<['adapter log' | 'ACP error', string, string, Array<string | undefined>, string]>,
  )(
    'treats a Codex prompt rejected (%s) for %s accordingly',
    async (shape, _label, missing, expectedResumeIds, expectedBinding) => {
      await ctx.store.createSession({
        sessionId: 's1',
        worktree: '/wt/s1',
        model: 'codex/default',
      });
      await ctx.store.upsertSessionBackendState({
        sessionId: 's1',
        backend: 'codex',
        backendSessionId: 'dead_thread',
        contextSeq: 5,
      });
      const seenResumeIds: Array<string | undefined> = [];
      const codex: Backend = {
        run: async (opts) => {
          seenResumeIds.push(opts.resumeSessionId);
          if (opts.resumeSessionId === 'dead_thread') {
            await opts.onSession?.('dead_thread');
            return {
              sessionId: 'dead_thread',
              exitCode: 1,
              stderr:
                shape === 'adapter log'
                  ? [
                      `[SYSTEM_ERROR] Prompt for session dead_thread failed: Error: thread not found: ${missing}`,
                      `Error: thread not found: ${missing}`,
                      '    at handleResponse (file:///codex-acp/dist/index.js:2409:40)',
                      '',
                      'Internal error',
                    ].join('\n')
                  : // The adapter answered the prompt, and the backend appended the
                    // ACP error with its details, as it does since codex-acp put the
                    // reason in `data.details` only.
                    `\nInternal error: thread not found: ${missing}`,
              aborted: false,
            };
          }
          if (opts.resumeSessionId === 's1') {
            return {
              sessionId: undefined,
              exitCode: 1,
              stderr: 'Internal error',
              aborted: false,
              staleResume: true,
            };
          }
          await opts.onSession?.('thread_fresh');
          return { sessionId: 'thread_fresh', exitCode: 0, stderr: '', aborted: false };
        },
      };
      const conductor = new Conductor({
        store: ctx.store,
        codexBackend: codex,
        worktreeExists: async () => true,
      });

      await conductor.sendTurn('s1', 'resume');

      expect(seenResumeIds).toEqual(expectedResumeIds);
      expect(await ctx.store.getSessionBackendState('s1', 'codex')).toMatchObject({
        backendSessionId: expectedBinding,
      });
    },
  );

  it('clears a stale Claude backend id and cold-starts with DB handoff context', async () => {
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
    });
    await ctx.store.appendEvent('s1', { t: 'prompt', text: 'die kuh heißt rosa' });
    const seq = (await ctx.store.appendEvent('s1', { t: 'text', delta: 'Notiert.' })).seq;
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'claude',
      backendSessionId: 'missing-claude-thread',
      contextSeq: seq,
    });

    const seenResumeIds: Array<string | undefined> = [];
    const seenPrompts: string[] = [];
    const closedSessionIds: string[] = [];
    const claude: Backend = {
      run: async (opts) => {
        seenResumeIds.push(opts.resumeSessionId);
        seenPrompts.push(opts.prompt ?? '');
        if (opts.resumeSessionId === 'missing-claude-thread') {
          return {
            sessionId: 's1',
            exitCode: 0,
            stderr: 'No conversation found with session ID: missing-claude-thread',
            aborted: false,
          };
        }
        await opts.onSession?.('fresh-claude-thread');
        return { sessionId: 'fresh-claude-thread', exitCode: 0, stderr: '', aborted: false };
      },
      closeSession: (sessionId) => {
        closedSessionIds.push(sessionId);
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: claude,
      worktreeExists: async () => true,
    });

    const result = await conductor.sendTurn('s1', 'wie heißt die kuh?');

    expect(result.exitCode).toBe(0);
    expect(seenResumeIds).toEqual(['missing-claude-thread', undefined]);
    expect(closedSessionIds).toEqual(['missing-claude-thread']);
    expect(seenPrompts[1]).toContain('die kuh heißt rosa');
    expect(seenPrompts[1]).toContain('wie heißt die kuh?');
    expect(await ctx.store.getSessionBackendState('s1', 'claude')).toMatchObject({
      backendSessionId: 'fresh-claude-thread',
    });
  });

  it('clears a Claude thread the ACP adapter answers with `Resource not found`', async () => {
    // Same wedge as the test above, reached through the ACP transport instead of
    // the native CLI: `session/load` for a conversation the adapter cannot restore
    // is refused with JSON-RPC -32002, never with Claude's own "No conversation
    // found" line. Recognizing only the CLI wording leaves every ACP session that
    // outlives its adapter state resuming the same dead id forever.
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
    });
    await ctx.store.appendEvent('s1', { t: 'prompt', text: 'die kuh heißt rosa' });
    const seq = (await ctx.store.appendEvent('s1', { t: 'text', delta: 'Notiert.' })).seq;
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'claude',
      backendSessionId: 'missing-acp-thread',
      contextSeq: seq,
    });

    const seenResumeIds: Array<string | undefined> = [];
    const seenPrompts: string[] = [];
    const claude: Backend = {
      run: async (opts) => {
        seenResumeIds.push(opts.resumeSessionId);
        seenPrompts.push(opts.prompt ?? '');
        if (opts.resumeSessionId === 'missing-acp-thread') {
          // What the adapter really reports, including the echoed bind that made
          // the conductor re-pin the dead pointer before this fix.
          return {
            sessionId: 'missing-acp-thread',
            exitCode: 1,
            stderr: 'Resource not found: missing-acp-thread',
            aborted: false,
          };
        }
        await opts.onSession?.('fresh-acp-thread');
        return { sessionId: 'fresh-acp-thread', exitCode: 0, stderr: '', aborted: false };
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: claude,
      worktreeExists: async () => true,
    });

    const result = await conductor.sendTurn('s1', 'wie heißt die kuh?');

    expect(result.exitCode).toBe(0);
    expect(seenResumeIds).toEqual(['missing-acp-thread', undefined]);
    // The cold retry carries the whole prior transcript, so nothing is lost.
    expect(seenPrompts[1]).toContain('die kuh heißt rosa');
    expect(await ctx.store.getSessionBackendState('s1', 'claude')).toMatchObject({
      backendSessionId: 'fresh-acp-thread',
    });
  });

  it('keeps a live thread when `Resource not found` names something else', async () => {
    // -32002 is the ACP adapter's answer for ANY missing resource — a file, an
    // MCP server, another session. Reading it as a stale-resume verdict on its own
    // would throw away a healthy conversation on an unrelated lookup failure.
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
    });
    const seq = (await ctx.store.appendEvent('s1', { t: 'text', delta: 'Notiert.' })).seq;
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'claude',
      backendSessionId: 'live-acp-thread',
      contextSeq: seq,
    });

    const seenResumeIds: Array<string | undefined> = [];
    const claude: Backend = {
      run: async (opts) => {
        seenResumeIds.push(opts.resumeSessionId);
        await opts.onSession?.('live-acp-thread');
        return {
          sessionId: 'live-acp-thread',
          exitCode: 1,
          stderr: 'Resource not found: file:///wt/s1/missing.md',
          aborted: false,
        };
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: claude,
      worktreeExists: async () => true,
    });

    await conductor.sendTurn('s1', 'lies die datei');

    expect(seenResumeIds).toEqual(['live-acp-thread']);
    expect(await ctx.store.getSessionBackendState('s1', 'claude')).toMatchObject({
      backendSessionId: 'live-acp-thread',
    });
  });

  it('clears a pre-ACP OpenCode bind the ACP agent cannot load and starts cold', async () => {
    // The upgrade case for ADR 0012 Amendment 4. Sessions that ran on the retired
    // `opencode serve` transport carry a bind minted by that server, and no
    // `opencode acp` process will ever know one — so without a recovery path the
    // first post-upgrade turn wedges the session permanently: the refused resume
    // mints no id, so the dead bind is never replaced, and every later turn repeats.
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'deepinfra/zai-org/GLM-5.2',
    });
    await ctx.store.appendEvent('s1', { t: 'prompt', text: 'die kuh heißt rosa' });
    const seq = (await ctx.store.appendEvent('s1', { t: 'text', delta: 'Notiert.' })).seq;
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'opencode',
      backendSessionId: 'ses_legacy_http',
      contextSeq: seq,
    });

    const seenResumeIds: Array<string | undefined> = [];
    const seenPrompts: string[] = [];
    const openCode: Backend = {
      run: async (opts) => {
        seenResumeIds.push(opts.resumeSessionId);
        seenPrompts.push(opts.prompt ?? '');
        if (opts.resumeSessionId !== undefined) {
          // What `runAcpTurn` reports for an ANSWERED `session/load` refusal: no
          // bind, and the protocol-level verdict that the conversation is gone.
          return {
            sessionId: undefined,
            exitCode: 1,
            stderr: 'Resource not found: ses_legacy_http',
            aborted: false,
            staleResume: true,
          };
        }
        await opts.onSession?.('opencode-session-fresh');
        return { sessionId: 'opencode-session-fresh', exitCode: 0, stderr: '', aborted: false };
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      openCodeBackend: openCode,
      worktreeExists: async () => true,
    });

    const result = await conductor.sendTurn('s1', 'wie heißt die kuh?');

    expect(result.exitCode).toBe(0);
    expect(seenResumeIds).toEqual(['ses_legacy_http', undefined]);
    // Cold, but not amnesiac: the retry carries the prior transcript as handoff
    // context, so the operator's session keeps its history across the transport
    // change even though the agent-side conversation could not be restored.
    expect(seenPrompts[1]).toContain('die kuh heißt rosa');
    // Rebound to the ACP id, which also proves the row was cleared rather than
    // merely bypassed — the routing key stays `opencode`, the conductor's backend
    // key, which the transport change did not move.
    expect(await ctx.store.getSessionBackendState('s1', 'opencode')).toMatchObject({
      backendSessionId: 'opencode-session-fresh',
    });
  });

  it('keeps an OpenCode bind when the adapter fails without refusing the resume', async () => {
    // No `staleResume`: the run failed for some other reason, and discarding a live
    // conversation over an unrelated crash would silently drop the agent's context.
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'deepinfra/zai-org/GLM-5.2',
    });
    const seq = (await ctx.store.appendEvent('s1', { t: 'text', delta: 'Notiert.' })).seq;
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'opencode',
      backendSessionId: 'opencode-session-live',
      contextSeq: seq,
    });

    const seenResumeIds: Array<string | undefined> = [];
    const openCode: Backend = {
      run: async (opts) => {
        seenResumeIds.push(opts.resumeSessionId);
        return {
          sessionId: 'opencode-session-live',
          exitCode: 1,
          stderr: 'opencode-acp exited unexpectedly',
          aborted: false,
        };
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      openCodeBackend: openCode,
      worktreeExists: async () => true,
    });

    await conductor.sendTurn('s1', 'noch mal');

    expect(seenResumeIds).toEqual(['opencode-session-live']);
    expect(await ctx.store.getSessionBackendState('s1', 'opencode')).toMatchObject({
      backendSessionId: 'opencode-session-live',
    });
  });

  it('cold-starts a Claude turn whose ACP agent refused the load', async () => {
    // The neutral branch is not OpenCode's: `claude-acp` reports the same refusal
    // over the same protocol, and the stderr phrasebook above does not catch it —
    // a JSON-RPC `resourceNotFound` need not repeat the id the way the CLI's "No
    // conversation found with session ID: …" line does. Without this the session
    // is wedged: no bind is minted to replace the dead one, so every later turn
    // re-resumes it and fails the same way.
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
    });
    await ctx.store.appendEvent('s1', { t: 'prompt', text: 'die kuh heißt rosa' });
    const seq = (await ctx.store.appendEvent('s1', { t: 'text', delta: 'Notiert.' })).seq;
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'claude',
      backendSessionId: 'missing-claude-thread',
      contextSeq: seq,
    });

    const seenResumeIds: Array<string | undefined> = [];
    const seenPrompts: string[] = [];
    const claude: Backend = {
      run: async (opts) => {
        seenResumeIds.push(opts.resumeSessionId);
        seenPrompts.push(opts.prompt ?? '');
        if (opts.resumeSessionId !== undefined) {
          return {
            sessionId: undefined,
            exitCode: 1,
            stderr: 'Resource not found',
            aborted: false,
            staleResume: true,
          };
        }
        await opts.onSession?.('fresh-claude-thread');
        return { sessionId: 'fresh-claude-thread', exitCode: 0, stderr: '', aborted: false };
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: claude,
      worktreeExists: async () => true,
    });

    const result = await conductor.sendTurn('s1', 'wie heißt die kuh?');

    expect(result.exitCode).toBe(0);
    expect(seenResumeIds).toEqual(['missing-claude-thread', undefined]);
    // The refusal came before the prompt was ever delivered, so the retry repeats
    // nothing — and it carries the transcript, so the session keeps its history.
    expect(seenPrompts[1]).toContain('die kuh heißt rosa');
    expect(await ctx.store.getSessionBackendState('s1', 'claude')).toMatchObject({
      backendSessionId: 'fresh-claude-thread',
    });
  });

  it('does not bind a guessed resume id that a failed turn merely echoed back', async () => {
    // With no recorded cursor a Claude-origin session resumes its own canonical id
    // as a guess. A backend that fails while echoing that guess back as its
    // `sessionId` has told us nothing — writing it down as the bind promotes the
    // guess to a recorded fact and pins later turns to a thread nobody opened.
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
    });
    await ctx.store.appendEvent('s1', {
      t: 'session',
      id: 's1',
      model: 'claude-opus-4-8',
      worktree: '/wt/s1',
    });

    const claude: Backend = {
      run: async (opts) => ({
        sessionId: opts.resumeSessionId,
        exitCode: 1,
        stderr: 'the gateway hung up',
        aborted: false,
      }),
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: claude,
      worktreeExists: async () => true,
    });

    await conductor.sendTurn('s1', 'sag was');

    expect(await ctx.store.getSessionBackendState('s1', 'claude')).toBeUndefined();
  });

  it('cold-starts when a resume dies before the backend ever opens a session', async () => {
    // The backend prints "No conversation found" and exits before `system/init`, so
    // ingest THROWS instead of returning a RunResult — the stderr-based stale check
    // above never sees it. Without recovery the session is wedged for good: every
    // later turn re-resumes the same dead id and fails identically.
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
    });
    await ctx.store.appendEvent('s1', { t: 'prompt', text: 'die kuh heißt rosa' });
    const seq = (await ctx.store.appendEvent('s1', { t: 'text', delta: 'Notiert.' })).seq;
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'claude',
      backendSessionId: 'missing-claude-thread',
      contextSeq: seq,
    });

    const seenResumeIds: Array<string | undefined> = [];
    const seenPrompts: string[] = [];
    const claude: Backend = {
      run: async (opts) => {
        seenResumeIds.push(opts.resumeSessionId);
        seenPrompts.push(opts.prompt ?? '');
        if (opts.resumeSessionId === 'missing-claude-thread') {
          // The reason folded in behind the symptom, the way a transport that
          // reconstructs failures from their text alone delivers it.
          throw new NoSessionInitError(
            'stream ended with 2 event(s) but no session init\n' +
              'No conversation found with session ID: missing-claude-thread',
          );
        }
        await opts.onSession?.('fresh-claude-thread');
        return { sessionId: 'fresh-claude-thread', exitCode: 0, stderr: '', aborted: false };
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: claude,
      worktreeExists: async () => true,
    });

    const result = await conductor.sendTurn('s1', 'wie heißt die kuh?');

    expect(result.exitCode).toBe(0);
    expect(seenResumeIds).toEqual(['missing-claude-thread', undefined]);
    expect(seenPrompts[1]).toContain('die kuh heißt rosa'); // the cold start carries the history
    expect(await ctx.store.getSessionBackendState('s1', 'claude')).toMatchObject({
      backendSessionId: 'fresh-claude-thread',
    });
  });

  it('recovers when the no-init failure arrives as a plain Error across the transport', async () => {
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
    });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'claude',
      backendSessionId: 'missing-claude-thread',
      contextSeq: 0,
    });
    const seenResumeIds: Array<string | undefined> = [];
    const claude: Backend = {
      run: async (opts) => {
        seenResumeIds.push(opts.resumeSessionId);
        if (opts.resumeSessionId !== undefined) {
          // Reconstructed from its message by the runner transport — no class identity,
          // so the stderr the runner folded in is all that carries the reason across.
          throw new Error(
            'stream ended with 2 event(s) but no session init\n' +
              'No conversation found with session ID: missing-claude-thread',
          );
        }
        await opts.onSession?.('fresh-claude-thread');
        return { sessionId: 'fresh-claude-thread', exitCode: 0, stderr: '', aborted: false };
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: claude,
      worktreeExists: async () => true,
    });

    expect((await conductor.sendTurn('s1', 'weiter')).exitCode).toBe(0);
    expect(seenResumeIds).toEqual(['missing-claude-thread', undefined]);
  });

  it('lets an unrelated failure through instead of silently re-running the turn', async () => {
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
    });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'claude',
      backendSessionId: 'live-claude-thread',
      contextSeq: 0,
    });
    let runs = 0;
    const claude: Backend = {
      run: async () => {
        runs += 1;
        throw new Error('disk on fire');
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: claude,
      worktreeExists: async () => true,
    });

    await expect(conductor.sendTurn('s1', 'weiter')).rejects.toThrow('disk on fire');
    expect(runs).toBe(1); // no cold retry — that turn may well have done work
  });

  it('does not re-run a no-init failure that never names a missing conversation', async () => {
    // Truncated output from a backend that had already acted looks exactly like a
    // dead resume from the ingest side. Without the backend's own "No conversation
    // found" line there is no evidence the turn did nothing, so it must not be
    // repeated — a duplicated turn re-applies whatever the first one did.
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
    });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'claude',
      backendSessionId: 'live-claude-thread',
      contextSeq: 0,
    });
    let runs = 0;
    const claude: Backend = {
      run: async () => {
        runs += 1;
        throw new NoSessionInitError('stream ended with 7 event(s) but no session init');
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: claude,
      worktreeExists: async () => true,
    });

    await expect(conductor.sendTurn('s1', 'weiter')).rejects.toThrow('no session init');
    expect(runs).toBe(1);
    // The pointer stays put: nothing proved it stale.
    expect(await ctx.store.getSessionBackendState('s1', 'claude')).toMatchObject({
      backendSessionId: 'live-claude-thread',
    });
  });

  it('records the backend session id as soon as it binds, not only when the turn settles', async () => {
    // A turn killed mid-flight (sandbox rebuild) must not leave the session without a
    // pointer to its backend thread — that absence is what makes the resume fallback
    // fall back to guessing the store id.
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
    });
    const claude: Backend = {
      run: async (opts) => {
        await opts.onSession?.('claude-thread-1');
        throw new Error('sandbox rebuilt mid-turn');
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: claude,
      worktreeExists: async () => true,
    });

    await expect(conductor.sendTurn('s1', 'los')).rejects.toThrow('sandbox rebuilt mid-turn');
    await vi.waitFor(async () => {
      expect(await ctx.store.getSessionBackendState('s1', 'claude')).toMatchObject({
        backendSessionId: 'claude-thread-1',
      });
    });
  });

  it('does not let the discarded attempt’s bind write outlive the clear that drops it', async () => {
    // The bind write from `onSession` is fire-and-forget and does a `latestEventSeq`
    // round-trip before it lands, so it is still open when the stale resume is
    // detected. A delete issued past it would be undone by that late upsert — the
    // session would be re-pinned to the id recovery just discarded, i.e. wedged by
    // the very mechanism meant to unwedge it.
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
    });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'claude',
      backendSessionId: 'doomed-thread',
      contextSeq: 0,
    });

    const ops: string[] = [];
    const upsert = ctx.store.upsertSessionBackendState.bind(ctx.store);
    const remove = ctx.store.deleteSessionBackendState.bind(ctx.store);
    vi.spyOn(ctx.store, 'upsertSessionBackendState').mockImplementation(async (row) => {
      const displaced = await upsert(row);
      ops.push(`upsert:${row.backendSessionId}`);
      return displaced;
    });
    vi.spyOn(ctx.store, 'deleteSessionBackendState').mockImplementation(async (id, backend) => {
      const removed = await remove(id, backend);
      ops.push('delete');
      return removed;
    });

    const claude: Backend = {
      run: async (opts) => {
        if (opts.resumeSessionId === 'doomed-thread') {
          await opts.onSession?.('doomed-thread');
          return {
            sessionId: 's1',
            exitCode: 0,
            stderr: 'No conversation found with session ID: doomed-thread',
            aborted: false,
          };
        }
        await opts.onSession?.('fresh-thread');
        return { sessionId: 'fresh-thread', exitCode: 0, stderr: '', aborted: false };
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: claude,
      worktreeExists: async () => true,
    });

    expect((await conductor.sendTurn('s1', 'weiter')).exitCode).toBe(0);

    expect(ops.indexOf('delete')).toBeGreaterThan(ops.indexOf('upsert:doomed-thread'));
    expect(await ctx.store.getSessionBackendState('s1', 'claude')).toMatchObject({
      backendSessionId: 'fresh-thread',
    });
    vi.restoreAllMocks();
  });
});
