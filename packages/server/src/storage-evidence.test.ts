import { it, expect, vi } from 'vitest';
import { storageEvidence, evidenceSchema } from './storage-evidence.js';
import { RunnerCacheStorage } from './runner-cache-storage.js';
import { withoutRetentionDate } from './unproven-dependencies.js';
const observedAt = '2026-12-17T01:00:00.000Z';
it('separates exclusive layers, estimates and concurrent net writes while bounding retained images', () => {
  const data = storageEvidence(
    {
      lastGc: {
        observedAt,
        imagesRemoved: 3,
        errors: 0,
        freed: {
          exclusiveImageLayerBytes: 3,
          estimatedImageBytes: 10,
          measuredFreeBytesDelta: -400,
          buildCacheBytes: 0,
        },
        keptImageReasons: Array.from({ length: 25 }, (_, size) => ({
          imageId: 'private:' + size,
          containers: ['secret'],
          size,
        })),
      },
      databaseBytes: 900,
      activeBuildkitBytes: null,
    },
    observedAt,
  );
  expect(evidenceSchema.parse(data)).toEqual(data);
  expect(data.cycles[0]).toMatchObject({
    exclusiveLayerBytes: 3,
    estimatedImageBytes: 10,
    netFreeBytesDelta: -400,
    exclusiveFreedBytes: null,
  });
  expect(data.largest.images).toHaveLength(20);
  expect(data.largest.images[0]?.bytes).toBe(24);
  expect(data.omitted.images).toBe(5);
  expect(JSON.stringify(data)).not.toMatch(/secret|private/);
});
it('counts distinct paths separately from reports and excludes dry runs from removal counts', () => {
  const data = storageEvidence(
    {
      worktrees: {
        observedAt,
        dryRun: true,
        dependenciesRemoved: 2,
        worktreesRetired: 1,
        usageComplete: true,
        blockers: Array(3)
          .fill({
            path: '/secret',
            reason: 'Retirement remote verification failed [network]; worktree retained',
          })
          .concat({
            path: '/secret',
            reason: '[unclassified-cache-blocker] Details withheld https://private/token',
          }),
      },
    },
    observedAt,
  );
  expect(data.blockers[0]).toMatchObject({ reason: 'git-network', objects: 1, reports: 3 });
  expect(data.blockers[1]?.reason).toBe('other');
  expect(data.cycles[0]?.removed).toBeNull();
  expect(JSON.stringify(data)).not.toMatch(/secret|private|token/);
});
it('exposes a bounded runner sample without turning partial scans into full cycles', async () => {
  const s = new RunnerCacheStorage({
    listRuntimes: async () =>
      Array.from({ length: 21 }, (_, i) => ({ projectId: 'private' + i, sessionIds: [] })),
    request: async () => ({
      ok: true,
      report: {
        observedAt,
        legacyBytes: null,
        sharedBytes: 500,
        removedBytes: 0,
        legacyCachesRemoved: 0,
        sharedCachePruned: false,
        usageComplete: false,
        blockers: ['session home ownership is unknown'],
      },
    }),
  });
  const hook = vi.fn();
  s.onPass = hook;
  await s.runOnce();
  expect(hook).toHaveBeenCalledOnce();
  const data = storageEvidence({ runnerCaches: s.lastReport ?? null }, observedAt);
  expect(data.cycles[0]).toMatchObject({ visited: 21, complete: false });
  expect(data.blockers[0]).toMatchObject({
    reason: 'ownership',
    sampledBytes: null,
    unknownReason: 'runner-no-object-sizes',
    exclusiveBytes: null,
  });
  expect(data.largest.runner).toHaveLength(20);
  expect(data.omitted.runner).toBe(1);
  expect(JSON.stringify(data)).not.toContain('private');
});
it('reports a retry threshold without exposing project names or raw helper errors', async () => {
  const s = new RunnerCacheStorage({
    now: () => Date.parse(observedAt),
    listRuntimes: async () => [{ projectId: 'private', sessionIds: [] }],
    request: async () => {
      throw new Error('secret');
    },
  });
  await s.runOnce();
  const summary = storageEvidence({ runnerCaches: s.lastReport ?? null }, observedAt);
  expect(summary.blockers[0]).toMatchObject({
    reports: 1,
    objects: null,
    retryAfter: '2026-12-17T01:05:00.000Z',
  });
  expect(JSON.stringify(summary)).not.toMatch(/secret|private/);
  expect(summary.cycles[0]).toMatchObject({ visited: 1, pending: 1, complete: false });
});
it('does not sum overlapping samples from different raw blockers or count an old receipt', () => {
  const keys = ['Local changes or stashes remain', 'Unknown ignored files remain'];
  const data = storageEvidence(
    {
      worktrees: {
        observedAt,
        dryRun: false,
        dependenciesRemoved: 0,
        worktreesRetired: 0,
        usageComplete: true,
        blockers: keys.map((reason) => ({ path: '/secret', reason })),
        blockerUsage: {
          truncated: false,
          groups: keys.map((reason) => ({
            reason,
            sampledBytes: 2048,
            linkedBytes: 0,
            measured: 1,
            count: 1,
          })),
        },
      },
      nativeBuildkit: {
        observedAt,
        dryRun: false,
        state: 'blocked',
        allocatedBytes: null,
        filesystemFreedBytes: 600,
        blockers: ['Native host receipt is stale'],
      },
    },
    observedAt,
  );
  expect(data.blockers[0]).toMatchObject({
    reason: 'local-work',
    objects: 1,
    reports: 2,
    sampledBytes: null,
  });
  expect(data.cycles[1]?.netFreeBytesDelta).toBeNull();
  expect(data.blockers[1]?.reason).toBe('native-receipt');
});
it('includes earlier measured holds and recognizes the mutation timeout', () => {
  const reason = 'storage maintenance timed out waiting for an existing mutation';
  const data = storageEvidence({
    worktrees: {
      observedAt,
      dryRun: false,
      usageComplete: true,
      dependenciesRemoved: 0,
      worktreesRetired: 0,
      blockers: [],
      blockerUsage: {
        truncated: false,
        groups: [{ reason, count: 1, measured: 1, sampledBytes: 44, linkedBytes: 2 }],
      },
    },
  });
  expect(data.blockers).toMatchObject([{ reason: 'timeout', objects: 1, sampledBytes: 44 }]);
});
it('counts checkpoint reports across raw reasons without assuming distinct objects', () => {
  const groups = ['Local changes remain', 'Ignored files remain'].map((reason, i) => ({
    reason,
    count: i + 2,
    measured: 0,
    linkedBytes: 0,
    sampledBytes: 0,
  }));
  const summary = storageEvidence({
    worktrees: {
      observedAt,
      dryRun: false,
      usageComplete: false,
      dependenciesRemoved: 0,
      worktreesRetired: 0,
      blockers: [],
      blockerUsage: { truncated: false, groups },
    },
  });
  expect(summary.blockers).toMatchObject([{ reports: 5, objects: null, sampledBytes: null }]);
});
it('adds distinct checkpoint paths to repeated current reports', () => {
  const reason = 'Local changes remain';
  const result = storageEvidence({
    worktrees: {
      observedAt,
      dryRun: false,
      usageComplete: true,
      dependenciesRemoved: 0,
      worktreesRetired: 0,
      blockers: Array(2).fill({ path: 'one', reason }),
      blockerUsage: {
        truncated: false,
        groups: [{ reason, count: 2, measured: 0, linkedBytes: 0, sampledBytes: 0 }],
      },
    },
  });
  expect(result.blockers).toMatchObject([{ objects: 2, reports: 3 }]);
});
it('preserves repeated reports from checkpointed paths', () => {
  const reason = 'Local changes remain';
  const summary = storageEvidence({
    worktrees: {
      observedAt,
      dryRun: false,
      usageComplete: true,
      dependenciesRemoved: 0,
      worktreesRetired: 0,
      blockers: [],
      blockerUsage: {
        truncated: false,
        groups: [{ reason, count: 1, reports: 3, measured: 1, sampledBytes: 44, linkedBytes: 0 }],
      },
    },
  });
  expect(summary.blockers).toMatchObject([{ reports: 3, objects: 1 }]);
});
it('reports the earliest retention end of copies held without a provable original', () => {
  const held = (path: string, until: string) => ({
    path,
    reason: `Central installation for preserved dependencies is unavailable and no other reference matches; retention ends ${until} (last-change)`,
  });
  const data = storageEvidence(
    {
      worktrees: {
        observedAt,
        dryRun: false,
        dependenciesRemoved: 0,
        worktreesRetired: 0,
        usageComplete: true,
        blockers: [
          held('/a', '2027-01-09T00:00:00.000Z'),
          held('/b', '2027-01-04T12:00:00.000Z'),
          held('/c', '2027-01-06T00:00:00.000Z'),
        ],
      },
    },
    observedAt,
  );
  expect(evidenceSchema.parse(data)).toBeTruthy();
  expect(data.blockers).toHaveLength(1);
  expect(data.blockers[0]).toMatchObject({
    reports: 3,
    objects: 3,
    eligibleAt: '2027-01-04T12:00:00.000Z',
  });
});
it('reports no retention end for a row that also holds objects without one', () => {
  const held = {
    path: '/a',
    reason:
      'Central installation for preserved dependencies is unavailable and no other reference matches; retention ends 2027-01-04T12:00:00.000Z (last-change)',
  };
  const worktrees = (
    blockers: Array<{ path: string; reason: string }>,
    groups: Array<{ reason: string; count: number }> = [],
  ) =>
    storageEvidence(
      {
        worktrees: {
          observedAt,
          dryRun: false,
          dependenciesRemoved: 0,
          worktreesRetired: 0,
          usageComplete: true,
          blockers,
          blockerUsage: {
            truncated: false,
            groups: groups.map((g) => ({ ...g, measured: 0, sampledBytes: 0, linkedBytes: 0 })),
          },
        },
      },
      observedAt,
    ).blockers;
  // Same category, but held by a missing removal log: it has no date to reach.
  const mixed = worktrees([
    held,
    {
      path: '/b',
      reason:
        'Central installation for preserved dependencies is unavailable and no other reference matches; removal log unavailable, retained',
    },
  ]);
  expect(mixed).toHaveLength(1);
  expect(mixed[0]?.eligibleAt).toBeNull();
  // An earlier pass recorded more objects for the reason than this pass dated.
  const earlier = worktrees([held], [{ reason: withoutRetentionDate(held.reason), count: 2 }]);
  expect(earlier[0]?.eligibleAt).toBeNull();
  // The same group with only this pass's object keeps its date.
  const current = worktrees([held], [{ reason: withoutRetentionDate(held.reason), count: 1 }]);
  expect(current[0]?.eligibleAt).toBe('2027-01-04T12:00:00.000Z');
});
