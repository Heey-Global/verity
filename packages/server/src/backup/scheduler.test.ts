import { IncompleteBackupError } from './capture-errors.js';
import { describe, expect, it, vi } from 'vitest';
import {
  BackupScheduler,
  backupScheduleAlerts,
  nextAttemptAt,
  DEFAULT_BACKUP_INTERVAL_MS,
  type BackupScheduleState,
} from './scheduler.js';
function fixture() {
  let now = 10 * DEFAULT_BACKUP_INTERVAL_MS;
  let state: BackupScheduleState = {
    intervalMs: DEFAULT_BACKUP_INTERVAL_MS,
    paused: false,
    lastSuccess: null,
    lastAttempt: null,
    failures: 0,
  };
  const events: string[] = [];
  let capture: (signal: AbortSignal) => Promise<void> = async () => {
    events.push('capture');
  };
  const dependencies = {
    now: () => now,
    load: async () => ({ ...state }),
    update: async (change: (value: BackupScheduleState) => BackupScheduleState) => {
      state = change({ ...state });
      return { ...state };
    },
    capture: (signal: AbortSignal) => capture(signal),
    maintain: async () => {
      events.push('maintain');
    },
    syncRevocations: async () => {
      events.push('revocations');
    },
  };
  return {
    dependencies,
    events,
    state: () => state,
    change: (value: Partial<BackupScheduleState>) => {
      state = { ...state, ...value };
    },
    advance: (ms: number) => {
      now += ms;
    },
    setCapture: (value: typeof capture) => {
      capture = value;
    },
  };
}
describe('durable backup schedule', () => {
  it('does one catch-up run, reserves before capture and avoids overlap', async () => {
    const f = fixture();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    f.setCapture(async (signal) => {
      expect(signal.aborted).toBe(false);
      expect(f.state().failures).toBe(1);
      expect(scheduler.capturing).toBe(true);
      f.events.push('capture');
      await pending;
    });
    const scheduler = new BackupScheduler(f.dependencies);
    expect(scheduler.capturing).toBe(false);
    const first = scheduler.tick();
    expect(scheduler.tick()).toBe(first);
    finish();
    await first;
    expect(scheduler.capturing).toBe(false);
    expect(f.events).toEqual(['revocations', 'capture', 'maintain']);
    await scheduler.tick();
    expect(f.events).toEqual(['revocations', 'capture', 'maintain', 'revocations']);
    expect(f.state().failures).toBe(0);
  });
  it('backs off after restart, never prunes failed captures and keeps revocations running while paused', async () => {
    const f = fixture();
    f.setCapture(async () => {
      f.events.push('failed');
      throw new Error('disk full');
    });
    await new BackupScheduler(f.dependencies).tick();
    expect(f.state().failures).toBe(1);
    await new BackupScheduler(f.dependencies).tick();
    expect(f.events.filter((event) => event === 'failed')).toHaveLength(1);
    f.advance(15 * 60 * 1000);
    await new BackupScheduler(f.dependencies).tick();
    expect(f.state().failures).toBe(2);
    expect(f.events).not.toContain('maintain');
    expect(backupScheduleAlerts(f.state(), f.dependencies.now(), 0)).toContain(
      'consecutive-failures',
    );
    f.change({ paused: true });
    f.advance(DEFAULT_BACKUP_INTERVAL_MS);
    await new BackupScheduler(f.dependencies).tick();
    expect(f.events.at(-1)).toBe('revocations');
    expect(f.state().failures).toBe(2);
    expect(backupScheduleAlerts(f.state(), f.dependencies.now(), 0)).toEqual([]);
  });
  it('preserves settings selected during a capture and skips maintenance after pause', async () => {
    const f = fixture();
    f.setCapture(async () => {
      f.change({ paused: true, intervalMs: 3600000 });
    });
    await new BackupScheduler(f.dependencies).tick();
    expect(f.state().paused).toBe(true);
    expect(f.state().intervalMs).toBe(3600000);
    expect(f.events).not.toContain('maintain');
  });
  it('honors a pause committed between reading the schedule and reserving the run', async () => {
    const f = fixture();
    const update = f.dependencies.update;
    f.dependencies.update = (change) => {
      f.change({ paused: true });
      return update(change);
    };
    await new BackupScheduler(f.dependencies).tick();
    expect(f.events).toEqual(['revocations']);
    expect(f.state().lastAttempt).toBeNull();
  });
  it('counts staleness before the first success from configuration time', () => {
    const f = fixture();
    const now = f.dependencies.now();
    const threshold = 2 * DEFAULT_BACKUP_INTERVAL_MS;
    expect(backupScheduleAlerts(f.state(), now, now)).toEqual([]);
    expect(backupScheduleAlerts(f.state(), now, now - threshold + 1)).toEqual([]);
    expect(backupScheduleAlerts(f.state(), now, now - threshold)).toEqual(['stale-backup']);
    f.change({ lastSuccess: now - threshold });
    expect(backupScheduleAlerts(f.state(), now, now)).toEqual(['stale-backup']);
  });
  it('caps restart retry backoff at the configured interval', async () => {
    const f = fixture();
    f.change({ intervalMs: 3600000, failures: 12, lastAttempt: f.dependencies.now() });
    f.advance(3600000 - 1);
    await new BackupScheduler(f.dependencies).tick();
    expect(f.events).not.toContain('capture');
    f.advance(1);
    await new BackupScheduler(f.dependencies).tick();
    expect(f.events.filter((event) => event === 'capture')).toHaveLength(1);
  });
  it('never marks an aborted six-hour capture successful or prunes its objects', async () => {
    const f = fixture();
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const abort = new AbortController();
    timeout.mockReturnValue(abort.signal);
    f.setCapture(async (signal) => {
      abort.abort();
      signal.throwIfAborted();
    });
    try {
      await new BackupScheduler(f.dependencies).tick();
      expect(timeout).toHaveBeenCalledWith(6 * 3600000);
      expect(f.state().lastSuccess).toBeNull();
      expect(f.state().failures).toBe(1);
      expect(f.events).not.toContain('maintain');
    } finally {
      timeout.mockRestore();
    }
  });
});
it('reports only a safe failure before saving it and clears it after recovery', async () => {
  const f = fixture();
  const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    const scheduler = new BackupScheduler({
      ...f.dependencies,
      capture: async (_, stage) => {
        stage('database');
        throw Object.assign(new Error('/secret/token'), { code: '25P03' });
      },
    });
    await scheduler.tick();
    const expected = { stage: 'database', reason: 'database-disconnected' };
    expect(f.state().attempt?.failure).toEqual(expected);
    expect(JSON.parse(String(log.mock.calls[0]![0]))).toEqual({
      event: 'backup-capture-failed',
      kind: 'scheduled',
      startedAt: f.dependencies.now(),
      ...expected,
      error: 'Error',
      code: '25P03',
      at: expect.stringMatching(/^scheduler\.test\.ts:\d+$/),
    });
    expect(String(log.mock.calls[0]![0])).not.toContain('secret');
    expect(JSON.stringify(f.state())).not.toContain('secret');
    f.advance(DEFAULT_BACKUP_INTERVAL_MS);
    await new BackupScheduler(f.dependencies).tick();
    expect(f.state().attempt?.failure).toBeNull();
    expect(f.state().failures).toBe(0);
  } finally {
    log.mockRestore();
  }
});
it('keeps the safe log and crash marker if persisting a failure fails', async () => {
  const f = fixture();
  const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  try {
    f.setCapture(async () => {
      f.dependencies.update = async () => {
        throw new Error('write failed');
      };
      throw new Error('private');
    });
    await expect(new BackupScheduler(f.dependencies).tick()).rejects.toThrow('write failed');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('"reason":"unknown"'));
    expect(f.state().attempt?.failure?.reason).toBe('interrupted');
  } finally {
    log.mockRestore();
  }
});

it('reserves a manual retry during backoff, retaining failures until success', async () => {
  const f = fixture();
  const now = f.dependencies.now();
  f.change({ lastAttempt: now - 1, lastSuccess: now - 5000, failures: 2 });
  expect(nextAttemptAt(f.state())).toBe(now - 1 + 30 * 60000);
  const scheduler = new BackupScheduler(f.dependencies);
  await scheduler.tick();
  const reserved = vi.fn();
  f.setCapture(async () => {
    throw new Error('test failure');
  });
  await scheduler.tick(reserved);
  expect(reserved).toHaveBeenCalledWith(now);
  expect(f.state()).toMatchObject({ failures: 3, lastSuccess: now - 5000 });
  expect(nextAttemptAt(f.state())).toBe(now + 60 * 60000);
  f.change({ paused: true });
  f.setCapture(async () => {
    f.events.push('capture');
  });
  await scheduler.tick(reserved);
  expect(f.state()).toMatchObject({ paused: true, lastSuccess: now, failures: 0 });
  expect(nextAttemptAt(f.state())).toBeNull();
  expect(f.events).toEqual(['revocations', 'revocations', 'revocations', 'capture']);
  f.change({ paused: false });
  expect(nextAttemptAt(f.state())).toBe(now + DEFAULT_BACKUP_INTERVAL_MS);
});

it('records manual preparation failure without starting capture or maintenance', async () => {
  const f = fixture();
  const scheduler = new BackupScheduler({
    ...f.dependencies,
    syncRevocations: async () => {
      throw Object.assign(new Error('private'), { code: 'EACCES' });
    },
  });
  const reserved = vi.fn();
  await scheduler.tick(reserved);
  expect(reserved).toHaveBeenCalledOnce();
  expect(f.state().attempt?.failure).toEqual({ stage: 'preparation', reason: 'unreadable' });
  expect(f.events).toEqual([]);
});
it('marks a manual attempt interrupted on shutdown and releases the active slot', async () => {
  const f = fixture();
  const controller = new AbortController();
  const scheduler = new BackupScheduler({ ...f.dependencies, shutdown: controller.signal });
  f.setCapture(async (signal) => {
    controller.abort();
    signal.throwIfAborted();
  });
  await scheduler.tick(vi.fn());
  expect(f.state().attempt?.failure?.reason).toBe('interrupted');
  expect(scheduler.startedAt).toBeNull();
});

it('releases the manual slot on abort even while shared revocations are pending', async () => {
  const f = fixture();
  const controller = new AbortController();
  const syncRevocations = vi.fn(async () => new Promise<void>(() => {}));
  const scheduler = new BackupScheduler({
    ...f.dependencies,
    shutdown: controller.signal,
    syncRevocations,
  });
  const run = scheduler.tick(vi.fn());
  await vi.waitFor(() => expect(syncRevocations).toHaveBeenCalledOnce());
  controller.abort();
  await run;
  expect(f.state().attempt?.failure?.reason).toBe('interrupted');
  expect(scheduler.capturing).toBe(false);
  expect(f.events).toEqual([]);
});

it('records a committed snapshot even when the deadline fires during cleanup', async () => {
  const f = fixture();
  const abort = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(abort.signal);
  try {
    f.setCapture(async () => {
      abort.abort(new DOMException('timeout', 'TimeoutError'));
    });
    await new BackupScheduler(f.dependencies).tick();
    expect(f.state().lastSuccess).toBe(f.dependencies.now());
    expect(f.state().failures).toBe(0);
    expect(f.events).not.toContain('maintain');
  } finally {
    timeout.mockRestore();
  }
});
it('keeps the previous success, alerts immediately and retries incomplete backups', async () => {
  const f = fixture();
  const lastSuccess = f.dependencies.now() - DEFAULT_BACKUP_INTERVAL_MS;
  f.change({ lastSuccess });
  f.setCapture(async () => {
    throw new IncompleteBackupError(9);
  });
  await new BackupScheduler(f.dependencies).tick();
  expect(f.state()).toMatchObject({
    lastSuccess,
    failures: 1,
    attempt: { failure: { reason: 'incomplete' } },
  });
  expect(backupScheduleAlerts(f.state(), f.dependencies.now(), 0)).toContain('incomplete-backup');
  expect(f.events).not.toContain('maintain');
  f.advance(15 * 60 * 1000);
  await new BackupScheduler(f.dependencies).tick();
  expect(f.state()).toMatchObject({ lastSuccess, failures: 2 });
});
it('preserves the incomplete alert during a retry reservation and clears it on success', () => {
  const f = fixture();
  f.change({
    failures: 2,
    attempt: {
      startedAt: f.dependencies.now(),
      failure: { stage: 'preparation', reason: 'interrupted' },
    },
  });
  expect(backupScheduleAlerts(f.state(), f.dependencies.now(), 0, true)).toContain(
    'incomplete-backup',
  );
  f.change({ failures: 0, attempt: undefined, lastSuccess: f.dependencies.now() });
  expect(backupScheduleAlerts(f.state(), f.dependencies.now(), 0, true)).toEqual([]);
});

it('keeps bounded Git failures ahead of output notices and drops untrusted references', async () => {
  const f = fixture();
  const projectRef = '7b208dc8-3b55-4c64-b206-62ea7dacaaae';
  const scheduler = new BackupScheduler({
    ...f.dependencies,
    capture: async (_signal, _stage, _kind, _deadline, observe) => {
      for (let i = 0; i < 10; i++) observe(projectRef.slice(0, -1) + i, 'ok', true);
      observe('/private/path', 'signal', false);
      observe(projectRef, 'missing', false);
      observe(projectRef, 'ok', true);
      observe(projectRef.slice(0, -1) + '9', 'timeout', false);
      observe(projectRef.slice(0, -1) + '9', 'signal', true);
      throw new IncompleteBackupError(3);
    },
  });
  await scheduler.tick();
  const attempt = f.state().attempt;
  expect(attempt?.failure?.reason).toBe('incomplete');
  expect(attempt?.gitChecks).toHaveLength(10);
  expect(attempt?.gitChecks).toContainEqual({
    projectRef,
    reason: 'missing',
    outputTruncated: false,
  });
  expect(attempt?.gitChecks).toContainEqual({
    projectRef: projectRef.slice(0, -1) + '9',
    reason: 'timeout',
    outputTruncated: false,
  });
  expect(JSON.stringify(attempt)).not.toContain('private');
  expect(f.state().lastSuccess).toBeNull();
});
