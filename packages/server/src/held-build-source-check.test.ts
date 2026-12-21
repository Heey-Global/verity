import { afterEach, describe, expect, it, vi } from 'vitest';

import type { BuildStorageLease } from './build-storage.js';
import type { DevcontainerBuildEvidence } from './devcontainer-build-evidence.js';
import { holdBuildSourceCheck } from './held-build-source-check.js';

afterEach(() => {
  vi.useRealTimers();
});

function setup(options: { limitMs?: number; check?: () => Promise<void> } = {}) {
  const dispose = vi.fn();
  const lease = { directory: '/build/attempt', dispose } as unknown as BuildStorageLease;
  const queuedLease = { directory: '/build/queued', dispose: vi.fn() };
  const admitInTurn = vi.fn(async () => queuedLease as unknown as BuildStorageLease);
  const assertSourceUnchanged = vi.fn(options.check ?? (async () => undefined));
  const evidence: DevcontainerBuildEvidence = { fingerprint: 'f', assertSourceUnchanged };
  const warn = vi.fn();
  const held = holdBuildSourceCheck({
    evidence,
    source: '/clone',
    lease,
    storage: { admitInTurn },
    owner: { label: 'o/r', projectId: 'p' },
    ...(options.limitMs === undefined ? {} : { limitMs: options.limitMs }),
    warn,
  });
  return { held, dispose, admitInTurn, assertSourceUnchanged, queuedLease, warn };
}

describe('holdBuildSourceCheck', () => {
  it('runs every check on the build lease without queuing behind other builds', async () => {
    const t = setup();
    await t.held.assertSourceUnchanged();
    await t.held.assertSourceUnchanged();
    // Re-entering the queue is what kept finished images from being applied.
    expect(t.admitInTurn).not.toHaveBeenCalled();
    expect(t.assertSourceUnchanged).toHaveBeenCalledWith('/clone', '/build/attempt');
    expect(t.dispose).not.toHaveBeenCalled();
    t.held.release();
    t.held.release();
    expect(t.dispose).toHaveBeenCalledOnce();
  });

  it('still compares after the release, through a queued admission', async () => {
    const t = setup();
    t.held.release();
    await t.held.assertSourceUnchanged();
    expect(t.admitInTurn).toHaveBeenCalledOnce();
    expect(t.assertSourceUnchanged).toHaveBeenLastCalledWith('/clone', '/build/queued');
    expect(t.queuedLease.dispose).toHaveBeenCalledOnce();
  });

  it('keeps the directory until a running comparison ends', async () => {
    let finish!: () => void;
    const t = setup({ check: () => new Promise<void>((resolve) => (finish = resolve)) });
    const checking = t.held.assertSourceUnchanged();
    t.held.release();
    expect(t.dispose).not.toHaveBeenCalled();
    finish();
    await checking;
    expect(t.dispose).toHaveBeenCalledOnce();
  });

  it('gives the slot back with a warning when nobody releases it', async () => {
    vi.useFakeTimers();
    const t = setup({ limitMs: 1_000 });
    vi.advanceTimersByTime(999);
    expect(t.dispose).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(t.dispose).toHaveBeenCalledOnce();
    expect(t.warn).toHaveBeenCalledWith(expect.stringContaining('o/r'));
  });

  it('passes a failed comparison through and still releases', async () => {
    const t = setup({ check: async () => Promise.reject(new Error('inputs changed')) });
    await expect(t.held.assertSourceUnchanged()).rejects.toThrow('inputs changed');
    t.held.release();
    expect(t.dispose).toHaveBeenCalledOnce();
  });
});
