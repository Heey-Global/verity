import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createIsolatedTestDb, type TestDb } from '@verity/store/testing';
import type { Backend, QueryInput } from './backend.js';
import type { RunTurnOptions } from './backend-contract.js';
import { Conductor } from './conductor.js';
import type { RunnerClientContext } from './runner-contract.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createIsolatedTestDb();
});
afterAll(async () => {
  await ctx.close();
});

describe('Conductor.query', () => {
  it('runs stateless queries through the configured dynamic backend wrapper', async () => {
    const rawQuery = vi.fn(async () => 'raw');
    const wrappedQuery = vi.fn((input: QueryInput) =>
      Promise.resolve(input.env?.CLAUDE_CODE_OAUTH_TOKEN),
    );
    const rawBackend: Backend = {
      run: vi.fn(async () => ({
        sessionId: undefined,
        exitCode: 0,
        stderr: '',
        aborted: false,
      })),
      query: rawQuery,
    };
    const queryBackend = vi.fn(async (selected: Backend) => ({
      ...selected,
      query: wrappedQuery,
    }));
    const conductor = new Conductor({
      store: ctx.store,
      backend: rawBackend,
      queryBackend,
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'central-access-token' },
    });

    await expect(conductor.query({ prompt: 'refine', cwd: '/wt' })).resolves.toBe(
      'central-access-token',
    );
    expect(queryBackend).toHaveBeenCalledWith(rawBackend, undefined);
    expect(wrappedQuery).toHaveBeenCalledTimes(1);
    expect(rawQuery).not.toHaveBeenCalled();
  });

  it('runs an ACP-only meta-query as a transient supervised turn', async () => {
    const backend: Backend = {
      runnerSupervisorBackend: 'claude-acp',
      run: vi.fn(async () => ({
        sessionId: undefined,
        exitCode: 0,
        stderr: '',
        aborted: false,
      })),
    };
    const runner = vi.fn(async (_selected: Backend, context: RunnerClientContext) => ({
      startTurn: (opts: RunTurnOptions) => {
        context.ephemeralEventSink?.({ t: 'text', delta: ' Refined ' });
        context.ephemeralEventSink?.({ t: 'thinking', blockId: 'x', delta: 'hidden' });
        expect(opts.permissionMode).toBe('dontAsk');
        expect(opts.storeSessionId).toMatch(/^query-/u);
        return {
          result: Promise.resolve({
            sessionId: 'agent-query',
            exitCode: 0,
            stderr: '',
            aborted: false,
          }),
          steer: async () => false,
          answerPermission: async () => false,
          cancel: async () => false,
        };
      },
    }));
    const conductor = new Conductor({ store: ctx.store, backend, runner });

    await expect(conductor.query({ prompt: 'refine', cwd: '/wt' })).resolves.toBe('Refined');
    expect(runner).toHaveBeenCalledWith(
      backend,
      expect.objectContaining({ sessionId: null, projectId: null, worktree: '/wt' }),
    );
  });
  it('sends images through the supervised turn, never a text-only native one-shot', async () => {
    // A native one-shot drops the image, and the model then transcribes a picture it
    // never saw — a plausible, fabricated text that would land in Knowledge.
    const nativeQuery = vi.fn(async () => 'invented');
    const seen: RunTurnOptions[] = [];
    const backend: Backend = {
      runnerSupervisorBackend: 'claude-acp',
      run: vi.fn(async () => ({ sessionId: undefined, exitCode: 0, stderr: '', aborted: false })),
      query: nativeQuery,
    };
    const runner = vi.fn(async (_selected: Backend, context: RunnerClientContext) => ({
      startTurn: (opts: RunTurnOptions) => {
        seen.push(opts);
        context.ephemeralEventSink?.({ t: 'text', delta: 'INVOICE 42' });
        return {
          result: Promise.resolve({ sessionId: 'q', exitCode: 0, stderr: '', aborted: false }),
          steer: async () => false,
          answerPermission: async () => false,
          cancel: async () => false,
        };
      },
    }));
    const conductor = new Conductor({ store: ctx.store, backend, runner });
    const image = { kind: 'image' as const, mediaType: 'image/png' as const, data: 'iVBORw0K' };

    await expect(
      conductor.query({ prompt: 'read', cwd: '/wt', attachments: [image] }),
    ).resolves.toBe('INVOICE 42');
    expect(nativeQuery).not.toHaveBeenCalled();
    expect(seen[0]?.attachments).toEqual([image]);
    expect(seen[0]?.toolless).toBe(true);
    await expect(conductor.query({ prompt: 'analyze', cwd: '/wt', toolless: true })).resolves.toBe(
      'INVOICE 42',
    );
    expect(nativeQuery).not.toHaveBeenCalled();
    expect(seen[1]?.attachments).toEqual([]);
    expect(seen[1]?.toolless).toBe(true);
  });
});
