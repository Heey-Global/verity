import { readFile } from 'node:fs/promises';
import { MaintenanceImageError } from './maintenance-image.js';
import { evidenceId, evidenceSchema, storageEvidence } from './storage-evidence.js';
import { describe, expect, it, vi } from 'vitest';
import {
  RunnerCacheStorage,
  STATE_REFUSAL_CODES,
  runnerCacheTargetFromEnv,
} from './runner-cache-storage.js';

function response(overrides = {}) {
  return {
    ok: true,
    report: {
      observedAt: new Date().toISOString(),
      sharedBytes: 30,
      legacyBytes: 10,
      removedBytes: 20,
      legacyCachesRemoved: 1,
      sharedCachePruned: false,
      usageComplete: true,
      blockers: [],
      ...overrides,
    },
  };
}

describe('runner cache storage', () => {
  it.each([
    'image-unavailable',
    'image-preparation-failed',
    'image-preparation-timeout',
    'image-preparation-cancelled',
  ] as const)('reports %s separately from unsupported capabilities', async (code) => {
    const storage = new RunnerCacheStorage({
      listRuntimes: async () => [{ projectId: 'one', sessionIds: [] }],
      request: async () => {
        throw new MaintenanceImageError(code);
      },
    });
    await storage.runOnce();
    expect(storage.lastReport?.blockers).toEqual([
      `Project one: [${code}] runner cache maintenance unavailable or invalid; caches retained where unverified.`,
    ]);
    expect(storage.lastReport?.removedBytes).toBe(0);
  });

  it('collects sequentially with a shared default target and aggregates retained usage separately from removals', async () => {
    let active = 0;
    const request = vi.fn(async (id: string) => {
      active += 1;
      expect(active).toBe(1);
      await Promise.resolve();
      active -= 1;
      return response({ sharedCachePruned: id === 'two' });
    });
    const storage = new RunnerCacheStorage({
      listRuntimes: async () => [
        { projectId: 'one', sessionIds: ['idle', 'idle'] },
        { projectId: 'two', sessionIds: [] },
      ],
      request,
    });
    await storage.runOnce();
    expect(request.mock.calls).toEqual([
      ['one', ['idle'], 4 * 1024 ** 3],
      ['two', [], 4 * 1024 ** 3],
    ]);
    expect(storage.lastReport).toMatchObject({
      sharedBytes: 60,
      legacyBytes: 20,
      removedBytes: 40,
      legacyCachesRemoved: 2,
      sharedCachesPruned: 1,
      usageComplete: true,
    });
  });

  it('coalesces concurrent passes and allows a later pass', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const request = vi.fn(async () => {
      await gate;
      return response();
    });
    const storage = new RunnerCacheStorage({
      listRuntimes: async () => [{ projectId: 'one', sessionIds: [] }],
      request,
    });
    const first = storage.runOnce();
    expect(storage.runOnce()).toBe(first);
    release();
    await first;
    await storage.runOnce();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('uses a configured target and retains unknown measurements without discarding independent removals', async () => {
    const request = vi.fn(async (id: string) => {
      if (id === 'bad') throw new Error('private transport detail');
      return response({
        sharedBytes: null,
        usageComplete: false,
        blockers: ['Shared cache is busy'],
      });
    });
    const storage = new RunnerCacheStorage({
      maxBytes: 128,
      listRuntimes: async () => [
        { projectId: 'bad', sessionIds: [] },
        { projectId: 'good', sessionIds: ['idle'] },
      ],
      request,
    });
    await storage.runOnce();
    expect(request).toHaveBeenCalledWith('good', ['idle'], 128);
    expect(storage.lastReport).toMatchObject({
      sharedBytes: null,
      legacyBytes: null,
      removedBytes: 20,
      usageComplete: false,
    });
    expect(storage.lastReport?.blockers.join(' ')).toContain('Shared cache is busy');
    expect(storage.lastReport?.blockers.join(' ')).not.toContain('private transport detail');
  });

  it.each([
    { ok: false, error: 'unsupported request' },
    response({ removedBytes: -1 }),
    response({ sharedBytes: Infinity }),
  ])('rejects an unsupported or invalid broker response', async (result) => {
    const storage = new RunnerCacheStorage({
      listRuntimes: async () => [{ projectId: 'one', sessionIds: [] }],
      request: async () => result,
    });
    await storage.runOnce();
    expect(storage.lastReport).toMatchObject({
      sharedBytes: null,
      legacyBytes: null,
      removedBytes: 0,
      usageComplete: false,
    });
  });

  it('bounds unknown inventories and does not send oversized requests', async () => {
    const request = vi.fn();
    const storage = new RunnerCacheStorage({
      listRuntimes: async () => [
        { projectId: 'one', sessionIds: Array.from({ length: 513 }, (_, index) => String(index)) },
      ],
      request,
    });
    await storage.runOnce();
    expect(request).not.toHaveBeenCalled();
    expect(storage.lastReport?.usageComplete).toBe(false);
    expect(storage.lastReport?.sharedBytes).toBeNull();
  });

  it('stops starting projects at the pass deadline while preserving measured removals', async () => {
    const now = vi
      .spyOn(Date, 'now')
      .mockReturnValueOnce(0)
      .mockReturnValueOnce(0)
      .mockReturnValue(60_000);
    try {
      const request = vi.fn(async () => response());
      const storage = new RunnerCacheStorage({
        listRuntimes: async () => [
          { projectId: 'one', sessionIds: [] },
          { projectId: 'two', sessionIds: [] },
        ],
        request,
      });
      await storage.runOnce();
      expect(request).toHaveBeenCalledTimes(1);
      expect(storage.lastReport).toMatchObject({
        sharedBytes: null,
        legacyBytes: null,
        removedBytes: 20,
        usageComplete: false,
      });
      expect(storage.lastReport?.blockers.join(' ')).toContain('deadline');
    } finally {
      now.mockRestore();
    }
  });

  it('resumes with the next project after a deadline instead of starving it', async () => {
    let time = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => time);
    try {
      const request = vi.fn(async () => {
        time += 60_000;
        return response();
      });
      const storage = new RunnerCacheStorage({
        listRuntimes: async () => [
          { projectId: 'one', sessionIds: [] },
          { projectId: 'two', sessionIds: [] },
        ],
        request,
      });
      await storage.runOnce();
      await storage.runOnce();
      expect(request).toHaveBeenCalledTimes(2);
      expect(request).toHaveBeenNthCalledWith(1, 'one', [], 4 * 1024 ** 3);
      expect(request).toHaveBeenNthCalledWith(2, 'two', [], 4 * 1024 ** 3);
    } finally {
      clock.mockRestore();
    }
  });

  it('rotates a runtime inventory larger than the per-pass limit', async () => {
    const request = vi.fn(async () => response());
    const storage = new RunnerCacheStorage({
      listRuntimes: async () =>
        Array.from({ length: 1001 }, (_, index) => ({
          projectId: `p${String(index).padStart(4, '0')}`,
          sessionIds: [],
        })),
      request,
    });
    await storage.runOnce();
    expect(request).toHaveBeenCalledTimes(1000);
    expect(storage.lastReport?.usageComplete).toBe(false);
    await storage.runOnce();
    expect(request).toHaveBeenNthCalledWith(1001, 'p1000', [], 4 * 1024 ** 3);
  });

  it('resumes incomplete scans promptly without waiting for the daily scheduler', async () => {
    vi.useFakeTimers();
    const request = vi
      .fn()
      .mockResolvedValueOnce({
        ...response({ usageComplete: false, legacyBytes: null }),
        maintenancePending: true,
      })
      .mockResolvedValue(response());
    const storage = new RunnerCacheStorage({
      listRuntimes: async () => [{ projectId: 'one', sessionIds: [] }],
      request,
    });
    try {
      await storage.runOnce();
      expect(request).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(request).toHaveBeenCalledTimes(2);
      expect(storage.lastReport?.usageComplete).toBe(true);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      await storage.stop();
      vi.useRealTimers();
    }
  });

  it('drains an active continuation before shutdown and admits no further projects', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const active = new Promise<void>((resolve) => {
      release = resolve;
    });
    const request = vi
      .fn()
      .mockResolvedValueOnce({ ...response(), maintenancePending: true })
      .mockResolvedValueOnce(response())
      .mockImplementationOnce(async () => {
        await active;
        return response();
      });
    const storage = new RunnerCacheStorage({
      listRuntimes: async () => [
        { projectId: 'one', sessionIds: [] },
        { projectId: 'two', sessionIds: [] },
      ],
      request,
    });
    try {
      await storage.runOnce();
      await vi.advanceTimersByTimeAsync(1000);
      expect(request).toHaveBeenCalledTimes(3);
      let closed = false;
      const closing = storage.stop().then(() => {
        closed = true;
      });
      await Promise.resolve();
      expect(closed).toBe(false);
      release();
      await closing;
      expect(closed).toBe(true);
      await storage.runOnce();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(request).toHaveBeenCalledTimes(3);
    } finally {
      release();
      await storage.stop();
      vi.useRealTimers();
    }
  });

  it('cancels continuation scheduling when the Server closes', async () => {
    vi.useFakeTimers();
    const request = vi.fn(async () => ({
      ...response({ usageComplete: false }),
      maintenancePending: true,
    }));
    const storage = new RunnerCacheStorage({
      listRuntimes: async () => [{ projectId: 'one', sessionIds: [] }],
      request,
    });
    try {
      await storage.runOnce();
      await storage.stop();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      await storage.stop();
      vi.useRealTimers();
    }
  });

  it('reports failed enumeration as unknown rather than zero', async () => {
    const storage = new RunnerCacheStorage({
      listRuntimes: async () => {
        throw new Error('unavailable');
      },
      request: vi.fn(),
    });
    await storage.runOnce();
    expect(storage.lastReport).toMatchObject({
      sharedBytes: null,
      legacyBytes: null,
      usageComplete: false,
    });
  });

  it.each([0, -1, NaN, Infinity, 1.5])('rejects invalid target %s', (maxBytes) => {
    expect(
      () => new RunnerCacheStorage({ maxBytes, listRuntimes: async () => [], request: vi.fn() }),
    ).toThrow('positive safe integer');
  });
});

describe('runner cache environment target', () => {
  it.each([undefined, '', '   '])('leaves the default target for %s', (value) => {
    expect(runnerCacheTargetFromEnv(value)).toBeUndefined();
  });
  it('accepts a positive integer byte target with surrounding whitespace', () => {
    expect(runnerCacheTargetFromEnv(' 4294967296 ')).toBe(4 * 1024 ** 3);
  });
  it.each(['0', '-1', 'NaN', 'Infinity', '1.5', '1e3', '9007199254740992'])(
    'rejects invalid target %s',
    (value) => {
      expect(() => runnerCacheTargetFromEnv(value)).toThrow('positive safe integer');
    },
  );
});

describe('bounded runner cache failure diagnostics', () => {
  it.each([
    ['EACCES', 'supervisor-access-denied'],
    ['EPERM', 'supervisor-access-denied'],
    ['ENOENT', 'supervisor-unavailable'],
    ['ECONNREFUSED', 'supervisor-unavailable'],
    ['ETIMEDOUT', 'supervisor-timeout'],
    ['UNKNOWN', 'unclassified-failure'],
  ])('classifies transport %s without leaking its message', async (code, expected) => {
    const storage = new RunnerCacheStorage({
      listRuntimes: async () => [{ projectId: 'one', sessionIds: [] }],
      request: async () => {
        throw Object.assign(new Error('/private/token'), { code });
      },
    });
    await storage.runOnce();
    expect(storage.lastReport?.blockers.join(' ')).toContain(`[${expected}]`);
    expect(JSON.stringify(storage.lastReport)).not.toContain('/private/token');
    expect(storage.lastReport).toMatchObject({
      usageComplete: false,
      removedBytes: 0,
      sharedBytes: null,
    });
  });
  it.each([
    {
      code: 'turn-ownership-unknown',
      counts: { missingState: 1, invalidState: 2, unsettledWithoutSession: 3 },
    },
    { code: 'unsupported' },
    { code: 'broker-unavailable' },
  ])('preserves allowlisted structured diagnostics %j across mixed projects', async (failure) => {
    const storage = new RunnerCacheStorage({
      listRuntimes: async () => [
        { projectId: 'one', sessionIds: [] },
        { projectId: 'two', sessionIds: [] },
      ],
      request: async (id) => {
        if (id === 'one')
          throw Object.assign(new Error('secret'), {
            runnerCacheFailure: { ...failure, private: 'secret' },
          });
        return response();
      },
    });
    await storage.runOnce();
    expect(storage.lastReport?.blockers.join(' ')).toContain(`[${failure.code}]`);
    if (failure.counts)
      expect(storage.lastReport?.blockers.join(' ')).toContain(
        'missingState=1, invalidState=2, unsettledWithoutSession=3',
      );
    expect(JSON.stringify(storage.lastReport)).not.toContain('secret');
    expect(storage.lastReport).toMatchObject({ removedBytes: 20, usageComplete: false });
  });
  it.each([
    { code: 'private secret' },
    {
      code: 'turn-ownership-unknown',
      counts: { missingState: 1e9, invalidState: 0, unsettledWithoutSession: 0 },
    },
    {
      code: 'turn-ownership-unknown',
      counts: { missingState: -1, invalidState: 0, unsettledWithoutSession: 0 },
    },
  ])('rejects unsafe diagnostic metadata %j', async (failure) => {
    const storage = new RunnerCacheStorage({
      listRuntimes: async () => [{ projectId: 'one', sessionIds: [] }],
      request: async () => {
        throw Object.assign(new Error('secret'), { runnerCacheFailure: failure });
      },
    });
    await storage.runOnce();
    expect(storage.lastReport?.blockers[0]).toContain('[unclassified-failure]');
    expect(JSON.stringify(storage.lastReport)).not.toContain('secret');
  });
  it('withholds arbitrary broker report blockers', async () => {
    const storage = new RunnerCacheStorage({
      listRuntimes: async () => [{ projectId: 'one', sessionIds: [] }],
      request: async () => response({ blockers: ['EPERM /private/token'], usageComplete: false }),
    });
    await storage.runOnce();
    expect(storage.lastReport?.blockers[0]).toContain('[unclassified-cache-blocker]');
    expect(JSON.stringify(storage.lastReport)).not.toContain('/private/token');
  });
  it('reports unowned session homes once per pass with their count', async () => {
    const storage = new RunnerCacheStorage({
      listRuntimes: async () => [{ projectId: 'one', sessionIds: [] }],
      request: async () =>
        response({
          blockers: ['session home ownership is unknown'],
          unownedSessionHomes: 3,
          legacyBytes: null,
          usageComplete: false,
        }),
    });
    await storage.runOnce();
    expect(storage.lastReport?.blockers).toEqual([
      'Project one: session home ownership is unknown (3 session homes retained) reports=1 blockedBytes=unknown projectSharedBytes=30 projectLegacyBytes=unknown usageComplete=false',
    ]);
  });
});

describe('unowned session home usage', () => {
  it('carries the read-only measurement into the runtime sample and its diagnostics', async () => {
    const usage = {
      homes: 3,
      measured: 2,
      oversized: 0,
      bytes: 5_000,
      cacheBytes: 3_000,
      withDeletedMarker: 1,
      deletedMarkers: 1,
      idleHomes: 1,
      idleBytes: 2_000,
      oldestChange: '2026-10-01T00:00:00.000Z',
      newestChange: '2026-12-20T00:00:00.000Z',
      complete: false,
    };
    const storage = new RunnerCacheStorage({
      listRuntimes: async () => [
        { projectId: 'one', sessionIds: [] },
        { projectId: 'two', sessionIds: [] },
      ],
      request: async (projectId) =>
        projectId === 'one' ? response({ unownedHomeUsage: usage }) : response(),
    });
    await storage.runOnce();
    const samples = storage.lastReport?.coverage?.samples ?? [];
    expect(storage.lastReport?.coverage?.measured).toMatchObject({
      unownedHomes: { projects: 1, completeProjects: 0, bytes: 5000 },
      idleUnownedHomes: { projects: 1, completeProjects: 0, bytes: 2000 },
    });
    // Unowned bytes count toward a sample's size, so that runtime ranks first.
    expect(samples[0]?.unownedHomes).toEqual(usage);
    expect(samples[1]?.unownedHomes).toBeUndefined();
    const evidence = storageEvidence(
      { runnerCaches: storage.lastReport ?? null },
      usage.newestChange,
    );
    expect(evidenceSchema.parse(evidence).largest.runner[0]?.unownedHomes).toEqual(usage);
  });

  it('keeps the runtime report when an agent-set change time is out of range', async () => {
    const storage = new RunnerCacheStorage({
      listRuntimes: async () => [{ projectId: 'one', sessionIds: [] }],
      request: async () =>
        response({
          unownedHomeUsage: {
            homes: 1,
            measured: 1,
            oversized: 0,
            bytes: 10,
            cacheBytes: 0,
            withDeletedMarker: 0,
            deletedMarkers: 0,
            idleHomes: 0,
            idleBytes: 0,
            oldestChange: '+275760-09-13T00:00:00.000Z',
            newestChange: '+275760-09-13T00:00:00.000Z',
            complete: true,
          },
        }),
    });
    await storage.runOnce();
    expect(storage.lastReport?.blockers).toEqual([]);
    expect(storage.lastReport?.coverage?.samples[0]?.unownedHomes).toMatchObject({
      bytes: 10,
      oldestChange: null,
      newestChange: null,
    });
  });
});

describe('runner cache maintenance retry backoff', () => {
  it('backs off failures per project, caps the delay, and resets after success', async () => {
    let now = 0;
    let fail = true;
    const request = vi.fn(async (id: string) => {
      if (id === 'bad' && fail) throw new Error('unavailable');
      return response();
    });
    const storage = new RunnerCacheStorage({
      now: () => now,
      listRuntimes: async () => [
        { projectId: 'bad', sessionIds: [] },
        { projectId: 'good', sessionIds: [] },
      ],
      request,
    });
    const badCalls = () => request.mock.calls.filter(([id]) => id === 'bad').length;
    const goodCalls = () => request.mock.calls.filter(([id]) => id === 'good').length;
    for (const delay of [5, 10, 20, 40, 60, 60]) {
      await storage.runOnce();
      const before = badCalls();
      now += delay * 60_000 - 1;
      await storage.runOnce();
      expect(badCalls()).toBe(before);
      expect(storage.lastReport).toMatchObject({ usageComplete: false, sharedBytes: null });
      expect(storage.lastReport?.blockers.join(' ')).toContain('retry deferred');
      now += 1;
    }
    fail = false;
    await storage.runOnce();
    const successes = badCalls();
    await storage.runOnce();
    expect(badCalls()).toBe(successes + 1);
    expect(goodCalls()).toBe(14);
    fail = true;
    await storage.runOnce();
    const before = badCalls();
    now += 5 * 60_000;
    await storage.runOnce();
    expect(badCalls()).toBe(before + 1);
  });

  it('does not back off refusals the supervisor raises before starting maintenance', async () => {
    // Derive the pre-helper codes from the supervisor: a new pre-helper refusal
    // left out of STATE_REFUSAL_CODES would silently defer recovery for an hour.
    const supervisor = await readFile(
      new URL(
        // The source module: the shipped bundle rewrites string quotes.
        '../../../features/verity-sandbox-toolkit/src/runner-supervisor/requests.mjs',
        import.meta.url,
      ),
      'utf8',
    );
    const reclaim = supervisor.slice(
      supervisor.indexOf("case 'reclaim-package-caches':"),
      supervisor.indexOf(
        'brokerStorageRequest(',
        supervisor.indexOf("case 'reclaim-package-caches':"),
      ),
    );
    const codes = [...reclaim.matchAll(/fail\('([a-z-]+)'/gu)].map(([, code]) => code!);
    expect(codes.length).toBeGreaterThan(0);
    for (const code of codes) {
      expect(STATE_REFUSAL_CODES).toContain(code);
      let refuse = true;
      const request = vi.fn(async () => {
        if (refuse) throw Object.assign(new Error('blocked'), { runnerCacheFailure: { code } });
        return response();
      });
      const storage = new RunnerCacheStorage({
        now: () => 0,
        listRuntimes: async () => [{ projectId: 'one', sessionIds: [] }],
        request,
      });
      await storage.runOnce();
      expect(storage.lastReport?.blockers.join(' ')).toContain(`[${code}]`);
      refuse = false;
      await storage.runOnce();
      expect(request).toHaveBeenCalledTimes(2);
      expect(storage.lastReport?.blockers.join(' ')).not.toContain('retry deferred');
    }
  });

  it('stamps the report with the injected clock', async () => {
    const storage = new RunnerCacheStorage({
      now: () => Date.UTC(2030, 0, 2),
      listRuntimes: async () => [],
      request: async () => response(),
    });
    await storage.runOnce();
    expect(storage.lastReport?.observedAt).toBe('2030-01-02T00:00:00.000Z');
  });

  it('discards retry state for removed projects', async () => {
    let present = true;
    const request = vi.fn(async () => {
      throw new Error('unavailable');
    });
    const storage = new RunnerCacheStorage({
      now: () => 0,
      listRuntimes: async () => (present ? [{ projectId: 'one', sessionIds: [] }] : []),
      request,
    });
    await storage.runOnce();
    present = false;
    await storage.runOnce();
    present = true;
    await storage.runOnce();
    expect(request).toHaveBeenCalledTimes(2);
  });
});

describe('helper failure reporting and backoff', () => {
  it('logs only safe diagnostics and defers further helper requests', async () => {
    const onFailure = vi.fn();
    const request = vi.fn(async () => {
      throw Object.assign(new Error('/private/token'), {
        runnerCacheFailure: {
          code: 'maintenance-helper-failed',
          phase: 'start',
          memoryBytes: 256 * 1024 ** 2,
          pidsLimit: 32,
          exitCode: 2,
          outputBytes: 60,
          reason: 'resource-unavailable',
          stderr: '/private/token',
        },
        runnerCacheCleanupFailed: true,
      });
    });
    const storage = new RunnerCacheStorage({
      now: () => 0,
      listRuntimes: async () => [{ projectId: 'one', sessionIds: [] }],
      request,
      onFailure,
    });
    await storage.runOnce();
    await storage.runOnce();
    expect(request).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledExactlyOnceWith({
      projectId: 'one',
      reason:
        '[maintenance-helper-failed] phase=start memoryBytes=268435456 pidsLimit=32 reason=resource-unavailable exitCode=2 outputBytes=60 cleanupFailed=true',
      retryAfter: '1970-01-01T00:05:00.000Z',
    });
    expect(JSON.stringify(storage.lastReport)).not.toContain('/private/token');
    expect(storage.lastReport?.blockers.join(' ')).toContain('retry deferred');
  });
  it.each([{ reason: '/private/token' }, { phase: '/private/token' }])(
    'does not log arbitrary helper metadata supplied by peers: %j',
    async (metadata) => {
      const onFailure = vi.fn();
      const storage = new RunnerCacheStorage({
        listRuntimes: async () => [{ projectId: 'one', sessionIds: [] }],
        onFailure,
        request: async () => {
          throw Object.assign(new Error('unavailable'), {
            runnerCacheFailure: { code: 'maintenance-helper-failed', ...metadata },
          });
        },
      });
      await storage.runOnce();
      expect(onFailure.mock.calls[0]?.[0].reason).toBe('[unclassified-failure]');
      expect(JSON.stringify(onFailure.mock.calls)).not.toContain('/private/token');
    },
  );
});

describe('durable runner queue', () => {
  it('rotates even past unfinished projects after restarts, using only live sessions', async () => {
    const { mkdtemp, rm } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const root = await mkdtemp(tmpdir() + '/queue-');
    const checkpoint = root + '/progress';
    const seen: string[] = [];
    try {
      for (let pass = 0; pass < 4; pass++) {
        let now = 0;
        const storage = new RunnerCacheStorage({
          checkpoint,
          now: () => now,
          listRuntimes: async () =>
            ['a', 'b', 'c'].map((projectId) => ({ projectId, sessionIds: ['session' + pass] })),
          request: async (id, sessions) => {
            seen.push(id + sessions.join());
            now += 60000;
            return { ...response(), maintenancePending: id === 'a' };
          },
        });
        await storage.runOnce();
        await storage.stop();
        expect(await readFile(checkpoint, 'utf8')).not.toContain('session' + pass);
        if (pass === 2) expect(storage.scope?.open).toEqual([]);
      }
      expect(seen).toEqual(['asession0', 'bsession1', 'csession2', 'asession3']);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
  it('rejects duplicate runtime owners before broker access', async () => {
    const request = vi.fn();
    const storage = new RunnerCacheStorage({
      request,
      listRuntimes: async () =>
        ['first', 'second'].map((id) => ({ projectId: 'one', sessionIds: [id] })),
    });
    await storage.runOnce();
    expect(request).not.toHaveBeenCalled();
    expect(storage.lastReport?.usageComplete).toBe(false);
  });
  it('separates repeated reports from homes and leaves unknown blocker bytes unknown', async () => {
    const storage = new RunnerCacheStorage({
      listRuntimes: async () => [{ projectId: 'one', sessionIds: [] }],
      request: async () =>
        response({
          blockers: Array(3).fill('session home ownership is unknown'),
          unownedSessionHomes: 2,
          turnOwnershipCounts: { missingState: 1, invalidState: 2, unsettledWithoutSession: 3 },
          legacyBytes: null,
          usageComplete: false,
        }),
    });
    await storage.runOnce();
    expect(storage.lastReport?.blockers).toHaveLength(2);
    expect(storage.lastReport?.blockers.join(' ')).toContain('2 session homes retained');
    expect(storage.lastReport?.blockers.join(' ')).toContain('reports=3');
    expect(storage.lastReport?.blockers.join(' ')).toContain('blockedBytes=unknown');
  });
});
it('does not diagnose unknown turns for known busy owners', async () => {
  const storage = new RunnerCacheStorage({
    listRuntimes: async () => [{ projectId: 'one', sessionIds: [] }],
    request: async () =>
      response({
        blockers: [
          'Runner sessions have unsettled turns; their legacy package caches were retained',
        ],
        turnOwnershipCounts: { missingState: 0, invalidState: 0, unsettledWithoutSession: 0 },
        legacyBytes: null,
        usageComplete: false,
      }),
  });
  await storage.runOnce();
  expect(storage.lastReport?.blockers.join(' ')).not.toContain('turn-ownership-unknown');
  expect(storage.lastReport?.blockers.join(' ')).toContain(
    'projectSharedBytes=30 projectLegacyBytes=unknown usageComplete=false',
  );
});
it.each(['symlink', 'corrupt', 'future'])('retains caches on %s runner progress', async (kind) => {
  const { mkdtemp, rm, writeFile, symlink } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const root = await mkdtemp(tmpdir() + '/queue-');
  const checkpoint = root + '/progress';
  const request = vi.fn();
  try {
    await writeFile(root + '/other', '{"version":1,"pending":[]}');
    if (kind === 'symlink') await symlink(root + '/other', checkpoint);
    else await writeFile(checkpoint, kind === 'future' ? '{"version":2,"pending":[]}' : '{');
    const storage = new RunnerCacheStorage({
      checkpoint,
      listRuntimes: async () => [{ projectId: 'one', sessionIds: [] }],
      request,
    });
    await storage.runOnce();
    expect(storage.lastReport?.usageComplete).toBe(false);
    expect(request).not.toHaveBeenCalled();
    expect(await readFile(root + '/other', 'utf8')).toBe('{"version":1,"pending":[]}');
    await storage.runOnce();
    expect(request).toHaveBeenCalledOnce();
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
it('continues a live broker scan before expiry while advancing normal rotation', async () => {
  let time = 0;
  const seen: string[] = [];
  const storage = new RunnerCacheStorage({
    now: () => time,
    listRuntimes: async () =>
      ['a', 'b', 'c', 'd', 'e', 'f'].map((projectId) => ({ projectId, sessionIds: [] })),
    request: async (id) => {
      seen.push(id);
      time += 60000;
      return { ...response(), maintenancePending: id === 'a' && time < 240000 };
    },
  });
  for (let i = 0; i < 5; i++) await storage.runOnce();
  await storage.stop();
  expect(seen).toEqual(['a', 'a', 'b', 'a', 'c']);
});
it('shares continuation slots among simultaneous pending projects', async () => {
  let time = 0;
  const seen: string[] = [];
  const storage = new RunnerCacheStorage({
    now: () => time,
    listRuntimes: async () =>
      ['a', 'b', 'c', 'd', 'e', 'f'].map((projectId) => ({ projectId, sessionIds: [] })),
    request: async (id) => {
      seen.push(id);
      time += 60000;
      return { ...response(), maintenancePending: id === 'a' || id === 'b' };
    },
  });
  for (let i = 0; i < 8; i++) await storage.runOnce();
  await storage.stop();
  expect(seen).toEqual(['a', 'a', 'b', 'a', 'c', 'a', 'd', 'b']);
});
it('never resets a queue through a symlinked root', async () => {
  const { mkdtemp, rm, writeFile, symlink } = await import('node:fs/promises');
  const root = await mkdtemp((await import('node:os')).tmpdir() + '/queue-');
  try {
    await writeFile(root + '/progress', 'protected');
    await symlink(root, root + '/alias');
    const request = vi.fn();
    const storage = new RunnerCacheStorage({
      checkpoint: root + '/alias/progress',
      request,
      listRuntimes: async () => [{ projectId: 'one', sessionIds: [] }],
    });
    await storage.runOnce();
    expect(request).not.toHaveBeenCalled();
    expect(await readFile(root + '/progress', 'utf8')).toBe('protected');
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
it('preserves rotation on overflow of the pending queue', async () => {
  const { saveRunnerQueue, restoreRunnerQueue } = await import('./runner-cache-checkpoint.js');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const root = await mkdtemp((await import('node:os')).tmpdir() + '/queue-');
  try {
    const pending = new Set(Array.from({ length: 1001 }, (_, i) => 'project' + i));
    await saveRunnerQueue(root + '/progress', 'project1000', pending);
    const saved = await restoreRunnerQueue(root + '/progress');
    expect(saved?.next).toBe('project1000');
    expect(saved?.pending).toHaveLength(1000);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
it('finishes four long broker scans despite expiry under sustained load', async () => {
  let time = 0;
  const progress = new Map<string, { at: number; pages: number }>();
  const finished = new Set<string>();
  const storage = new RunnerCacheStorage({
    now: () => time,
    listRuntimes: async () =>
      ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((projectId) => ({ projectId, sessionIds: [] })),
    request: async (id) => {
      const old = progress.get(id);
      const pages = (old && time - old.at < 240000 ? old.pages : 0) + 1;
      time += 60000;
      progress.set(id, { at: time, pages });
      if (pages >= 6) finished.add(id);
      return { ...response(), maintenancePending: id < 'e' && !finished.has(id) };
    },
  });
  for (let i = 0; i < 200 && finished.size < 4; i++) {
    await storage.runOnce();
    time += 1000;
  }
  await storage.stop();
  expect([...finished].sort()).toEqual(['a', 'b', 'c', 'd']);
});

it('closes coverage with 26 successes and four blocked attempts while retaining cleanup debt', async () => {
  const storage = new RunnerCacheStorage({
    now: () => 1000,
    listRuntimes: async () =>
      Array.from({ length: 30 }, (_, i) => ({ projectId: String(i), sessionIds: [] })),
    request: async (id) => {
      if (Number(id) >= 27)
        throw Object.assign(new Error(), { runnerCacheFailure: { code: 'runtime-not-idle' } });
      if (id === '26') throw new Error();
      return response();
    },
  });
  await storage.runOnce();
  expect(storage.lastReport?.coverage).toMatchObject({ visited: 30, pending: 4 });
  expect(storage.lastReport?.usageComplete).toBe(false);
  expect(storage.scope?.done).toHaveLength(30);
  expect(storage.lastReport?.coverage?.measured).toMatchObject({
    shared: { bytes: 780, projects: 26 },
    legacy: { bytes: 260, projects: 26 },
    unownedHomes: { bytes: null, projects: 0 },
  });
  expect(storage.scope?.open).toEqual([]);
  await storage.runOnce();
  expect(storage.lastReport?.coverage).toMatchObject({ visited: 29, deferred: 1, pending: 4 });
});

it('resumes just the unreached tail after a deadline, then goes quiet', async () => {
  vi.useFakeTimers();
  let time = 0;
  const seen: string[] = [];
  const storage = new RunnerCacheStorage({
    now: () => time,
    listRuntimes: async () => ['a', 'b', 'c'].map((projectId) => ({ projectId, sessionIds: [] })),
    request: async (id) => {
      seen.push(id);
      if (id === 'a') time += 60000;
      return response();
    },
  });
  try {
    await storage.runOnce();
    expect(storage.lastReport?.coverage?.outstanding).toEqual(
      ['b', 'c'].map((id) => ({ project: evidenceId(id), reason: 'not-reached', ageMs: 60000 })),
    );
    await vi.advanceTimersByTimeAsync(61000);
    expect(seen).toEqual(['a', 'b', 'c']);
    expect(storage.scope?.open).toEqual([]);
    expect(storage.resumeDelay).toBeNull();
    expect(storage.lastReport?.sharedBytes).toBeNull();
  } finally {
    await storage.stop();
    vi.useRealTimers();
  }
});

it('does not reschedule an inventory that consumed the entire budget', async () => {
  let time = 0;
  const storage = new RunnerCacheStorage({
    now: () => time,
    listRuntimes: async () => {
      time += 60000;
      return [{ projectId: 'a', sessionIds: [] }];
    },
    request: vi.fn(),
  });
  await storage.runOnce();
  expect(storage.resumeDelay).toBeNull();
  expect(storage.scope?.open).toEqual([evidenceId('a')]);
});

it('retries only the matching project mutation once, even when it came due during the pass', async () => {
  vi.useFakeTimers();
  const seen: string[] = [];
  const storage = new RunnerCacheStorage({
    listRuntimes: async () => ['a', 'b', 'c'].map((projectId) => ({ projectId, sessionIds: [] })),
    request: async (id) => {
      seen.push(id);
      if (id === 'c') {
        vi.setSystemTime(Date.now() + 20000);
        return response();
      }
      throw Object.assign(new Error('project a already has a mutation in progress'), {
        name: 'ProvisioningError',
      });
    },
  });
  try {
    await storage.runOnce();
    expect(storage.lastReport?.coverage?.outstanding).toEqual([
      { project: evidenceId('a'), reason: 'project-mutation-in-progress', ageMs: 20000 },
      { project: evidenceId('b'), reason: 'unclassified-failure', ageMs: 20000 },
    ]);
    await vi.advanceTimersByTimeAsync(120000);
    expect(seen).toEqual(['a', 'b', 'c', 'a']);
    expect(storage.resumeDelay).toBeNull();
    expect(storage.scope?.open).toEqual([]);
  } finally {
    await storage.stop();
    vi.useRealTimers();
  }
});

it('restores unresolved failures and identifies ownership counts without blocker text', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const root = await mkdtemp(tmpdir() + '/lap-');
  let time = 0;
  const seen: string[] = [];
  try {
    const create = () =>
      new RunnerCacheStorage({
        checkpoint: root + '/progress',
        now: () => time,
        listRuntimes: async () => ['a', 'b'].map((projectId) => ({ projectId, sessionIds: [] })),
        request: async (id) => {
          seen.push(id);
          if (id === 'a') {
            time += 60000;
            throw Object.assign(new Error(), { runnerCacheFailure: { code: 'runtime-not-idle' } });
          }
          return response({
            turnOwnershipCounts: { missingState: 1, invalidState: 0, unsettledWithoutSession: 0 },
            usageComplete: false,
          });
        },
      });
    const first = create();
    await first.runOnce();
    await first.stop();
    time += 5000;
    const next = create();
    await next.runOnce();
    await next.stop();
    expect(seen).toEqual(['a', 'b']);
    expect(next.lastReport?.coverage?.outstanding).toEqual([
      { project: evidenceId('a'), reason: 'runtime-not-idle', ageMs: 5000 },
      { project: evidenceId('b'), reason: 'turn-ownership-unknown', ageMs: 0 },
    ]);
    const afterRound = create();
    await afterRound.runOnce();
    await afterRound.stop();
    expect(afterRound.lastReport?.coverage?.outstanding).toContainEqual({
      project: evidenceId('a'),
      reason: 'runtime-not-idle',
      ageMs: 65000,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('keeps failure age independent of later coverage gaps and ambiguous owners', async () => {
  let time = 0;
  let pass = 0;
  const storage = new RunnerCacheStorage({
    now: () => time,
    listRuntimes: async () =>
      (++pass === 3 ? ['a', 'b', 'c', 'c'] : ['a', 'b']).map((projectId) => ({
        projectId,
        sessionIds: [],
      })),
    request: async (id) => {
      if (id === 'a') {
        if (pass === 2) time += 60000;
        return response();
      }
      throw Object.assign(new Error(), { runnerCacheFailure: { code: 'runtime-not-idle' } });
    },
  });
  try {
    await storage.runOnce();
    time += 5000;
    await storage.runOnce();
    const issue = { project: evidenceId('b'), reason: 'runtime-not-idle', ageMs: 65000 };
    expect(storage.lastReport?.coverage?.outstanding).toEqual([
      issue,
      { project: evidenceId('b'), reason: 'not-reached', ageMs: 60000 },
    ]);
    await storage.runOnce();
    expect(storage.lastReport?.coverage?.outstanding).toEqual([issue]);
  } finally {
    await storage.stop();
  }
});

it('alternates sustained broker continuations with ordinary work above the lap limit', async () => {
  vi.useFakeTimers();
  let time = 0;
  const seen: string[] = [];
  const storage = new RunnerCacheStorage({
    now: () => time,
    listRuntimes: async () =>
      Array.from({ length: 1001 }, (_, i) => ({
        projectId: String(i).padStart(4, '0'),
        sessionIds: [],
      })),
    request: async (id) => {
      seen.push(id);
      time += 60000;
      return { ...response(), maintenancePending: id === '0000' };
    },
  });
  try {
    await storage.runOnce();
    await vi.advanceTimersByTimeAsync(4000);
    expect(seen).toEqual(['0000', '0000', '0001', '0000', '0002']);
  } finally {
    await storage.stop();
    vi.useRealTimers();
  }
});
