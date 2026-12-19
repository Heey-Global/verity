import type { FastifyInstance } from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { installEmbeddedRunnerFrameRetention } from './embedded-runner-frame-retention.js';

afterEach(() => {
  vi.useRealTimers();
});

it('prunes in bounded batches, resumes its cursor and reports each pass', async () => {
  vi.useFakeTimers();
  const hooks: (() => void)[] = [];
  const app = {
    addHook: (_: string, hook: () => void) => hooks.push(hook),
  } as unknown as FastifyInstance;
  const cursors: (string | null)[] = [];
  const results = [
    { turns: 500, prunedTurns: 3, deletedRows: 30, cursor: 'm' },
    { turns: 10, prunedTurns: 1, deletedRows: 5, cursor: null },
  ];
  const store = {
    pruneSettledRunnerFrames: vi.fn(async ({ cursor }: { cursor: string | null }) => {
      cursors.push(cursor);
      return results.shift() ?? { turns: 0, prunedTurns: 0, deletedRows: 0, cursor: null };
    }),
  };
  const status = installEmbeddedRunnerFrameRetention(app, store.pruneSettledRunnerFrames);
  // No work at startup: the first pass waits until the Server settled.
  expect(store.pruneSettledRunnerFrames).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5 * 60_000);
  expect(cursors).toEqual([null, 'm']);
  expect(status).toMatchObject({ lastDeletedRows: 35, totalDeletedRows: 35, walkedToEnd: true });
  store.pruneSettledRunnerFrames.mockRejectedValueOnce(new Error('database unavailable'));
  await vi.advanceTimersByTimeAsync(60 * 60_000);
  expect(status.lastError).toBe('database unavailable');
  for (const hook of hooks) hook();
  await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
  expect(store.pruneSettledRunnerFrames).toHaveBeenCalledTimes(3);
});
