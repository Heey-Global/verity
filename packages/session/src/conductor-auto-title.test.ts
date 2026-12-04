import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createIsolatedTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import type { Backend } from './backend.js';
import { Conductor } from './conductor.js';
import { scriptedBackend } from './conductor-test-backend.js';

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

describe('Conductor auto-title', () => {
  // A backend that serves BOTH a turn (`run`) and the one-shot title (`query`) —
  // the same model-routed seam the real auto-titler uses — recording each title
  // call's model and prompt. An empty `title` models a generation that came back
  // with nothing.
  function titleAwareBackend(title: string): {
    backend: Backend;
    titleCalls: { model: string | undefined; prompt: string | undefined }[];
  } {
    const titleCalls: { model: string | undefined; prompt: string | undefined }[] = [];
    const fake = scriptedBackend({ text: 'hi' });
    return {
      backend: {
        run: fake.backend.run.bind(fake.backend),
        query: (input) => {
          titleCalls.push({ model: input.model, prompt: input.prompt });
          return Promise.resolve(title.length > 0 ? title : undefined);
        },
      },
      titleCalls,
    };
  }

  it('names an unnamed session after N turns, using the SESSION model (not a default)', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'sonnet' });
    const { backend, titleCalls } = titleAwareBackend('Auth Refactor');
    const conductor = new Conductor({
      store: ctx.store,
      backend,
      worktreeExists: async () => true,
      autoTitle: { afterTurns: 2 },
    });

    await conductor.sendTurn('s1', 'first message');
    expect(titleCalls).toHaveLength(0); // only one turn so far
    expect((await ctx.store.getSession('s1'))?.name ?? null).toBeNull();

    await conductor.sendTurn('s1', 'second message');
    await vi.waitFor(async () => {
      expect((await ctx.store.getSession('s1'))?.name).toBe('Auth Refactor');
    });
    expect(titleCalls).toHaveLength(1);
    expect(titleCalls[0]!.model).toBe('sonnet'); // routed to the session's own model
    expect(titleCalls[0]!.prompt).toContain('User: first message');
    expect(titleCalls[0]!.prompt).toContain('User: second message');
  });

  it('never overwrites a name the operator already set', async () => {
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'm',
      name: 'Kept',
    });
    const { backend, titleCalls } = titleAwareBackend('Auto');
    const conductor = new Conductor({
      store: ctx.store,
      backend,
      worktreeExists: async () => true,
      autoTitle: { afterTurns: 1 },
    });
    await conductor.sendTurn('s1', 'hello');
    // The settle check runs fire-and-forget; give it a beat, then assert it no-opped.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(titleCalls).toHaveLength(0);
    expect((await ctx.store.getSession('s1'))?.name).toBe('Kept');
  });

  it('does nothing when no autoTitle is configured', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    const { backend, titleCalls } = titleAwareBackend('Auto');
    const conductor = new Conductor({
      store: ctx.store,
      backend,
      worktreeExists: async () => true,
    });
    await conductor.sendTurn('s1', 'hello');
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(titleCalls).toHaveLength(0);
    expect((await ctx.store.getSession('s1'))?.name ?? null).toBeNull();
  });

  it('attempts only once even when the title comes back empty', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    const { backend, titleCalls } = titleAwareBackend(''); // empty output → no rename
    const conductor = new Conductor({
      store: ctx.store,
      backend,
      worktreeExists: async () => true,
      autoTitle: { afterTurns: 1 },
    });
    await conductor.sendTurn('s1', 'one');
    await vi.waitFor(() => expect(titleCalls).toHaveLength(1));
    await conductor.sendTurn('s1', 'two');
    // Settled-and-gave-up: the next turn must not retry a failed generation.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(titleCalls).toHaveLength(1);
    expect((await ctx.store.getSession('s1'))?.name ?? null).toBeNull();
  });

  it('names at turn START from the prompt, before the turn settles', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'sonnet' });
    const titleCalls: { prompt: string | undefined }[] = [];
    let release = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // A turn that HANGS (never settles) until released, so a title that appears
    // could only have come from the turn-start attempt, not the settle fallback.
    const hanging = scriptedBackend({ during: () => gate });
    const conductor = new Conductor({
      store: ctx.store,
      backend: {
        run: hanging.backend.run.bind(hanging.backend),
        query: (input) => {
          titleCalls.push({ prompt: input.prompt });
          return Promise.resolve('Prompt Title');
        },
      },
      worktreeExists: async () => true,
      autoTitle: { afterTurns: 1 },
    });

    await conductor.dispatchTurn('s1', 'go'); // background; returns on acceptance
    // The name lands while the turn is still in flight (gate closed) — off the
    // operator's prompt, concurrently with the turn, not on settle.
    await vi.waitFor(async () => {
      expect((await ctx.store.getSession('s1'))?.name).toBe('Prompt Title');
    });
    expect(conductor.isBusy('s1')).toBe(true); // titled WITHOUT the turn settling
    expect(titleCalls).toHaveLength(1);
    expect(titleCalls[0]!.prompt).toContain('User: go'); // digest built from the prompt

    release();
    await vi.waitFor(() => expect(conductor.isBusy('s1')).toBe(false));
    expect(titleCalls).toHaveLength(1); // settle didn't spawn a second generation
  });

  it('emits an English branch name when an auto-title lands', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'sonnet' });
    const branchNames: { worktree: string; branchName: string }[] = [];
    const prompts: string[] = [];
    const fake = scriptedBackend({ text: 'hi' });
    const conductor = new Conductor({
      store: ctx.store,
      backend: {
        run: fake.backend.run.bind(fake.backend),
        query: (input) => {
          prompts.push(input.prompt);
          return Promise.resolve(
            input.prompt.includes('<type>/<slug>') ? 'fix/session-branch-rename' : 'Sitzungstitel',
          );
        },
      },
      worktreeExists: async () => true,
      autoTitle: {
        afterTurns: 1,
        onBranchName: async (session, branchName) => {
          branchNames.push({ worktree: session.worktree, branchName });
        },
      },
    });

    await conductor.sendTurn('s1', 'benenne den Branch automatisch');
    await vi.waitFor(() => {
      expect(branchNames).toEqual([
        { worktree: '/wt/s1', branchName: 'fix/session-branch-rename' },
      ]);
    });
    expect((await ctx.store.getSession('s1'))?.name).toBe('Sitzungstitel');
    expect(prompts).toHaveLength(2);
  });

  it('retains worktree ownership until an admitted branch rename settles', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'sonnet' });
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const fake = scriptedBackend({ text: 'hi' });
    const conductor = new Conductor({
      store: ctx.store,
      backend: {
        run: fake.backend.run.bind(fake.backend),
        query: (input) =>
          Promise.resolve(input.prompt.includes('<type>/<slug>') ? 'fix/rename' : 'Title'),
      },
      worktreeExists: async () => true,
      autoTitle: {
        afterTurns: 1,
        onBranchName: async () => {
          entered();
          await gate;
        },
      },
    });
    try {
      await conductor.sendTurn('s1', 'hello');
      await ready;
      conductor.beginSessionDeletion('s1');
      expect(conductor.isDeletionWorktreeBusy('s1')).toBe(true);
    } finally {
      release();
    }
    await vi.waitFor(() => expect(conductor.isDeletionWorktreeBusy('s1')).toBe(false));
  });

  it('keeps a throwing branch hook off the turn (the title still lands)', async () => {
    // A control-plane session's worktree is not a git repo, so the real hook's
    // `git rev-parse --abbrev-ref HEAD` fails. That must not reach `onTurnError` —
    // the operator's turn itself succeeded.
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'sonnet' });
    const turnErrors: unknown[] = [];
    let hookCalls = 0;
    const fake = scriptedBackend({ text: 'hi' });
    const conductor = new Conductor({
      store: ctx.store,
      backend: {
        run: fake.backend.run.bind(fake.backend),
        query: (input) =>
          Promise.resolve(
            input.prompt.includes('<type>/<slug>') ? 'fix/session-branch-rename' : 'Sitzungstitel',
          ),
      },
      worktreeExists: async () => true,
      onTurnError: (_sessionId, error) => turnErrors.push(error),
      autoTitle: {
        afterTurns: 1,
        onBranchName: async () => {
          hookCalls += 1;
          throw new Error('fatal: not a git repository');
        },
      },
    });

    await conductor.sendTurn('s1', 'benenne den Branch automatisch');
    await vi.waitFor(() => expect(hookCalls).toBe(1));
    await vi.waitFor(() => expect(conductor.isBusy('s1')).toBe(false));
    expect((await ctx.store.getSession('s1'))?.name).toBe('Sitzungstitel');
    expect(turnErrors).toEqual([]);
  });

  it('titles without a bus configured (no live stream needed)', async () => {
    await ctx.store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
    const { backend, titleCalls } = titleAwareBackend('Named');
    const conductor = new Conductor({
      store: ctx.store,
      backend,
      worktreeExists: async () => true,
      // No bus: firing off the prompt at turn start needs no live stream to watch.
      autoTitle: { afterTurns: 1 },
    });
    await conductor.sendTurn('s1', 'hello');
    await vi.waitFor(async () => {
      expect((await ctx.store.getSession('s1'))?.name).toBe('Named');
    });
    expect(titleCalls).toHaveLength(1);
  });
});
