import { expect, it } from 'vitest';
import { appendPass } from './storage-progress.js';

type Pass = Parameters<typeof appendPass>[1];
const valid: Pass = {
  collector: 'worktrees',
  cycle: 'a'.repeat(16),
  pass: 'b'.repeat(16),
  at: 2_000,
  started: 1_000,
  due: null,
  cursor: null,
  total: 4,
  visited: 4,
  pending: 0,
  deferred: 0,
  retries: 0,
  managedFirstVisits: null,
  retryOverlap: null,
  untouched: null,
  stop: 'complete',
  roundVisited: null,
  roundPending: null,
  scopeKnown: true,
  resume: 'timer',
  misses: 0,
  progress: 'advanced',
  retryAt: null,
};

// A single out-of-range value used to throw inside the history append and
// drop the whole record, with its unrelated observations.
it('leaves out a pass with an invalid value instead of failing the append', () => {
  const log = { passes: [], scopes: {} } as Parameters<typeof appendPass>[0];
  expect(appendPass(log, { ...valid, pending: -1 }, undefined, 0)).toBe(false);
  expect(log.passes).toEqual([]);
  expect(appendPass(log, valid, { done: ['c'.repeat(16)], open: [] }, 0)).toBe(true);
  expect(log.passes).toHaveLength(1);
  expect(log.scopes.worktrees).toEqual({ done: ['c'.repeat(16)], open: [] });
});
