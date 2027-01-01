import { createIsolatedTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { userText } from './conductor-test-backend.js';
import { Conductor } from './conductor.js';
import { type Backend } from './backend.js';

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

describe('Conductor — cross-backend context handoff via context_seq', () => {
  const models = {
    claude: 'claude-opus-4-8',
    codex: 'codex/default',
    opencode: 'deepinfra/zai-org/GLM-5',
  };
  const directions = [
    ['claude', 'codex'],
    ['claude', 'opencode'],
    ['codex', 'claude'],
    ['codex', 'opencode'],
    ['opencode', 'claude'],
    ['opencode', 'codex'],
  ] as const;

  it.each(directions)('preserves stored results from %s to %s and on return', async (from, to) => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: models[from] });
    await ctx.store.appendEvent('s1', {
      t: 'session',
      id: `${from}-thread`,
      model: models[from],
      worktree: '/wt/s1',
    });
    await ctx.store.appendEvent('s1', { t: 'prompt', text: 'ORIGINAL_INSTRUCTION' });
    await ctx.store.appendEvent('s1', { t: 'text', delta: 'ORIGINAL_OUTCOME' });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: from,
      backendSessionId: `${from}-thread`,
      contextSeq: await ctx.store.latestEventSeq('s1'),
    });
    await ctx.store.appendEvent('s1', {
      t: 'tool_call',
      id: 'check',
      name: 'Check',
      input: { command: 'VERIFY_COMMAND' },
    });
    await ctx.store.appendEvent('s1', {
      t: 'tool_result',
      id: 'check',
      output: 'x'.repeat(5000) + ' STORED_FAILURE',
      isError: true,
    });
    const saved = (await ctx.store.getEvents('s1')).at(-1);
    expect(saved?.t === 'tool_result' && saved.outputRef).toBeTruthy();
    const captured: { backend: string; prompt: string; resumeId: string | undefined }[] = [];
    const backend = (key: string): Backend => ({
      run: async (opts) => {
        captured.push({ backend: key, prompt: opts.prompt ?? '', resumeId: opts.resumeSessionId });
        return { sessionId: `${key}-thread`, exitCode: 0, stderr: '', aborted: false };
      },
    });
    const conductor = new Conductor({
      store: ctx.store,
      backend: backend('claude'),
      codexBackend: backend('codex'),
      openCodeBackend: backend('opencode'),
      worktreeExists: async () => true,
    });
    await ctx.store.setSessionModel('s1', models[to]);
    await conductor.sendTurn('s1', 'continue');
    expect(captured[0]?.backend).toBe(to);
    expect(captured[0]?.resumeId).toBeUndefined();
    expect(captured[0]?.prompt).toContain('ORIGINAL_INSTRUCTION');
    expect(captured[0]?.prompt).toContain('STORED_FAILURE');
    await ctx.store.appendEvent('s1', { t: 'prompt', text: 'RETURN_INSTRUCTION' });
    await ctx.store.appendEvent('s1', {
      t: 'tool_call',
      id: 'return-check',
      name: 'Check',
      input: 'RETURN_COMMAND',
    });
    await ctx.store.appendEvent('s1', {
      t: 'tool_result',
      id: 'return-check',
      output: 'y'.repeat(5000) + ' RETURN_FAILURE',
      isError: true,
    });
    await ctx.store.appendEvent('s1', { t: 'text', delta: 'RETURN_OUTCOME' });
    await ctx.store.setSessionModel('s1', models[from]);
    await conductor.sendTurn('s1', 'continue again');
    expect(captured[1]?.backend).toBe(from);
    expect(captured[1]?.resumeId).toBeUndefined();
    expect(captured[1]?.prompt).toContain('RETURN_INSTRUCTION');
    expect(captured[1]?.prompt).toContain('RETURN_COMMAND');
    expect(captured[1]?.prompt).toContain('RETURN_FAILURE');
    expect(captured[1]?.prompt).toContain('RETURN_OUTCOME');
    expect(captured[1]?.prompt).toContain('ORIGINAL_INSTRUCTION');
  });

  it.each(directions)('supplies only the unseen %s history when resuming %s', async (from, to) => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: models[from] });
    const seen = await ctx.store.appendEvent('s1', { t: 'text', delta: 'TARGET_ALREADY_SEEN' });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: to,
      backendSessionId: `${to}-thread`,
      contextSeq: seen.seq,
    });
    await ctx.store.appendEvent('s1', { t: 'prompt', text: `UNSEEN_${from}_INSTRUCTION` });
    await ctx.store.appendEvent('s1', {
      t: 'tool_call',
      id: 'check',
      name: 'Check',
      input: 'UNSEEN_COMMAND',
    });
    await ctx.store.appendEvent('s1', {
      t: 'tool_result',
      id: 'check',
      output: 'x'.repeat(5000) + ' UNSEEN_STORED_RESULT',
      isError: false,
    });
    await ctx.store.appendEvent('s1', { t: 'text', delta: 'UNSEEN_OUTCOME' });
    await ctx.store.setSessionModel('s1', models[to]);
    let captured = '';
    let resumeId: string | undefined;
    const run: Backend['run'] = async (opts) => {
      captured = opts.prompt ?? '';
      resumeId = opts.resumeSessionId;
      return { sessionId: `${to}-thread`, exitCode: 0, stderr: '', aborted: false };
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: { run },
      codexBackend: { run },
      openCodeBackend: { run },
      worktreeExists: async () => true,
    });
    await conductor.sendTurn('s1', 'continue');
    expect(resumeId).toBe(`${to}-thread`);
    expect(captured).not.toContain('TARGET_ALREADY_SEEN');
    expect(captured).toContain(`UNSEEN_${from}_INSTRUCTION`);
    expect(captured).toContain('UNSEEN_COMMAND');
    expect(captured).toContain('UNSEEN_STORED_RESULT');
    expect(captured).toContain('UNSEEN_OUTCOME');
  });

  it.each(['missing', 'invalid'] as const)(
    'continues with a marked preview when a stored result is %s',
    async (kind) => {
      await ctx.store.createSession({
        sessionId: 's1',
        worktree: '/wt/s1',
        model: 'codex/default',
      });
      const id = kind === 'missing' ? 'a'.repeat(64) : await ctx.store.putTextBlob('not JSON');
      await ctx.store.appendEvent('s1', {
        t: 'tool_result',
        id: 'check',
        output: 'AVAILABLE_PREVIEW',
        isError: false,
        outputRef: { id, bytes: 8 },
      });
      let captured = '';
      const conductor = new Conductor({
        store: ctx.store,
        worktreeExists: async () => true,
        codexBackend: {
          run: async (opts) => {
            captured = opts.prompt ?? '';
            return { sessionId: 'codex-thread', exitCode: 0, stderr: '', aborted: false };
          },
        },
      });
      await conductor.sendTurn('s1', 'continue');
      expect(captured).toContain('AVAILABLE_PREVIEW');
      expect(captured).toContain('preview only');
    },
  );

  it('cold-starts a switched-to backend with the full prior history as a handoff preamble', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'codex/default' });
    // Prior Claude-era history lives in the backend-neutral event log.
    await ctx.store.appendEvent('s1', { t: 'prompt', text: 'die kuh heißt rosa' });
    await ctx.store.appendEvent('s1', { t: 'text', delta: 'Notiert: die Kuh heißt Rosa.' });
    let captured: string | undefined;
    const codex: Backend = {
      run: async (opts) => {
        captured = opts.prompt;
        await opts.onSession?.('thread_1');
        return { sessionId: 's1', exitCode: 0, stderr: '', aborted: false };
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      codexBackend: codex,
      worktreeExists: async () => true,
    });

    await conductor.sendTurn('s1', 'wie heißt die kuh?');

    // The cold Codex backend has no native thread → the full prior history is folded in.
    expect(captured).toContain('die kuh heißt rosa');
    expect(captured).toContain('wie heißt die kuh?');
  });

  it('cold-starts Claude after a Codex-origin session switches to Claude', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'codex/default' });
    await ctx.store.appendEvent('s1', {
      t: 'session',
      id: 'codex-thread',
      model: 'codex/default',
      worktree: '/wt/s1',
    });
    await ctx.store.appendEvent('s1', { t: 'prompt', text: 'die kuh heißt rosa' });
    await ctx.store.appendEvent('s1', { t: 'text', delta: 'Notiert: die Kuh heißt Rosa.' });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'codex',
      backendSessionId: 'codex-thread',
      contextSeq: await ctx.store.latestEventSeq('s1'),
    });
    await ctx.store.setSessionModel('s1', 'claude-opus-4-8');

    let captured: string | undefined;
    let resumeId: string | undefined | null = null;
    const claude: Backend = {
      run: async (opts) => {
        captured = opts.prompt;
        resumeId = opts.resumeSessionId;
        return { sessionId: 'claude-thread', exitCode: 0, stderr: '', aborted: false };
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: claude,
      worktreeExists: async () => true,
    });

    await conductor.sendTurn('s1', 'wie heißt die kuh?');

    expect(resumeId).toBeUndefined();
    expect(captured).toContain('die kuh heißt rosa');
    expect(captured).toContain('wie heißt die kuh?');
    expect(await ctx.store.getSessionBackendState('s1', 'claude')).toMatchObject({
      backendSessionId: 'claude-thread',
    });
  });

  it('hands the switched-away backend’s binding to the artifact purge', async () => {
    // Binding Claude drops the Codex row, and that row was the only thing naming the
    // Codex rollout on the runner runtime — after this write nothing can resolve the
    // path again, so the transcript would outlive even a later delete of the session.
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'codex/default' });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'codex',
      backendSessionId: 'codex-thread',
      contextSeq: 0,
    });
    await ctx.store.setSessionModel('s1', 'claude-opus-4-8');

    const purged: { sessionId: string; bindings: readonly { backend: string }[] }[] = [];
    const claude: Backend = {
      run: async () => ({ sessionId: 'claude-thread', exitCode: 0, stderr: '', aborted: false }),
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: claude,
      worktreeExists: async () => true,
      purgeBackendArtifacts: async (sessionId, bindings) => {
        purged.push({ sessionId, bindings });
      },
    });

    await conductor.sendTurn('s1', 'switch');

    expect(purged).toHaveLength(1);
    expect(purged[0]?.sessionId).toBe('s1');
    expect(purged[0]?.bindings).toEqual([
      expect.objectContaining({ backend: 'codex', backendSessionId: 'codex-thread' }),
    ]);
    // The backend it just switched TO keeps its files.
    expect(await ctx.store.getSessionBackendState('s1', 'claude')).toMatchObject({
      backendSessionId: 'claude-thread',
    });
  });

  it('binds the backend even when purging the displaced one throws', async () => {
    // A file that cannot be unlinked is a leak to log. Losing the resume state over it
    // would strand the session on a backend it can no longer continue.
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'codex/default' });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'codex',
      backendSessionId: 'codex-thread',
      contextSeq: 0,
    });
    await ctx.store.setSessionModel('s1', 'claude-opus-4-8');

    const claude: Backend = {
      run: async () => ({ sessionId: 'claude-thread', exitCode: 0, stderr: '', aborted: false }),
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: claude,
      worktreeExists: async () => true,
      purgeBackendArtifacts: async () => {
        throw new Error('EACCES');
      },
    });

    await conductor.sendTurn('s1', 'switch');

    expect(await ctx.store.getSessionBackendState('s1', 'claude')).toMatchObject({
      backendSessionId: 'claude-thread',
    });
    expect(await ctx.store.getSessionBackendState('s1', 'codex')).toBeUndefined();
  });

  it('binds the backend without waiting out a purge that never returns', async () => {
    // The purge reads the store and walks a rollout archive, both on the shared data
    // volume. Awaiting it unconditionally puts a hung volume directly in the path of a
    // turn; the bound timeout turns that into a delay. What the timeout skips is a
    // transcript outliving its binding row, which is exactly what the startup sweep is
    // there to collect.
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'codex/default' });
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'codex',
      backendSessionId: 'codex-thread',
      contextSeq: 0,
    });
    await ctx.store.setSessionModel('s1', 'claude-opus-4-8');

    let releasePurge!: () => void;
    const purgeStarted = new Promise<void>((resolve) => {
      releasePurge = resolve;
    });
    const claude: Backend = {
      run: async () => ({ sessionId: 'claude-thread', exitCode: 0, stderr: '', aborted: false }),
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: claude,
      worktreeExists: async () => true,
      // Never settles, like the volume it stands in for.
      purgeBackendArtifacts: async () => {
        releasePurge();
        await new Promise<never>(() => {});
      },
    });

    vi.useFakeTimers();
    try {
      const turn = conductor.sendTurn('s1', 'switch');
      await purgeStarted;
      // Only the purge's own timer is pending here; advancing past it is what lets the
      // bind continue, which is the whole claim.
      await vi.advanceTimersByTimeAsync(10_000);
      await turn;
    } finally {
      vi.useRealTimers();
    }

    expect(await ctx.store.getSessionBackendState('s1', 'claude')).toMatchObject({
      backendSessionId: 'claude-thread',
    });
  });

  it('still resumes the canonical session id on a Claude-origin first Claude turn', async () => {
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
    await ctx.store.appendEvent('s1', { t: 'prompt', text: 'hallo' });

    let captured: string | undefined;
    let resumeId: string | undefined | null = null;
    const claude: Backend = {
      run: async (opts) => {
        captured = opts.prompt;
        resumeId = opts.resumeSessionId;
        return { sessionId: 's1', exitCode: 0, stderr: '', aborted: false };
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: claude,
      worktreeExists: async () => true,
    });

    await conductor.sendTurn('s1', 'wie geht es?');

    // Claude-origin → still implicitly resumes its own thread (the Verity session id);
    // same backend it was spawned on, so no handoff preamble.
    expect(resumeId).toBe('s1');
    expect(userText({ prompt: captured })).toBe('wie geht es?');
  });

  it('prepends only the gap learned on another backend when resuming a stale native thread', async () => {
    // The session runs on Claude; it once saw the cow's name, was switched to Codex
    // (where it learned the friend's name), then switched back to Claude. Claude's
    // native thread holds everything up to its recorded cursor (the cow) but nothing
    // from the Codex detour (the friend) — that gap must ride along on resume, or the
    // model silently loses everything learned while it was switched away.
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
    });
    await ctx.store.appendEvent('s1', { t: 'prompt', text: 'die kuh heißt rosa' });
    const seenSeq = (
      await ctx.store.appendEvent('s1', { t: 'text', delta: 'Notiert: die Kuh heißt Rosa.' })
    ).seq;
    // Claude's cursor stops at the cow — everything after landed while on Codex.
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'claude',
      backendSessionId: 's1',
      contextSeq: seenSeq,
    });
    // Codex-era turns, absent from Claude's native thread.
    await ctx.store.appendEvent('s1', { t: 'prompt', text: 'ihr freund ist ferdinand' });
    await ctx.store.appendEvent('s1', {
      t: 'text',
      delta: 'Notiert: Rosas Freund heißt Ferdinand.',
    });

    let captured: string | undefined;
    let resumeId: string | undefined;
    const claude: Backend = {
      run: async (opts) => {
        captured = opts.prompt;
        resumeId = opts.resumeSessionId;
        return { sessionId: 's1', exitCode: 0, stderr: '', aborted: false };
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: claude,
      worktreeExists: async () => true,
    });

    await conductor.sendTurn('s1', 'und ihr freund?');

    // A native resume, not a cold start …
    expect(resumeId).toBe('s1');
    // … carrying the Codex-era gap the native thread never saw …
    expect(captured).toContain('ihr freund ist ferdinand');
    expect(captured).toContain('und ihr freund?');
    // … but NOT history the native thread already holds (a gap handoff, not a full one).
    expect(captured).not.toContain('die kuh heißt rosa');
  });

  it('sends a same-backend resume prompt verbatim when the native thread is already current', async () => {
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'claude-opus-4-8',
    });
    await ctx.store.appendEvent('s1', { t: 'prompt', text: 'hello' });
    const seq = (await ctx.store.appendEvent('s1', { t: 'text', delta: 'hi there' })).seq;
    await ctx.store.upsertSessionBackendState({
      sessionId: 's1',
      backend: 'claude',
      backendSessionId: 's1',
      contextSeq: seq,
    });
    let captured: string | undefined;
    const claude: Backend = {
      run: async (opts) => {
        captured = opts.prompt;
        return { sessionId: 's1', exitCode: 0, stderr: '', aborted: false };
      },
    };
    const conductor = new Conductor({
      store: ctx.store,
      backend: claude,
      worktreeExists: async () => true,
    });

    await conductor.sendTurn('s1', 'next question');

    // No gap past the cursor → the prompt goes out plain, no handoff preamble (hot path).
    expect(userText({ prompt: captured })).toBe('next question');
  });
});
