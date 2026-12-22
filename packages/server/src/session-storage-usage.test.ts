import { expect, it } from 'vitest';
import type { SessionStorageReport } from './session-storage.js';
import { summarizePass } from './session-storage-usage.js';

it('counts copies held by the same clock as one top blocker, whatever their dates', () => {
  const held = (path: string, until: string) => ({
    path,
    reason: `Central installation for preserved dependencies is unavailable and no other reference matches; retention ends ${until} (last-change)`,
  });
  const report = {
    observedAt: '2026-12-22T00:00:00.000Z',
    dependenciesRemoved: [],
    worktreesRetired: [],
    blockers: [held('/a', '2027-01-04T12:00:00.000Z'), held('/b', '2027-01-09T00:00:00.000Z')],
  } as unknown as SessionStorageReport;
  expect(summarizePass(report, 1).topBlockers).toEqual([
    {
      reason:
        'Central installation for preserved dependencies is unavailable and no other reference matches; retention pending (last-change)',
      count: 2,
    },
  ]);
});
