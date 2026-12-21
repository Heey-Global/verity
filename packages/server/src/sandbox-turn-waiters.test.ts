import { describe, expect, it } from 'vitest';

import { SandboxTurnWaiters } from './sandbox-turn-waiters.js';

describe('SandboxTurnWaiters', () => {
  it('leaves parked sessions out of the busy check only while they wait', async () => {
    const waiters = new SandboxTurnWaiters();
    expect(waiters.exceptParked('p', undefined)).toBeUndefined();
    let release!: () => void;
    const waiting = waiters.during('p', ['s1'], () => new Promise<void>((r) => (release = r)));
    expect([...(waiters.exceptParked('p', new Set(['s0'])) ?? [])].sort()).toEqual(['s0', 's1']);
    // Another project's turns stay protected.
    expect(waiters.exceptParked('q', undefined)).toBeUndefined();
    release();
    await waiting;
    expect(waiters.exceptParked('p', undefined)).toBeUndefined();
  });

  it('keeps a session parked until its last wait ends, also when a wait fails', async () => {
    const waiters = new SandboxTurnWaiters();
    const unpark = waiters.park('p', ['s1']);
    await expect(
      waiters.during('p', ['s1'], async () => Promise.reject(new Error('repair failed'))),
    ).rejects.toThrow('repair failed');
    expect(waiters.exceptParked('p', undefined)).toEqual(new Set(['s1']));
    unpark();
    unpark();
    expect(waiters.exceptParked('p', undefined)).toBeUndefined();
  });

  it('also leaves out sessions that join while a probe is still waiting', () => {
    const waiters = new SandboxTurnWaiters();
    const requesting = new Set(['s1']);
    waiters.park('p', ['s1']);
    // Nobody else is parked: the caller's own live set is passed through.
    expect(waiters.exceptParked('p', requesting)).toBe(requesting);
    waiters.park('p', ['s2']);
    const except = waiters.exceptParked('p', requesting)!;
    requesting.add('late');
    waiters.park('p', ['later']);
    expect(['s1', 's2', 'late', 'later'].every((id) => except.has(id))).toBe(true);
    expect(except.has('working')).toBe(false);
  });
});
