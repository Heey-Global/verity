import type { EventStore } from '@verity/store';
import { expect, it, vi } from 'vitest';
import { createSandboxUpdateRecovery } from './sandbox-update-recovery.js';

function fixture() {
  let time = 0;
  const instance = {
    id: 'i',
    serverId: 'web',
    state: 'running',
    desired: 'running',
    detail: null as string | null,
  };
  let verified = true,
    localLive = true,
    publicLive = true;
  const store = {
    managedDevServers: {
      listInstances: async () => [instance],
      getInstance: async () => instance,
      get: async () => ({ name: 'web' }),
    },
    listPublicPreviewShares: async () => [{ id: 'public' }],
    getPublicPreviewShare: async () => ({ id: 'public' }),
  } as unknown as EventStore;
  const wait = vi.fn(async (ms: number) => {
    time += ms;
  });
  const verifyRecoveryInstances = vi.fn(async () => new Set(verified ? ['i'] : []));
  const capture = createSandboxUpdateRecovery({
    store,
    now: () => time,
    wait,
    timeoutMs: 10,
    pollMs: 5,
    devServers: () =>
      ({
        tick: async () => {},
        hasVerifiedInstance: () => verified,
        verifyRecoveryInstances,
      }) as never,
    local: () =>
      ({
        reconcile: async () => {},
        liveProjectShares: () => (localLive ? [{ id: 'local' }] : []),
      }) as never,
    public: () => ({ reconcile: async () => {}, isOnline: async () => publicLive }) as never,
  }).capture;
  return {
    instance,
    verifyRecoveryInstances,
    capture,
    wait,
    setVerified: (value: boolean) => {
      verified = value;
    },
    setLocal: (value: boolean) => {
      localLive = value;
    },
    setPublic: (value: boolean) => {
      publicLive = value;
    },
  };
}

it('reports success when all captured identities recover', async () => {
  const f = fixture();
  const check = await f.capture('p');
  f.setVerified(false);
  f.setLocal(false);
  f.setPublic(false);
  f.wait.mockImplementationOnce(async () => {
    f.setVerified(true);
    f.setLocal(true);
    f.setPublic(true);
  });
  expect(await check()).toEqual({
    state: 'ready',
    detail: 'Update applied; all services recovered',
  });
});
it('times out with the concrete dev server failure and offline shares', async () => {
  const f = fixture();
  const check = await f.capture('p');
  f.instance.state = 'crashed';
  f.instance.detail = 'Process exited with code 1';
  f.setVerified(false);
  f.setLocal(false);
  f.setPublic(false);
  expect(await check()).toEqual({
    state: 'failed',
    detail: expect.stringContaining('Dev server “web” did not restart: Process exited with code 1'),
  });
  expect(f.wait).toHaveBeenCalledTimes(2);
});
// A late check says nothing about the server. The authorization that follows may
// verify it, so leaving it out would report "all services recovered" without it.
it('demands a server back whose liveness check was late at capture', async () => {
  const f = fixture();
  f.setVerified(false);
  const check = await f.capture('p');
  expect(await check()).toMatchObject({
    state: 'failed',
    detail: expect.stringContaining('Dev server “web” did not restart'),
  });
});
it('does not demand recovery of services that were already offline', async () => {
  const f = fixture();
  f.instance.state = 'crashed';
  f.setVerified(false);
  f.setLocal(false);
  f.setPublic(false);
  expect(await (await f.capture('p'))()).toMatchObject({ state: 'ready' });
  expect(f.wait).not.toHaveBeenCalled();
});

it('bounds a stalled supervisor probe by the overall recovery deadline', async () => {
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const recovery = createSandboxUpdateRecovery({
    store: {
      managedDevServers: { listInstances: async () => [] },
      listPublicPreviewShares: async () => [],
    } as unknown as EventStore,
    devServers: () => ({ tick: () => blocked }) as never,
    local: () => undefined,
    public: () => undefined,
    timeoutMs: 5,
  });
  const check = await recovery.capture('p');
  expect(await check()).toMatchObject({
    state: 'failed',
    detail: expect.stringContaining('deadline exceeded'),
  });
  release();
  await blocked;
});
it('bounds a stalled pre-replacement capture without retiring the sandbox', async () => {
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const recovery = createSandboxUpdateRecovery({
    store: {
      managedDevServers: {
        listInstances: async () => {
          await blocked;
          return [];
        },
      },
      listPublicPreviewShares: async () => [],
    } as unknown as EventStore,
    devServers: () => undefined,
    local: () => undefined,
    public: () => undefined,
    timeoutMs: 5,
  });
  await expect(recovery.capture('p')).rejects.toThrow('capture deadline exceeded');
  release();
  await blocked;
});

it('rejects cached pre-replacement liveness when fresh discovery fails', async () => {
  const f = fixture();
  const check = await f.capture('p');
  f.verifyRecoveryInstances.mockRejectedValue(new Error('replacement discovery failed'));
  expect(await check()).toMatchObject({
    state: 'failed',
    detail: expect.stringContaining('replacement discovery failed'),
  });
});

it('propagates preparation failures before stale local evidence can be captured', async () => {
  const reconcile = vi.fn(async () => {
    throw new Error('preview store unavailable');
  });
  const recovery = createSandboxUpdateRecovery({
    store: {} as EventStore,
    devServers: () => undefined,
    local: () => ({ reconcile }) as never,
    public: () => undefined,
  });
  await expect(recovery.prepare()).rejects.toThrow('preview store unavailable');
});
