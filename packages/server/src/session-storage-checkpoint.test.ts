import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { it, expect } from 'vitest';
import type { ProjectRecord, SessionRecord } from '@verity/store';
import { sessionStorageDiagnostics, SessionStorage } from './session-storage.js';

it('reaches the next project after shutdown and ignores a replaced checkpoint', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cycle-'));
  try {
    const checkpoint = join(root, 'checkpoint');
    const seen: string[] = [];
    const start = (interrupt: boolean) => {
      const projects = ['a', 'b'].map((id) => ({ id, kind: 'github' }) as ProjectRecord);
      const service: SessionStorage = new SessionStorage({
        checkpoint,
        continueAfterMs: 0,
        root: (p) => join(root, p.id),
        listProjects: async () => projects,
        listSessions: async () =>
          projects.map(
            ({ id }) =>
              ({
                sessionId: id,
                projectId: id,
                worktree: join(root, id, '.verity-sessions', id),
              }) as SessionRecord,
          ),
        activity: async (id) => {
          seen.push(id);
          if (interrupt) void service.stop();
          return null;
        },
        withGit: async () => {
          throw new Error('unexpected Git');
        },
        mutate: async () => {
          throw new Error('unexpected mutation');
        },
        pr: async () => null,
      });
      service.bind(
        async () => ({ ran: false }),
        () => false,
      );
      return service;
    };
    const first = start(true);
    await first.runOnce();
    expect(first.lastReport?.completed).not.toBe(true);
    expect(sessionStorageDiagnostics(first.lastReport!).coverage).toMatchObject({
      uniqueSessions: 1,
      pendingSessions: 2,
      retriedSessions: 0,
      interrupted: true,
      oldestEligibleAt: null,
    });
    expect(first.lastReport?.blockers[0]?.reason).toMatch(/interrupted/);
    const state = JSON.parse(readFileSync(checkpoint, 'utf8')) as {
      blockers: { path: string; reason: string }[];
    };
    state.blockers.push({
      path: join(root, 'a', '.verity-sessions', 'a', 'node_modules'),
      reason: 'earlier hold',
    });
    const proofs = [
      {
        path: join(root, 'a', '.verity-sessions', 'a', 'node_modules'),
        identity: 'a'.repeat(64),
        reason: 'unverified',
        usage: { allocated: 0, linked: 0, entries: 0, complete: false },
      },
    ];
    writeFileSync(checkpoint, JSON.stringify({ ...state, proofs }));
    const second = start(false);
    let notifications = 0;
    second.onPass = () => {
      notifications++;
    };
    await Promise.all([second.runOnce(), second.runOnce()]);
    expect(notifications).toBe(1);
    expect(sessionStorageDiagnostics(second.lastReport!).coverage).toMatchObject({
      cycleId: first.lastReport?.observedAt,
      uniqueSessions: 2,
      pendingSessions: 0,
      retriedSessions: 1,
      interrupted: false,
      oldestEligibleAt: null,
      sessionCursor: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(second.lastReport?.completed).toBe(true);
    expect(second.lastReport?.cycle?.sessionsVisited).toBe(2);
    expect(second.lastReport?.earlierBlockers).toEqual([]);
    expect(second.lastReport?.inventoryProofs).toEqual([]);
    expect(second.lastReport?.usageComplete).toBe(true);
    expect(seen).toEqual(['a', 'b', 'a']);
    const target = join(root, 'original');
    writeFileSync(target, 'keep');
    rmSync(checkpoint);
    symlinkSync(target, checkpoint);
    const third = start(false);
    await third.runOnce();
    expect(readFileSync(target, 'utf8')).toBe('keep');
    expect(third.lastReport?.blockers[0]?.reason).toMatch(/Cannot restore/);
    expect(seen).toEqual(['a', 'b', 'a', 'a', 'b']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('samples earlier holds without repeating finished project scans after restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cycle-'));
  try {
    const projects = ['a', 'b'].map((id) => ({ id, kind: 'github' }) as ProjectRecord);
    const sessions = projects.map(
      ({ id }) =>
        ({
          sessionId: id,
          projectId: id,
          worktree: join(root, id, '.verity-sessions', id),
        }) as SessionRecord,
    );
    for (const s of sessions) {
      mkdirSync(s.worktree, { recursive: true });
      mkdirSync(join(root, s.sessionId, '.git'));
    }
    const scans: string[] = [];
    for (let pass = 0; pass < 2; pass++) {
      const service = new SessionStorage({
        checkpoint: join(root, 'checkpoint'),
        continueAfterMs: 0,
        sessionBudget: 1,
        root: (p) => join(root, p.id),
        listProjects: async () => projects,
        listSessions: async () => sessions,
        activity: async () => null,
        mutate: async (_, __, op) => op(),
        withGit: async (p, run) => {
          scans.push(p.id);
          return run(async () => '');
        },
        pr: async () => null,
      });
      service.bind(
        async () => ({ ran: false }),
        (_, id) => id === 'a' && 'Local preview is active',
      );
      await service.runOnce();
      await service.stop();
      if (pass) {
        expect.soft(scans).toEqual(['a', 'b']);
        expect(sessionStorageDiagnostics(service.lastReport!).blockerUsage.groups).toContainEqual(
          expect.objectContaining({ reason: 'Local preview is active', measured: 1 }),
        );
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([true, false])('completes deferred orphan work with persistence %s', async (persist) => {
  const root = mkdtempSync(join(tmpdir(), 'cycle-'));
  try {
    mkdirSync(join(root, '.git'));
    const scans: string[] = [];
    const service = new SessionStorage({
      ...(persist ? { checkpoint: join(root, 'checkpoint') } : {}),
      sessionBudget: 1,
      projectWaitMs: 5,
      continueAfterMs: 0,
      root: () => root,
      listProjects: async () => [{ id: 'p', kind: 'github' } as ProjectRecord],
      listSessions: async () =>
        ['a', 'b'].map(
          (id) =>
            ({
              sessionId: id,
              projectId: 'p',
              worktree: join(root, '.verity-sessions', id),
            }) as SessionRecord,
        ),
      activity: async () => Date.now(),
      mutate: async (_, id, op, signal) => {
        if (id) {
          await new Promise((resolve) => setTimeout(resolve, 25));
          signal?.throwIfAborted();
          return;
        }
        await op();
      },
      withGit: async (p, run) => {
        scans.push(p.id);
        return run(async () => '');
      },
      pr: async () => null,
    });
    service.bind(
      async (_, run) => ({ ran: true, value: await run() }),
      () => false,
    );
    for (let pass = 0; pass < 5; pass++) {
      await service.runOnce();
      expect(service.lastReport?.completed === true).toBe(pass === 4);
    }
    expect(scans).toEqual(['p']);
    await service.stop();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([true, false])(
  'retries held and failed orphan scans before completing a cycle (persistent %s)',
  async (persist) => {
    const root = mkdtempSync(join(tmpdir(), 'cycle-'));
    try {
      mkdirSync(join(root, '.git'));
      let held = true,
        attempts = 0;
      const service = new SessionStorage({
        ...(persist ? { checkpoint: join(root, 'checkpoint') } : {}),
        continueAfterMs: 0,
        root: () => root,
        listProjects: async () => [{ id: 'p', kind: 'github' } as ProjectRecord],
        listSessions: async () => [],
        activity: async () => null,
        mutate: async (_, __, op) => {
          if (!attempts++) throw new Error('mutation timeout');
          await op();
        },
        withGit: async (_, run) => run(async () => ''),
        pr: async () => null,
      });
      service.bind(
        async () => ({ ran: false }),
        () => held,
      );
      await service.runOnce();
      expect(service.lastReport?.completed).not.toBe(true);
      held = false;
      await service.runOnce();
      expect(service.lastReport?.completed).not.toBe(true);
      await service.runOnce();
      expect(service.lastReport?.completed).toBe(true);
      expect(sessionStorageDiagnostics(service.lastReport!).blockerUsage.groups).toEqual([]);
      expect(attempts).toBe(2);
      await service.stop();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it('resumes expensive orphan attempts without publishing a partial grace journal', async () => {
  const { scanOrphans } = await import('./session-storage-orphans.js');
  const paths = ['a', 'b'].map((id) => join('/repo', '.verity-sessions', id));
  const old = Object.fromEntries(paths.map((path) => [path, 1]));
  const visited = new Set<string>();
  const seen: string[] = [];
  const blockers: { path: string; reason: string }[] = [];
  for (let pass = 0; pass < 2; pass++) {
    const controller = new AbortController();
    const journal = await scanOrphans({
      root: '/repo',
      projectId: 'p',
      now: 100,
      grace: 10,
      old,
      paths,
      sessions: [],
      visited,
      signal: controller.signal,
      blockers,
      reclaim: async (path) => {
        seen.push(path);
        if (!pass) controller.abort();
      },
    });
    expect(journal).toEqual(pass ? old : undefined);
  }
  expect(seen).toEqual(paths);
  expect(blockers).toEqual([]);
});

it('does not starve other sessions behind a persistent project hold', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cycle-'));
  try {
    mkdirSync(join(root, 'held', '.git'), { recursive: true });
    let visits = 0;
    const service = new SessionStorage({
      checkpoint: join(root, 'checkpoint'),
      continueAfterMs: 0,
      root: (p) => join(root, p.id),
      listProjects: async () =>
        ['held', 'other'].map((id) => ({ id, kind: 'github' }) as ProjectRecord),
      listSessions: async () => [
        {
          sessionId: 's',
          projectId: 'other',
          worktree: join(root, 'other', '.verity-sessions', 's'),
        } as SessionRecord,
      ],
      activity: async () => {
        visits++;
        return null;
      },
      mutate: async () => {
        throw new Error('unexpected');
      },
      withGit: async () => {
        throw new Error('unexpected');
      },
      pr: async () => null,
    });
    service.bind(
      async () => ({ ran: false }),
      (id) => id === 'held',
    );
    for (let i = 0; i < 3; i++) await service.runOnce();
    expect(service.lastReport?.completed).toBe(true);
    expect(service.lastReport?.blockers.some((b) => b.reason.includes('deferred'))).toBe(true);
    expect(service.lastReport?.coverage?.deferredProjects).toBe(1);
    await service.runOnce();
    expect(visits).toBe(2);
    await service.stop();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('counts linked allocation once across roots and samples dependency blockers', async () => {
  const { sampleUsage } = await import('./session-storage-usage.js');
  const { linkSync, statSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'cycle-'));
  try {
    const workspace = join(root, 'workspace');
    const nested = join(workspace, 'node_modules');
    const other = join(root, 'outside');
    mkdirSync(nested, { recursive: true });
    mkdirSync(other);
    const file = join(nested, 'a');
    writeFileSync(file, 'linked');
    linkSync(file, join(nested, 'b'));
    linkSync(file, join(other, 'link'));
    const report = {
      blockers: [{ path: nested, reason: 'held' }],
    } as import('./session-storage.js').SessionStorageReport;
    await sampleUsage([other, workspace], report);
    expect(report.samples?.get(nested)?.complete).toBe(true);
    expect(report.samples?.get(nested)?.linked).toBe(statSync(file).blocks * 512);
    report.blockers.push({ path: workspace, reason: 'held' });
    const { blockerUsage } = await import('./session-storage-usage.js');
    report.blockers.push({ path: other, reason: 'held' });
    expect(blockerUsage(report).groups[0]!.linkedBytes).toBe(statSync(file).blocks * 512);
    report.blockers.pop();
    expect(blockerUsage(report).groups[0]!.sampledBytes).toBe(
      report.samples!.get(workspace)!.bytes,
    );
    expect(report.usageComplete).toBe(true);
    expect(report.dependencySampledBytes).toBe(
      (statSync(nested).blocks + statSync(join(nested, 'a')).blocks) * 512,
    );
    await sampleUsage([workspace], report, 0);
    expect(report.samples?.get(nested)?.complete).toBe(false);
    expect(report.samples?.get(workspace)?.complete).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([true, false])(
  'retries an interrupted orphan with thrown cancellation %s',
  async (throws) => {
    const { scanOrphans } = await import('./session-storage-orphans.js');
    const path = '/repo/.verity-sessions/a';
    const visited = new Set<string>();
    let attempts = 0;
    let previous = false;
    const blockers: { path: string; reason: string }[] = [];
    for (let pass = 0; pass < 2; pass++) {
      const controller = new AbortController();
      await scanOrphans({
        root: '/repo',
        projectId: 'p',
        now: 100,
        grace: 10,
        old: { [path]: 1 },
        paths: [path],
        sessions: [],
        visited,
        signal: controller.signal,
        blockers,
        onRetry: () => {
          previous = false;
        },
        reclaim: async () => {
          attempts++;
          if (!pass) {
            previous = true;
            controller.abort();
          }
          if (throws) controller.signal.throwIfAborted();
          else if (controller.signal.aborted) blockers.push({ path, reason: 'aborted' });
        },
      });
    }
    expect(attempts).toBe(2);
    expect(previous).toBe(false);
  },
);

it('replaces stale checkpoint data when the saved set exceeds its budget', async () => {
  const { saveSweep, restoreSweep } = await import('./session-storage-checkpoint.js');
  const root = mkdtempSync(join(tmpdir(), 'cycle-'));
  try {
    const file = join(root, 'checkpoint');
    const cycle = {
      startedAt: new Date().toISOString(),
      passes: 1,
      sessionsVisited: 0,
      dependenciesRemoved: 0,
      worktreesRetired: 0,
      dependencyBytesRemoved: 0,
    };
    await saveSweep(file, new Set(['old']), cycle, [], false);
    await saveSweep(
      file,
      new Set(['x'.repeat(1048576), 'latest']),
      { ...cycle, passes: 2 },
      [],
      false,
      undefined,
      new Map(),
      [
        {
          identity: 'a'.repeat(64),
          reason: 'unverified',
          usage: { allocated: 200, linked: 0, entries: 1, complete: false },
        },
      ],
    );
    const saved = await restoreSweep(file);
    expect.soft(saved?.proofs?.[0]?.usage.allocated).toBe(200);
    expect(saved?.cycle?.passes).toBe(2);
    expect(saved?.truncated).toBe(false);
    expect(saved?.visited).toContain('latest');
    expect(saved?.visited.length).toBe(2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('resumes at saved cursors across repeated compressed checkpoints', async () => {
  const { saveSweep, restoreSweep } = await import('./session-storage-checkpoint.js');
  const root = mkdtempSync(join(tmpdir(), 'cycle-'));
  try {
    const checkpoint = join(root, 'checkpoint');
    const seen: string[] = [];
    for (const id of ['a', 'b']) {
      const cycle = {
        startedAt: new Date().toISOString(),
        passes: 1,
        sessionsVisited: 0,
        dependenciesRemoved: 0,
        worktreesRetired: 0,
        dependencyBytesRemoved: 0,
      };
      await saveSweep(
        checkpoint,
        new Set(['x'.repeat(1048576)]),
        cycle,
        [],
        false,
        'p',
        new Map([['p', id]]),
      );
      const service = new SessionStorage({
        checkpoint,
        continueAfterMs: 0,
        sessionBudget: 1,
        root: () => root,
        listProjects: async () => [{ id: 'p', kind: 'github' } as ProjectRecord],
        listSessions: async () =>
          ['a', 'b', 'c'].map(
            (sessionId) =>
              ({
                sessionId,
                projectId: 'p',
                worktree: join(root, '.verity-sessions', sessionId),
              }) as SessionRecord,
          ),
        activity: async (session) => {
          seen.push(session);
          return null;
        },
        mutate: async () => {},
        withGit: async () => {
          throw new Error('unexpected');
        },
        pr: async () => null,
      });
      service.bind(
        async () => ({ ran: false }),
        () => false,
      );
      await service.runOnce();
      await service.stop();
      expect((await restoreSweep(checkpoint))?.cycle?.passes).toBe(2);
    }
    expect(seen).toEqual(['b', 'c']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('ends an incompressible checkpoint as partial and preserves the next cursor', async () => {
  const { randomBytes } = await import('node:crypto');
  const { saveSweep, restoreSweep } = await import('./session-storage-checkpoint.js');
  const root = mkdtempSync(join(tmpdir(), 'cycle-'));
  try {
    const file = join(root, 'checkpoint');
    const cycle = {
      startedAt: new Date().toISOString(),
      passes: 1,
      sessionsVisited: 0,
      dependenciesRemoved: 0,
      worktreesRetired: 0,
      dependencyBytesRemoved: 0,
    };
    const result = await saveSweep(
      file,
      new Set([
        randomBytes(1100000).toString('base64'),
        JSON.stringify(['p', null, '/repo/.verity-sessions/a']),
      ]),
      cycle,
      [],
      false,
      'p',
      new Map([['p', 'last']]),
    );
    const saved = await restoreSweep(file);
    expect(result).toBe('partial');
    await saveSweep(
      file,
      new Set([...(saved?.visited ?? []), randomBytes(1100000).toString('base64')]),
      cycle,
      [],
      false,
      'other',
    );
    expect((await restoreSweep(file))?.visited).toEqual(saved?.visited);
    expect(saved?.cycle).toBeUndefined();
    expect(saved?.cursors).toEqual([['p', 'last']]);
    const { scanOrphans } = await import('./session-storage-orphans.js');
    const paths = ['a', 'b'].map((id) => join('/repo', '.verity-sessions', id));
    const seen: string[] = [];
    await scanOrphans({
      root: '/repo',
      projectId: 'p',
      now: 100,
      grace: 10,
      old: Object.fromEntries(paths.map((path) => [path, 1])),
      paths,
      sessions: [],
      visited: new Set(saved?.visited),
      signal: new AbortController().signal,
      blockers: [],
      reclaim: async (path) => {
        seen.push(path);
      },
    });
    expect(seen).toEqual([...paths].reverse());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it('marks prior proof truncation in inventory diagnostics', () => {
  const summary = sessionStorageDiagnostics({
    proofsTruncated: true,
    blockers: [],
    dependenciesRemoved: [],
    worktreesRetired: [],
  } as unknown as import('./session-storage.js').SessionStorageReport);
  expect(summary.inventoryProofs.truncated).toBe(true);
});
it('reports only the latest proof for a retried installation independently of blocker truncation', () => {
  const observation = {
    path: '/a/node_modules',
    identity: 'a'.repeat(64),
    reason: 'unverified',
    usage: { allocated: 100, entries: 1, complete: true, linked: 0 },
  };
  const summary = sessionStorageDiagnostics({
    earlierTruncated: true,
    inventoryProofs: [observation, { ...observation, reason: 'verified' }],
    blockers: [],
    dependenciesRemoved: [],
    worktreesRetired: [],
  } as unknown as import('./session-storage.js').SessionStorageReport);
  expect(summary.inventoryProofs).toMatchObject({
    visited: 1,
    truncated: false,
    groups: [{ reason: 'verified', sampledBytes: 100 }],
  });
  expect(summary.blockerUsage.truncated).toBe(true);
});

it('resets grace for a live owner before an interrupted orphan attempt', async () => {
  const { scanOrphans } = await import('./session-storage-orphans.js');
  const paths = ['a', 'b'].map((id) => join('/repo', '.verity-sessions', id));
  let old: Record<string, number> = Object.fromEntries(paths.map((path) => [path, 1]));
  const seen: string[] = [];
  for (let pass = 0; pass < 2; pass++) {
    const controller = new AbortController();
    await scanOrphans({
      root: '/repo',
      projectId: 'p',
      now: 100,
      grace: 10,
      old,
      paths,
      sessions: pass ? [] : [{ sessionId: 'b', worktree: paths[1]! } as SessionRecord],
      visited: new Set(),
      signal: controller.signal,
      blockers: [],
      saveReset: async (next) => {
        old = next;
      },
      reclaim: async (path) => {
        seen.push(path);
        if (!pass) controller.abort();
      },
    });
  }
  expect(seen).toEqual([paths[0], paths[0]]);
});

it.each([1, 2])('retries transient lookup %s across a persisted restart', async (failAt) => {
  const root = mkdtempSync(join(tmpdir(), 'cycle-'));
  try {
    let calls = 0;
    for (let pass = 0; pass < 2; pass++) {
      const service = new SessionStorage({
        root: () => root,
        checkpoint: join(root, 'checkpoint'),
        continueAfterMs: 0,
        listProjects: async () => [{ id: 'p', kind: 'github' } as ProjectRecord],
        listSessions: async () => [
          {
            projectId: 'p',
            sessionId: 's',
            worktree: join(root, '.verity-sessions', 's'),
          } as SessionRecord,
        ],
        activity: async () => {
          if (++calls === failAt) throw new Error('lookup unavailable');
          return calls < failAt ? Date.now() : null;
        },
        mutate: async (_, __, run) => run(),
        withGit: async () => {
          throw new Error('unexpected');
        },
        pr: async () => null,
      });
      service.bind(
        async (_, run) => ({ ran: true, value: await run() }),
        () => false,
      );
      await service.runOnce();
      expect(service.lastReport?.completed === true).toBe(pass === 1);
      await service.stop();
    }
    expect(calls).toBe(failAt + 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('rejects simulated or observation-only progress after a mode change', async () => {
  const { saveSweep, restoreSweep } = await import('./session-storage-checkpoint.js');
  const root = mkdtempSync(join(tmpdir(), 'cycle-'));
  try {
    const file = join(root, 'checkpoint');
    const cycle = {
      startedAt: new Date().toISOString(),
      passes: 1,
      sessionsVisited: 1,
      dependenciesRemoved: 1,
      worktreesRetired: 0,
      dependencyBytesRemoved: 4096,
    };
    await saveSweep(file, new Set(['s']), cycle, [], false, undefined, new Map(), [], false, {
      dryRun: true,
      proofs: { mode: 'observe' },
    });
    expect(
      await restoreSweep(file, { dryRun: false, proofs: { mode: 'observe' } }),
    ).toBeUndefined();
    expect(await restoreSweep(file, { dryRun: true, proofs: { mode: 'enforce' } })).toBeUndefined();
    expect(
      (await restoreSweep(file, { dryRun: true, proofs: { mode: 'observe' } }))?.cycle,
    ).toEqual(cycle);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('retains a previous managed hold when another row names the project root', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cycle-'));
  try {
    const project = { id: 'p', kind: 'github' } as ProjectRecord;
    const worktree = join(root, '.verity-sessions', 'one');
    const sessions = [
      { projectId: 'p', sessionId: 'a', worktree },
      { projectId: 'p', sessionId: 'b', worktree: root },
    ] as SessionRecord[];
    const service = new SessionStorage({
      root: () => root,
      continueAfterMs: 0,
      sessionBudget: 1,
      listProjects: async () => [project],
      listSessions: async () => sessions,
      activity: async () => null,
      mutate: async () => {},
      withGit: async () => {
        throw new Error('Git unexpected');
      },
      pr: async () => null,
    });
    service.bind(
      async () => ({ ran: false }),
      () => true,
    );
    await service.runOnce();
    await service.runOnce();
    expect(service.lastReport?.earlierBlockers).toEqual([
      { path: worktree, reason: 'Session held' },
    ]);
    expect(service.lastReport?.usageComplete).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('samples canonical worktrees through a configured root alias but rejects linked children', async () => {
  const { measure, blockerUsage } = await import('./session-storage-usage.js');
  const root = mkdtempSync(join(tmpdir(), 'cycle-'));
  try {
    const real = join(root, 'actual');
    const alias = join(root, 'alias');
    const worktree = join(real, '.verity-sessions', 'one');
    mkdirSync(worktree, { recursive: true });
    symlinkSync(real, alias);
    writeFileSync(join(worktree, 'file'), Buffer.alloc(4096, 1));
    const projects = [{ id: 'p', kind: 'github' } as ProjectRecord];
    const sample = async (base: string, path: string) => {
      const report = {
        blockers: [{ path, reason: 'held' }],
      } as import('./session-storage.js').SessionStorageReport;
      await measure(() => base, report, projects, [
        { projectId: 'p', worktree: path } as SessionRecord,
      ]);
      return report;
    };
    const expected = await sample(real, worktree);
    expect((await sample(real, join(real, '.verity-document-sessions', 'one'))).usageComplete).toBe(
      true,
    );
    expect(expected.worktreeSampledBytes).toBeGreaterThan(0);
    for (const path of [worktree, join(alias, '.verity-sessions', 'one')]) {
      const observed = await sample(alias, path);
      expect(observed.worktreeSampledBytes).toBe(expected.worktreeSampledBytes);
      expect(observed.usageComplete).toBe(true);
      expect(blockerUsage(observed).groups[0]!.sampledBytes).toBe(expected.worktreeSampledBytes);
    }
    const inverse = await sample(real, join(alias, '.verity-sessions', 'one'));
    expect(inverse.usageComplete).toBe(true);
    expect(inverse.worktreeSampledBytes).toBe(expected.worktreeSampledBytes);
    const linked = join(real, '.verity-sessions', 'linked');
    symlinkSync(worktree, linked);
    const foreign = await sample(alias, linked);
    expect(foreign.usageComplete).toBe(false);
    expect(foreign.worktreeSampledBytes).toBe(0);
    const replaced = join(root, 'replaced');
    mkdirSync(replaced);
    symlinkSync(join(real, '.verity-sessions'), join(replaced, '.verity-sessions'));
    const escaped = await sample(replaced, join(replaced, '.verity-sessions', 'one'));
    expect(escaped.usageComplete).toBe(false);
    expect(escaped.worktreeSampledBytes).toBe(0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it('reports repeated orphan cancellations as deferred even after the cursor advances', async () => {
  const { scanOrphans } = await import('./session-storage-orphans.js');
  const { observeCoverage } = await import('./session-storage-usage.js');
  const path = '/repo/.verity-sessions/a';
  const visited = new Set<string>();
  for (let pass = 0; pass < 2; pass++) {
    const controller = new AbortController();
    await scanOrphans({
      root: '/repo',
      projectId: 'p',
      now: 100,
      grace: 10,
      old: { [path]: 1 },
      paths: [path],
      sessions: [],
      visited,
      signal: controller.signal,
      blockers: [],
      reclaim: async () => {
        controller.abort();
        controller.signal.throwIfAborted();
      },
    });
  }
  const report = { sessions: {} } as import('./session-storage.js').SessionStorageReport;
  observeCoverage(
    report,
    [{ id: 'p', kind: 'github' } as ProjectRecord],
    [],
    visited,
  )(undefined, new AbortController().signal, 100);
  expect(report.coverage?.deferredProjects).toBe(1);
});
it('keeps repeated failed activity lookups out of complete maintenance evidence', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cycle-'));
  try {
    const service = new SessionStorage({
      root: () => root,
      checkpoint: join(root, 'checkpoint'),
      continueAfterMs: 0,
      listProjects: async () => [{ id: 'p', kind: 'github' } as ProjectRecord],
      listSessions: async () => [
        {
          projectId: 'p',
          sessionId: 's',
          worktree: join(root, '.verity-sessions', 's'),
        } as SessionRecord,
      ],
      activity: async () => {
        throw new Error('lookup unavailable');
      },
      mutate: async () => {},
      withGit: async () => {
        throw new Error('unexpected');
      },
      pr: async () => null,
    });
    service.bind(
      async () => ({ ran: false }),
      () => false,
    );
    await service.runOnce();
    await service.runOnce();
    expect(service.lastReport?.coverage?.deferredProjects).toBe(1);
    await service.stop();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
