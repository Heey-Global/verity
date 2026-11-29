import type { SessionRecord } from '@verity/store';
import { expect, it } from 'vitest';
import { createPrDormancy, DORMANT_AFTER_MS } from './pr-dormancy.js';

const session = (sessionId: string) =>
  ({ sessionId, worktree: `/wt/${sessionId}` }) as SessionRecord;

// Reading a session seldom is only right when nothing can change there: an
// active or opened session read every half hour would show stale pull
// requests and miss repairs.
it('calls a session dormant only after days without activity and while nobody has it open', async () => {
  const now = 10 * DORMANT_AFTER_MS;
  const open = new Set(['opened']);
  const dormancy = createPrDormancy({
    lastActivity: async () =>
      new Map<string, number | null>([
        ['quiet', now - DORMANT_AFTER_MS],
        ['recent', now - DORMANT_AFTER_MS + 60_000],
        ['opened', now - DORMANT_AFTER_MS * 5],
        ['empty', null],
      ]),
    isOpen: (id) => open.has(id),
    now: () => now,
  });
  // Before the first refresh nothing is known, so nothing is dormant.
  expect(dormancy.isDormant(session('quiet'))).toBe(false);
  await dormancy.refresh(['quiet', 'recent', 'opened', 'empty', 'unknown'].map(session));
  expect(dormancy.isDormant(session('quiet'))).toBe(true);
  expect(dormancy.isDormant(session('recent'))).toBe(false);
  expect(dormancy.isDormant(session('opened'))).toBe(false);
  expect(dormancy.isDormant(session('empty'))).toBe(false);
  expect(dormancy.isDormant(session('unknown'))).toBe(false);
  open.delete('opened');
  expect(dormancy.isDormant(session('opened'))).toBe(true);
});
