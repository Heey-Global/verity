import type { EventStore, ProjectRecord } from '@verity/store';
import { describe, expect, it, vi } from 'vitest';
import { ManagedDevServerLiveness } from './managed-dev-server-liveness.js';
import type { ManagedDevServerRuntime } from './managed-dev-server-manager.js';
import { refreshLiveness, verifyRecoveryInstances } from './managed-dev-server-recovery.js';

it('requires a fresh tagged listener on the replacement sandbox and exact port', async () => {
  const project = { id: 'p', containerName: 'old' } as ProjectRecord;
  const listListeningProcesses = vi
    .fn()
    .mockRejectedValueOnce(new Error('discovery failed'))
    .mockResolvedValueOnce([{ instanceId: 'i', port: 41001 }])
    .mockResolvedValueOnce([{ instanceId: 'other', port: 41000 }])
    .mockResolvedValueOnce([{ instanceId: 'i', port: 41000 }]);
  const options = {
    store: {
      getProject: async () => project,
      managedDevServers: {
        getInstance: async () => ({
          id: 'i',
          projectId: 'p',
          desired: 'running',
          state: 'running',
          lastRunUserId: 'u',
          sandboxPort: 41000,
        }),
      },
    } as unknown as EventStore,
    runtime: { listListeningProcesses } as unknown as ManagedDevServerRuntime,
  };
  const inSandbox = vi.fn(async () => ({ ...project, containerName: 'replacement' }));
  const probe = () => verifyRecoveryInstances(options, inSandbox, ['i']);
  await expect(probe()).rejects.toThrow('discovery failed');
  expect(await probe()).toEqual(new Set());
  expect(await probe()).toEqual(new Set());
  expect(await probe()).toEqual(new Set(['i']));
  expect(listListeningProcesses).toHaveBeenCalledWith(
    expect.objectContaining({ containerName: 'replacement' }),
    { fresh: true },
  );
  expect(inSandbox).toHaveBeenCalledWith(project, 'u');
});

describe('refreshing a late liveness check', () => {
  const instances = [
    { id: 'a', projectId: 'p', state: 'running' },
    { id: 'b', projectId: 'p', state: 'running' },
  ];
  const servers = {
    listInstances: async () => instances,
  } as unknown as EventStore['managedDevServers'];
  function late() {
    let now = 0;
    const liveness = new ManagedDevServerLiveness(() => now, 6_000);
    liveness.reconcile(instances);
    for (const { id } of instances) liveness.verify(id);
    // A supervision pass over many projects outlasts the evidence lease.
    now = 10_000;
    expect(liveness.unverified('p')).toBe(true);
    return liveness;
  }

  it('verifies running servers at once, and only what was found', async () => {
    const liveness = late();
    await refreshLiveness(
      liveness,
      servers,
      { verifyRecoveryInstances: async () => new Set(['a', 'b']) },
      'p',
    );
    expect(liveness.unverified('p')).toBe(false);
    const partly = late();
    await refreshLiveness(
      partly,
      servers,
      { verifyRecoveryInstances: async () => new Set(['a']) },
      'p',
    );
    expect(partly.running('p')).toBe(true);
    expect(partly.unverified('p')).toBe(true);
  });

  it('asks once for concurrent callers and leaves a failed check unverified', async () => {
    const liveness = late();
    const verify = vi.fn(async () => Promise.reject(new Error('sandbox did not answer')));
    await Promise.all([
      refreshLiveness(liveness, servers, { verifyRecoveryInstances: verify }, 'p'),
      refreshLiveness(liveness, servers, { verifyRecoveryInstances: verify }, 'p'),
    ]);
    expect(verify).toHaveBeenCalledTimes(1);
    expect(liveness.unverified('p')).toBe(true);
  });
});
