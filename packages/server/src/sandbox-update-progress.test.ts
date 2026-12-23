import { SandboxAttempts } from './sandbox-attempts.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SandboxUpdateProgressTracker } from './sandbox-update-progress.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('SandboxUpdateProgressTracker', () => {
  it('moves queued builds up as builds ahead of them are admitted', () => {
    let now = 1_000;
    const tracker = new SandboxUpdateProgressTracker(() => now);
    tracker.set('a', 'queued', 1);
    tracker.set('b', 'queued', 2);
    now = 2_000;
    tracker.set('a', 'building');
    expect(tracker.get('b')).toEqual({ phase: 'queued', ahead: 1, since: 1_000 });
    expect(tracker.get('a')).toEqual({ phase: 'building', ahead: null, since: 2_000 });
    tracker.set('a', 'applying');
    tracker.clear('a');
    expect(tracker.snapshot().has('a')).toBe(false);
  });

  it('reports a mutation that does not settle and forgets it once it does', async () => {
    vi.useFakeTimers();
    const warn = vi.fn();
    const tracker = new SandboxUpdateProgressTracker(Date.now, warn);
    let settle!: () => void;
    const operation = tracker.watch('p', 'change', new Promise<void>((r) => (settle = r)), 1_000);
    tracker.set('p', 'queued', 3);
    vi.advanceTimersByTime(1_000);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]![0]).toMatch(/project p .*queued, 3 build\(s\) ahead/);
    settle();
    await operation;
    vi.advanceTimersByTime(5_000);
    expect(warn).toHaveBeenCalledOnce();
    expect(tracker.get('p')).toBeUndefined();
  });
});

it.each(['queued', 'building', 'applying'] as const)(
  'waits for the %s owner and never aborts a switch',
  async (phase) => {
    const attempts = new SandboxAttempts();
    const signal = attempts.begin('p', 'same');
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    expect(await attempts.override('p', 'stale', phase, promise)).toBe(false);
    const stopped = attempts.override('p', 'same', phase, promise);
    expect(signal.aborted).toBe(phase !== 'applying');
    resolve();
    expect(await stopped).toBe(true);
  },
);

it('retains ordinary build progress without inventing an override attempt', () => {
  const tracker = new SandboxUpdateProgressTracker(() => 100);
  tracker.set('ordinary', 'building');
  expect(new SandboxAttempts().snapshot(tracker.snapshot()).get('ordinary')).toEqual({
    phase: 'building',
    since: 100,
    ahead: null,
  });
});
