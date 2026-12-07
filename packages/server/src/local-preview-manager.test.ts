import { ManagedPreviewAuthorityError } from './managed-dev-server-secrets.js';
import { withPreviewProjectMutation } from './preview-project-mutation.js';
import { DockerError } from './docker.js';
import { observeProjectActivity } from './project-idle-sleep.js';
import { createSandboxUpdateRecovery } from './sandbox-update-recovery.js';
import type { EventStore } from '@verity/store';
import { withPreviewStorageMutation } from './preview-storage-mutation.js';
import { afterEach, expect, it, vi } from 'vitest';
import { PreviewEdge } from '@verity/preview-tunnel';
import { LocalPreviewManager, type LocalPreviewManagerOptions } from './local-preview-manager.js';
import { containerGenerationOf } from './project-relay-migration.js';
import {
  PreviewShareManager,
  PreviewNetworkProtectionError,
  PreviewShareConflictError,
} from './preview-share-manager.js';

const managers: LocalPreviewManager[] = [];
afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.close()));
  vi.restoreAllMocks();
});
function fixture() {
  const sandbox = {
    id: 'sandbox-id',
    running: true,
    startedAt: '2026-10-04T00:00:00Z',
    labels: { 'verity.container-generation': 'generation-1' },
  };
  const project = { id: 'p1', containerName: 'sandbox', state: 'active' };
  const prepared: Awaited<ReturnType<PreviewShareManager['prepareLocalTarget']>> = {
    project: project as never,
    session: {} as never,
    generation: containerGenerationOf(sandbox)!,
    staticMount: undefined,
  };
  const prepareTarget = vi
    .spyOn(PreviewShareManager.prototype, 'prepareLocalTarget')
    .mockResolvedValue(prepared);
  const docker = {
    createContainer: vi.fn(async () => ({ id: 'c1' })),
    startContainer: vi.fn(async () => {}),
    inspectContainer: vi.fn(async () => sandbox),
    containerLogs: vi.fn(async () => 'preview connector established'),
    removeContainer: vi.fn(async () => {}),
  };
  const records = new Map<string, import('@verity/store').LocalPreviewShareRecord>();
  const options = {
    store: {
      isSessionDeleting: async () => false,
      getProject: async () => project,
      getSession: async () => ({ projectId: 'p1' }),
      createLocalPreviewShare: async (input: import('@verity/store').LocalPreviewShareRecord) => {
        records.set(input.id, { ...input, state: 'active' });
      },
      listLocalPreviewShares: async () => [...records.values()],
      updateLocalPreviewShareTarget: async (id: string, targetPort: number) => {
        records.get(id)!.targetPort = targetPort;
      },
      revokeLocalPreviewShare: async (id: string) => {
        const record = records.get(id);
        if (record) record.state = 'revoking';
      },
      deleteLocalPreviewShare: async (id: string) => {
        records.delete(id);
      },
    },
    docker,
    resolveConnectorImage: async () => `example@sha256:${'a'.repeat(64)}`,
    publicHost: 'localhost',
    connectorHost: 'server',
    connectorNetwork: 'net',
    portRange: '18100-18101',
    isDevServerRunning: async () => false,
  } as unknown as LocalPreviewManagerOptions;
  const manager = new LocalPreviewManager(options);
  managers.push(manager);
  return { manager, docker, options, prepared, prepareTarget };
}
it('deduplicates simultaneous creation and waits for connector readiness', async () => {
  const { manager, docker } = fixture();
  const [first, second] = await Promise.all([
    manager.create('s1', { targetPort: 3000 }),
    manager.create('s1', { targetPort: 3000 }),
  ]);
  expect(first.id).toBe(second.id);
  expect(docker.createContainer).toHaveBeenCalledTimes(1);
  expect(docker.containerLogs).toHaveBeenCalled();
});
it('blocks connector creation on signature failure and retries the next request', async () => {
  const { manager, docker, options } = fixture();
  vi.spyOn(options, 'resolveConnectorImage').mockRejectedValueOnce(
    new PreviewShareConflictError('Preview connector image signature verification failed'),
  );
  await expect(manager.create('s1', { targetPort: 3000 })).rejects.toThrow(
    'signature verification failed',
  );
  expect(docker.createContainer).not.toHaveBeenCalled();
  await manager.create('s1', { targetPort: 3000 });
  expect(docker.createContainer).toHaveBeenCalledOnce();
});
it('releases the local port after connector creation fails', async () => {
  const { manager, docker } = fixture();
  docker.createContainer.mockRejectedValueOnce(new Error('failed'));
  await expect(manager.create('s1', { targetPort: 3000 })).rejects.toThrow('failed');
  const share = await manager.create('s1', { targetPort: 3000 });
  expect(new URL(share.url).port).toBe('18100');
});
it('fences mutation while preserving shares when a move is refused', async () => {
  const { manager } = fixture();
  const share = await manager.create('s1', { targetPort: 3000 });
  const release = await manager.beginSessionMove('p1');
  await expect(manager.create('s2', { targetPort: 4000 })).rejects.toThrow('project is changing');
  expect(manager.list('s1').map((value) => value.id)).toEqual([share.id]);
  release();
  await manager.withProjectMutation('p1', async () => {});
  expect(manager.list('s1')).toEqual([share]);
  await manager.reconcile();
  expect(manager.list('s1')).toEqual([share]);
});

it('lists ready shares by project, not only by session', async () => {
  const { manager } = fixture();
  const share = await manager.create('s1', { targetPort: 3000 });
  expect(manager.listProject('p1').map((value) => value.id)).toEqual([share.id]);
  expect(manager.listProject('p2')).toEqual([]);
});

it('reclaims expired local shares and their connector', async () => {
  const { manager, docker } = fixture();
  const share = await manager.create('s1', { targetPort: 3000 });
  share.expiresAt = new Date(Date.now() - 1);
  await manager.reconcile();
  expect(manager.list('s1')).toEqual([]);
  expect(docker.removeContainer).toHaveBeenCalledWith('c1');
});

it('dials the Server network address without assuming its hostname is a Docker DNS alias', async () => {
  const { manager, docker, options } = fixture();
  options.resolveConnectorHost = async () => '172.20.0.2';
  const share = await manager.create('s1', { targetPort: 3000 });
  expect(docker.createContainer).toHaveBeenCalledWith(
    expect.objectContaining({
      env: expect.arrayContaining([
        `VERITY_PREVIEW_EDGE_URL=ws://172.20.0.2:${new URL(share.url).port}/__verity/connector`,
      ]),
      labels: expect.objectContaining({ 'verity.local-preview-server': options.connectorHost }),
    }),
  );
});

it('replaces an expired share immediately without waiting for reconciliation', async () => {
  const { manager, docker } = fixture();
  const old = await manager.create('s1', { targetPort: 3000 });
  old.expiresAt = new Date(Date.now() - 1);
  const fresh = await manager.create('s1', { targetPort: 3000 });
  expect(fresh.id).not.toBe(old.id);
  expect(new URL(fresh.url).port).toBe(new URL(old.url).port);
  expect(docker.removeContainer).toHaveBeenCalledTimes(1);
});

it('repairs the loopback target while an active local share is reconciled', async () => {
  const { manager, options } = fixture();
  const prepareTargetPort = vi.fn(async () => 25173);
  options.prepareTargetPort = prepareTargetPort;
  const share = await manager.create('s1', { targetPort: 5173 });
  prepareTargetPort.mockClear();
  await manager.reconcile();
  expect(prepareTargetPort).toHaveBeenCalledWith(expect.objectContaining({ id: 'p1' }), 5173);
  expect(manager.list('s1').map((value) => value.id)).toContain(share.id);
});

it('retries Docker cleanup after the edge has already closed', async () => {
  const { manager, docker } = fixture();
  const share = await manager.create('s1', { targetPort: 3000 });
  docker.removeContainer.mockRejectedValueOnce(new Error('Docker offline'));
  await expect(manager.stop(share.id)).rejects.toThrow('Docker offline');
  await expect(manager.stop(share.id)).resolves.toBe(true);
  expect(manager.list('s1')).toEqual([]);
  expect(new URL((await manager.create('s1', { targetPort: 3000 })).url).port).toBe('18100');
});

it('suspends an ad hoc local share when the managed listener cannot be authorized', async () => {
  const { manager, options, docker } = fixture();
  const share = await manager.create('s1', { targetPort: 3000 });
  vi.spyOn(PreviewShareManager.prototype, 'prepareLocalTarget').mockRejectedValue(
    new ManagedPreviewAuthorityError('Doppler access changed'),
  );
  await manager.reconcile();
  expect(docker.removeContainer).toHaveBeenCalledWith('c1');
  expect(await options.store.listLocalPreviewShares()).toEqual([
    expect.objectContaining({ id: share.id, state: 'active' }),
  ]);
});

it('revokes immediately when another process takes over the target', async () => {
  const { manager, options } = fixture();
  const share = await manager.create('s1', { targetPort: 3000 });
  vi.spyOn(PreviewShareManager.prototype, 'prepareLocalTarget').mockRejectedValueOnce(
    new PreviewShareConflictError('nothing in this session listens on that port'),
  );
  options.listListeningProcesses = async () => [
    { port: 3000, pid: 42, cwd: '/other-session', command: 'node', bind: 'any' },
  ];
  await manager.reconcile();
  expect(manager.list('s1')).not.toContainEqual(share);
});

it('preserves a link when the prepared connector port changes', async () => {
  const { manager, options } = fixture();
  const prepare = vi.fn(async () => 3000);
  options.prepareTargetPort = prepare;
  const share = await manager.create('s1', { targetPort: 3000 });
  prepare.mockResolvedValueOnce(43000);
  await manager.reconcile();
  expect(manager.list('s1')).toEqual([share]);
  await manager.reconcile();
  expect(manager.list('s1')).toHaveLength(1);
});

it('does not reconcile or collect a connector that is still being provisioned', async () => {
  const { manager, docker } = fixture();
  let finish!: (value: { id: string }) => void;
  let entered!: () => void;
  let shareId = '';
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  docker.createContainer.mockImplementationOnce((...args: unknown[]) => {
    shareId = (args[0] as { labels: Record<string, string> }).labels[
      'verity.local-preview-share-id'
    ]!;
    entered();
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const pending = manager.create('s1', { targetPort: 3000 });
  await started;
  try {
    expect(manager.ownsConnector('not-yet-returned', shareId)).toBe(true);
    await manager.reconcile();
    expect(docker.removeContainer).not.toHaveBeenCalled();
  } finally {
    finish({ id: 'c1' });
  }
  const share = await pending;
  expect(manager.list('s1')).toContainEqual(share);
});

it('releases a slot when its HTTP edge cannot bind', async () => {
  const { manager } = fixture();
  vi.spyOn(PreviewEdge.prototype, 'listen').mockRejectedValueOnce(new Error('port occupied'));
  await expect(manager.create('s1', { targetPort: 3000 })).rejects.toThrow('port occupied');
  expect(new URL((await manager.create('s1', { targetPort: 3000 })).url).port).toBe('18100');
});

it('retries cleanup after both provisioning and Docker removal fail', async () => {
  const { manager, docker } = fixture();
  docker.startContainer.mockRejectedValueOnce(new Error('startup failed'));
  docker.removeContainer.mockRejectedValueOnce(new Error('Docker offline'));
  await expect(manager.create('s1', { targetPort: 3000 })).rejects.toThrow('Docker offline');
  expect(manager.list('s1')).toEqual([]);
  await manager.reconcile();
  expect(docker.removeContainer).toHaveBeenCalledTimes(2);
  expect(new URL((await manager.create('s1', { targetPort: 3000 })).url).port).toBe('18100');
});

it.each([{ targetPort: 3000 }, { staticPath: 'public' }])(
  'restores durable identity and credentials after shutdown: %o',
  async (target) => {
    const { manager, docker, options } = fixture();
    const share = await manager.create('s1', target);
    const original = docker.createContainer.mock.calls[0];
    await manager.close();
    const restored = new LocalPreviewManager(options);
    managers.push(restored);
    await restored.reconcile();
    expect(restored.list('s1')).toEqual([share]);
    expect(docker.createContainer.mock.calls.at(-1)).toEqual(original);
    await restored.stop(share.id);
    await restored.close();
    const stopped = new LocalPreviewManager(options);
    managers.push(stopped);
    await stopped.reconcile();
    expect(stopped.list('s1')).toEqual([]);
  },
);

it('keeps a failed recovery reserved and retries without rotating credentials', async () => {
  const { manager, docker, options } = fixture();
  const share = await manager.create('s1', { targetPort: 3000 });
  await manager.close();
  const restored = new LocalPreviewManager(options);
  managers.push(restored);
  docker.createContainer.mockRejectedValueOnce(new Error('Docker unavailable'));
  await restored.reconcile();
  expect(restored.ownsConnector('orphan', share.id)).toBe(true);
  const other = await restored.create('s2', { targetPort: 4000 });
  expect(new URL(other.url).port).toBe('18101');
  await restored.reconcile();
  expect(restored.list('s1')).toEqual([share]);
});
it('does not revive an expired durable share after shutdown', async () => {
  const { manager, options } = fixture();
  const share = await manager.create('s1', { targetPort: 3000 });
  await manager.close();
  const records = await options.store.listLocalPreviewShares();
  records[0]!.expiresAt = new Date(Date.now() - 1);
  const restored = new LocalPreviewManager(options);
  managers.push(restored);
  await restored.reconcile();
  expect(restored.list('s1')).toEqual([]);
  expect(restored.ownsConnector('old', share.id)).toBe(false);
});

it('keeps identical targets isolated by session', async () => {
  const { manager } = fixture();
  const first = await manager.create('s1', { targetPort: 3000 });
  const second = await manager.create('s2', { targetPort: 3000 });
  expect(first.id).not.toBe(second.id);
  expect(manager.list('s1')).toEqual([first]);
  expect(manager.list('s2')).toEqual([second]);
});

it('shows durable shares and holds their port while restoration is unavailable', async () => {
  const { manager, options, docker } = fixture();
  const share = await manager.create('s1', { targetPort: 3000 });
  const port = manager.portOf(share.id)!;
  await manager.close();
  const restored = new LocalPreviewManager(options);
  managers.push(restored);
  docker.createContainer.mockRejectedValueOnce(new Error('unavailable'));
  await restored.reconcile();
  expect(restored.list('s1')).toEqual([share]);
  expect(restored.portOf(share.id)).toBe(port);
  expect(restored.heldPorts().get(port)).toEqual(share);
  await expect(restored.create('s2', { targetPort: 4000, networkPort: port })).rejects.toThrow(
    'in use',
  );
});

it('waits for restoration before removing an explicitly stopped connector', async () => {
  const { manager, options, docker } = fixture();
  const share = await manager.create('s1', { targetPort: 3000 });
  await manager.close();
  const restored = new LocalPreviewManager(options);
  managers.push(restored);
  let finish!: (value: { id: string }) => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  docker.createContainer.mockImplementationOnce(() => {
    entered();
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const recovery = restored.restore();
  await started;
  const stop = restored.stop(share.id);
  finish({ id: 'restored-connector' });
  await Promise.all([recovery, stop]);
  expect(docker.removeContainer).toHaveBeenCalledWith('restored-connector');
  expect(restored.list('s1')).toEqual([]);
  expect(await options.store.listLocalPreviewShares()).toEqual([]);
  await restored.reconcile();
  expect(restored.heldPorts().size).toBe(0);
});

it('follows a managed instance new target port while keeping local URL and credentials', async () => {
  const { manager, options, docker, prepared, prepareTarget } = fixture();
  const preparePort = vi.fn(async (_project: { containerName: string }, port: number) => port);
  options.prepareTargetPort = preparePort;
  prepareTarget.mockResolvedValue({
    ...prepared,
    project: {
      ...prepared.project,
      containerName: 'personal-sandbox',
      previewNetwork: 'personal-network',
    },
  });
  const instance = {
    id: 'managed',
    serverId: 'definition',
    localAccess: true,
    lastRunCommand: 'npm start',
    lastRunWorkdir: '.',
    lastRunSecretBindings: [],
    sessionId: 's1',
    projectId: 'p1',
    sandboxPort: 3000,
    networkPort: 18100,
    desired: 'running',
    state: 'running' as 'running' | 'starting',
  };
  Object.assign(options.store, {
    managedDevServers: {
      getInstance: async () => instance,
      isApproved: async () => true,
      listInstances: async () => [instance],
    },
  });
  const share = await manager.create('s1', {
    targetPort: 3000,
    networkPort: 18100,
    managedInstanceId: instance.id,
  });
  const credentials = (
    docker.createContainer.mock.calls[0] as unknown as [{ env: string[] }]
  )[0].env.find((entry) => entry.startsWith('VERITY_PREVIEW_CONNECTOR_TOKEN='));
  await manager.close();
  instance.sandboxPort = 4000;
  const restored = new LocalPreviewManager(options);
  managers.push(restored);
  instance.state = 'starting';
  await restored.reconcile();
  expect(restored.list('s1')).toEqual([share]);
  instance.state = 'running';
  await restored.reconcile();
  expect(restored.list('s1')).toEqual([{ ...share, targetPort: 4000 }]);
  await restored.reconcile();
  expect(preparePort).toHaveBeenLastCalledWith(
    expect.objectContaining({ containerName: 'personal-sandbox' }),
    4000,
  );
  expect(docker.createContainer).toHaveBeenLastCalledWith(
    expect.objectContaining({
      env: expect.arrayContaining([
        credentials,
        'VERITY_PREVIEW_TARGET_ORIGIN=http://personal-sandbox:4000',
      ]),
    }),
  );
});

it.each(['access', 'approval', 'legacy provider'] as const)(
  'does not restore managed sharing when %s is revoked',
  async (reason) => {
    const { manager, options, docker } = fixture();
    const instance = {
      id: 'managed',
      serverId: 'definition',
      sessionId: 's1',
      projectId: 'p1',
      sandboxPort: 3000,
      networkPort: 18100,
      desired: 'running',
      state: 'running',
      localAccess: true,
      lastRunCommand: 'npm start',
      lastRunWorkdir: '.',
      lastRunSecretBindings:
        reason === 'legacy provider' ? [{ secretAlias: 'KEY', env: 'KEY' }] : [],
    };
    let approved = true;
    Object.assign(options.store, {
      managedDevServers: {
        getInstance: async () => instance,
        listInstances: async () => [instance],
        isApproved: async () => approved,
      },
    });
    const share = await manager.create('s1', {
      targetPort: 3000,
      networkPort: 18100,
      managedInstanceId: instance.id,
    });
    await manager.close();
    if (reason === 'access') instance.localAccess = false;
    else if (reason === 'approval') approved = false;
    docker.createContainer.mockClear();
    const restored = new LocalPreviewManager(options);
    managers.push(restored);
    await restored.reconcile();
    expect(docker.createContainer).not.toHaveBeenCalled();
    expect(await options.store.listLocalPreviewShares()).toHaveLength(reason === 'access' ? 0 : 1);
    if (reason === 'approval') {
      approved = true;
      await restored.reconcile();
      expect(docker.createContainer).toHaveBeenCalledOnce();
      expect(restored.list('s1')).toEqual([share]);
    }
  },
);

it('releases an active managed connector when command approval is removed', async () => {
  const { manager, options, docker } = fixture();
  const instance = {
    id: 'managed',
    serverId: 'definition',
    sessionId: 's1',
    projectId: 'p1',
    sandboxPort: 3000,
    networkPort: 18100,
    desired: 'running',
    localAccess: true,
    lastRunCommand: 'npm start',
    lastRunWorkdir: '.',
    lastRunSecretBindings: [],
  };
  let approved = true;
  Object.assign(options.store, {
    managedDevServers: {
      getInstance: async () => instance,
      listInstances: async () => [instance],
      isApproved: async () => approved,
    },
  });
  const share = await manager.create('s1', {
    targetPort: 3000,
    networkPort: 18100,
    managedInstanceId: instance.id,
  });
  approved = false;
  await manager.reconcile();
  expect(docker.removeContainer).toHaveBeenCalledWith('c1');
  expect(await options.store.listLocalPreviewShares()).toHaveLength(1);
  expect(manager.portOf(share.id)).toBe(18100);
});

it('does not resurrect a stopped durable snapshot while ownership lookup is pending', async () => {
  const { manager, options, docker } = fixture();
  const share = await manager.create('s1', { targetPort: 3000 });
  await manager.close();
  const restored = new LocalPreviewManager(options);
  managers.push(restored);
  let resume!: (value: Awaited<ReturnType<typeof options.store.getSession>>) => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const original = options.store.getSession.bind(options.store);
  options.store.getSession = () => {
    entered();
    return new Promise((resolve) => {
      resume = resolve;
    });
  };
  docker.createContainer.mockClear();
  const recovery = restored.restore();
  await started;
  await restored.stop(share.id);
  options.store.getSession = original;
  resume(await original('s1'));
  await recovery;
  expect(docker.createContainer).not.toHaveBeenCalled();
  expect(restored.list('s1')).toEqual([]);
  expect(restored.heldPorts().size).toBe(0);
  expect(await options.store.listLocalPreviewShares()).toEqual([]);
});

it('does not recover a stale snapshot of a failed creation', async () => {
  const { manager, options, docker } = fixture();
  let rejectCreation!: (reason: Error) => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  docker.createContainer.mockImplementationOnce(() => {
    entered();
    return new Promise((_resolve, reject) => {
      rejectCreation = reject;
    });
  });
  const creation = manager.create('s1', { targetPort: 3000 });
  const failed = expect(creation).rejects.toThrow('failed creation');
  await started;
  const read = options.store.listLocalPreviewShares.bind(options.store);
  const snapshot = (await read()).map((record) => ({ ...record }));
  let resume!: () => void;
  vi.spyOn(options.store, 'listLocalPreviewShares').mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resume = () => resolve(snapshot);
      }),
  );
  const recovery = manager.restore();
  rejectCreation(new Error('failed creation'));
  await failed;
  resume();
  await recovery;
  expect(docker.createContainer).toHaveBeenCalledTimes(1);
  expect(manager.list('s1')).toEqual([]);
  expect(manager.heldPorts().size).toBe(0);
});

it('storage maintenance preserves active previews and does not remove their connectors', async () => {
  const { manager, docker } = fixture();
  const share = await manager.create('s1', { targetPort: 3000 });
  const mutation = vi.fn(async () => {});
  await expect(manager.withProjectStorageMutation('p1', mutation)).rejects.toThrow(
    'active preview',
  );
  expect(mutation).not.toHaveBeenCalled();
  expect(manager.listProject('p1').map((item) => item.id)).toContain(share.id);
  expect(docker.removeContainer).not.toHaveBeenCalled();
  // A mutation scoped to another session's worktree is not that preview's business.
  await expect(
    manager.withProjectStorageMutation('p1', mutation, { sessionId: 's2' }),
  ).resolves.toBeUndefined();
  await expect(
    manager.withProjectStorageMutation('p1', mutation, { sessionId: 's1' }),
  ).rejects.toThrow('active preview');
  expect(mutation).toHaveBeenCalledOnce();
});

// Storage collection of one session used the project-wide fence, which refuses
// while any session of the project has a preview: one previewing session kept
// every idle sibling's worktree in place.
it('fences storage work per session, leaving sibling previews alone', async () => {
  const { manager } = fixture();
  await manager.create('s1', { targetPort: 3000 });
  const sibling = vi.fn(async () => {
    // While the fence holds, no preview of this session may start.
    await expect(manager.create('s2', { targetPort: 4000 })).rejects.toThrow();
    return 'collected';
  });
  await expect(manager.withSessionStorageMutation('s2', sibling)).resolves.toBe('collected');
  const own = vi.fn(async () => {});
  await expect(manager.withSessionStorageMutation('s1', own)).rejects.toThrow('active preview');
  expect(own).not.toHaveBeenCalled();
  // The fence is lifted afterwards.
  await expect(manager.create('s2', { targetPort: 4000 })).resolves.toBeDefined();
});

it('rejects protected local preview creation before opening an edge or connector', async () => {
  const f = fixture();
  const listen = vi.spyOn(PreviewEdge.prototype, 'listen').mockResolvedValue(18100);
  vi.spyOn(PreviewShareManager.prototype, 'prepareLocalTarget').mockRejectedValue(
    new PreviewNetworkProtectionError(),
  );
  await expect(f.manager.create('s1', { targetPort: 3000 })).rejects.toThrow('network-protected');
  expect(listen).not.toHaveBeenCalled();
  expect(f.docker.createContainer).not.toHaveBeenCalled();
});

it('closes the edge and connector on protected generation detection without restoring the stale link', async () => {
  const f = fixture();
  vi.spyOn(PreviewEdge.prototype, 'listen').mockResolvedValue(18100);
  const close = vi.spyOn(PreviewEdge.prototype, 'close').mockResolvedValue();
  const share = await f.manager.create('s1', { targetPort: 3000 });
  const sandbox = await f.docker.inspectContainer();
  f.docker.inspectContainer.mockImplementation(async () => ({
    ...sandbox,
    labels: { 'verity.container-generation': 'generation-2' },
    networks: { [`verity-egress-${'a'.repeat(32)}`]: {} },
  }));
  await f.manager.reconcile();
  expect(close).toHaveBeenCalledOnce();
  expect(f.docker.removeContainer).toHaveBeenCalledWith('c1');
  expect(f.manager.list('s1')).toEqual([]);
  await f.manager.reconcile();
  expect(f.docker.createContainer).toHaveBeenCalledOnce();
  expect(f.manager.portOf(share.id)).toBeUndefined();
});

it('revokes a dormant durable link when restoration discovers a protected target', async () => {
  const f = fixture();
  vi.spyOn(PreviewEdge.prototype, 'listen').mockResolvedValue(18100);
  vi.spyOn(PreviewEdge.prototype, 'close').mockResolvedValue();
  const share = await f.manager.create('s1', { targetPort: 3000 });
  const sandbox = await f.docker.inspectContainer();
  f.docker.inspectContainer.mockImplementation(async () => ({
    ...sandbox,
    labels: { 'verity.container-generation': 'generation-2' },
  }));
  await f.manager.reconcile();
  vi.spyOn(PreviewShareManager.prototype, 'prepareLocalTarget').mockRejectedValue(
    new PreviewNetworkProtectionError(),
  );
  await f.manager.reconcile();
  expect(f.manager.portOf(share.id)).toBeUndefined();
  expect(f.manager.list('s1')).toEqual([]);
  expect(f.docker.createContainer).toHaveBeenCalledOnce();
});

it.each([
  ['create', 'stop-session'],
  ['create', 'move-project'],
  ['restore', 'stop-session'],
  ['restore', 'move-project'],
] as const)('does not wait for unrelated %s while %s', async (source, action) => {
  const { manager, options, docker } = fixture();
  const project = { id: 'p2', containerName: 'sandbox', state: 'active' };
  options.store.getProject = async () => project as never;
  options.store.getSession = async () => ({ projectId: project.id }) as never;
  vi.spyOn(PreviewShareManager.prototype, 'prepareLocalTarget').mockResolvedValue({
    project: project as never,
    session: {} as never,
    generation: 'generation-1',
    staticMount: undefined,
  });
  let current = manager;
  if (source === 'restore') {
    await manager.create('s2', { targetPort: 3000 });
    await manager.close();
    current = new LocalPreviewManager(options);
    managers.push(current);
  }
  let finish!: (value: { id: string }) => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  docker.createContainer.mockImplementationOnce(() => {
    entered();
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const creation =
    source === 'restore' ? current.restore() : current.create('s2', { targetPort: 3000 });
  await started;
  let release: (() => void) | undefined;
  let completed = false;
  const operation = (
    action === 'stop-session'
      ? current.stopSession('s1')
      : current.beginSessionMove('p1').then((value) => {
          release = value;
        })
  ).then(() => {
    completed = true;
  });
  try {
    // An unrelated connector can remain hung indefinitely without holding deletion open.
    await vi.waitFor(() => expect(completed).toBe(true), { timeout: 200, interval: 5 });
  } finally {
    finish({ id: 'pending-connector' });
    await creation;
    await operation;
    release?.();
  }
  expect(current.list('s2')).toHaveLength(1);
});

it.each(['stop-session', 'move-project'] as const)(
  'waits for a matching creation during %s and rejects it before exposure',
  async (action) => {
    const { manager, docker } = fixture();
    let finish!: (value: { id: string }) => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    docker.createContainer.mockImplementationOnce(() => {
      entered();
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const creation = manager.create('s1', { targetPort: 3000 });
    const rejected = expect(creation).rejects.toThrow('project changed during preview creation');
    await started;
    let completed = false;
    let release: (() => void) | undefined;
    const operation = (
      action === 'stop-session'
        ? manager.stopSession('s1')
        : manager.beginSessionMove('p1').then((value) => {
            release = value;
          })
    ).then(() => {
      completed = true;
    });
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(completed).toBe(false);
    } finally {
      finish({ id: 'pending-connector' });
      await rejected;
      await operation;
      release?.();
    }
    expect(manager.list('s1')).toEqual([]);
    expect(docker.removeContainer).toHaveBeenCalledWith('pending-connector');
  },
);

it.each(['stop-session', 'move-project'] as const)(
  'waits for a matching restoration during %s and never exposes its connector',
  async (action) => {
    const { manager, options, docker } = fixture();
    await manager.create('s1', { targetPort: 3000 });
    await manager.close();
    const restored = new LocalPreviewManager(options);
    managers.push(restored);
    let finish!: (value: { id: string }) => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    docker.createContainer.mockImplementationOnce(() => {
      entered();
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const recovery = restored.restore();
    await started;
    let completed = false;
    let release: (() => void) | undefined;
    const operation = (
      action === 'stop-session'
        ? restored.stopSession('s1')
        : restored.beginSessionMove('p1').then((value) => {
            release = value;
          })
    ).then(() => {
      completed = true;
    });
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(completed).toBe(false);
    } finally {
      finish({ id: 'pending-restored-connector' });
      await recovery;
      await operation;
      release?.();
    }
    expect(docker.removeContainer).toHaveBeenCalledWith('pending-restored-connector');
    expect(restored.ownsConnector('pending-restored-connector')).toBe(false);
    expect(restored.list('s1')).toHaveLength(action === 'stop-session' ? 0 : 1);
  },
);

it('rejects local creation once deletion intent is durable', async () => {
  const { manager, options, docker } = fixture();
  vi.spyOn(options.store, 'isSessionDeleting').mockResolvedValue(true);
  await expect(manager.create('s1', { targetPort: 3000 })).rejects.toThrow(
    'local previews are stopping',
  );
  expect(docker.createContainer).not.toHaveBeenCalled();
});

it('revokes a local connector that finishes after deletion intent becomes durable', async () => {
  const { manager, options, docker } = fixture();
  let resume!: (value: { id: string }) => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  docker.createContainer.mockImplementationOnce(() => {
    entered();
    return new Promise((resolve) => {
      resume = resolve;
    });
  });
  const creation = manager.create('s1', { targetPort: 3000 });
  const rejected = expect(creation).rejects.toThrow('project changed during preview creation');
  await started;
  vi.spyOn(options.store, 'isSessionDeleting').mockResolvedValue(true);
  resume({ id: 'late-connector' });
  await rejected;
  expect(manager.list('s1')).toEqual([]);
  expect(docker.removeContainer).toHaveBeenCalledWith('late-connector');
});

it('stops retained local connectors after session deletion removes their durable rows', async () => {
  const { manager, options, docker } = fixture();
  await manager.create('s1', { targetPort: 3000 });
  vi.spyOn(options.store, 'listLocalPreviewShares').mockResolvedValue([]);
  await manager.stopSession('s1');
  expect(docker.removeContainer).toHaveBeenCalledWith('c1');
  expect(manager.list('s1')).toEqual([]);
  expect(manager.heldPorts().size).toBe(0);
});

it('releases a dormant share port after its database row has cascaded away', async () => {
  const { manager, docker, options } = fixture();
  const share = await manager.create('s1', { targetPort: 3000 });
  await manager.close();
  const restored = new LocalPreviewManager(options);
  managers.push(restored);
  docker.createContainer.mockRejectedValueOnce(new Error('Docker unavailable'));
  await restored.reconcile();
  await options.store.deleteLocalPreviewShare(share.id);
  await restored.stopSession('s1');
  const successor = await restored.create('s2', { targetPort: 4000 });
  expect(new URL(successor.url).port).toBe(new URL(share.url).port);
});

it.each(['local creation', 'public lifecycle'] as const)(
  'capacity storage fences skip occupied %s without waiting or leaking a fence',
  async (occupied) => {
    const { manager, options } = fixture();
    Object.assign(options.store, { listPublicPreviewShares: async () => [] });
    const publicManager = new PreviewShareManager({
      ...options,
      edge: {
        create: async () => {
          throw new Error('no edge needed');
        },
        remove: async () => {},
      },
    });
    let release!: () => void;
    let creationDone: Promise<unknown> = Promise.resolve();
    if (occupied === 'local creation') {
      let entered!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      vi.spyOn(PreviewShareManager.prototype, 'prepareLocalTarget').mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            release = () => reject(new Error('fixture creation ended'));
            entered();
          }),
      );
      creationDone = manager.create('s1', { targetPort: 3000 }).catch(() => undefined);
      await started;
    } else release = await publicManager.beginSessionMove('p1');
    const mutation = vi.fn(async () => {});
    let outcome: 'ran' | 'skipped' | undefined;
    const attempt = withPreviewStorageMutation('p1', mutation, {
      local: manager,
      public: publicManager,
      waitForIdle: false,
    }).then(
      () => {
        outcome = 'ran';
      },
      () => {
        outcome = 'skipped';
      },
    );
    try {
      // Waiting until the fixture releases its gate would stall image GC and
      // every caller sharing the capacity flight, despite no visible share.
      await vi.waitFor(() => expect(outcome).toBe('skipped'), { timeout: 1000 });
      expect(mutation).not.toHaveBeenCalled();
    } finally {
      release();
      await creationDone;
      await attempt;
    }
    await withPreviewStorageMutation('p1', mutation, {
      local: manager,
      public: publicManager,
      waitForIdle: false,
    });
    expect(mutation).toHaveBeenCalledOnce();
  },
);

it('counts only live local targets while keeping offline URLs available for recovery', async () => {
  const { manager } = fixture();
  const share = await manager.create('s1', { targetPort: 3000 });
  expect(manager.hasProjectShares('p1')).toBe(true);
  vi.spyOn(PreviewShareManager.prototype, 'prepareLocalTarget').mockRejectedValueOnce(
    new PreviewShareConflictError('nothing in this session listens on that port'),
  );
  await manager.reconcile();
  expect(manager.hasProjectShares('p1')).toBe(false);
  expect(manager.list('s1')).toEqual([share]);
  await manager.reconcile();
  await manager.reconcile();
  expect(manager.hasProjectShares('p1')).toBe(true);
  expect(manager.list('s1')).toEqual([share]);
});

it('does not count a durable link while its project resources are released', async () => {
  const { manager } = fixture();
  const share = await manager.create('s1', { targetPort: 3000 });
  await manager.withProjectMutation('p1', async () => {
    expect(manager.hasProjectShares('p1')).toBe(false);
    expect(manager.list('s1')).toEqual([share]);
  });
});

it('exempts managed local shares from activity while retaining their URL', async () => {
  const { manager } = fixture();
  const share = await manager.create('s1', {
    targetPort: 3000,
    managedInstanceId: 'managed',
    networkPort: 18100,
  });
  expect(manager.hasProjectShares('p1')).toBe(false);
  expect(manager.list('s1')).toEqual([share]);
});

it.each([false, true])(
  'fences activity and capture for unknown targets (managed: %s)',
  async (managed) => {
    const { manager, docker, options } = fixture();
    Object.assign(options.store, {
      managedDevServers: {
        getInstance: async () => ({
          id: 'managed',
          serverId: 'web',
          sessionId: 's1',
          projectId: 'p1',
          localAccess: true,
          desired: 'running',
          state: 'running',
          sandboxPort: 3000,
          networkPort: 18100,
          lastRunCommand: 'npm start',
          lastRunWorkdir: '.',
          lastRunSecretBindings: [],
        }),
        isApproved: async () => true,
        listInstances: async () => [],
      },
    });
    const share = await manager.create('s1', {
      targetPort: 3000,
      ...(managed ? { managedInstanceId: 'managed', networkPort: 18100 } : {}),
    });
    // A second known-live share must not mask the first one's uncertain target.
    await manager.create('s2', { targetPort: 3001 });
    const prepare = vi.spyOn(PreviewShareManager.prototype, 'prepareLocalTarget');
    const healthy = await prepare('s2', { targetPort: 3001 });
    prepare.mockImplementation(async (sessionId) => {
      if (sessionId === 's1') throw new Error('runtime listener inspection timed out');
      return healthy;
    });
    await manager.reconcile();
    expect(() => manager.hasProjectShares('p1')).toThrow('could not be verified');
    const activity = await observeProjectActivity({
      projectId: 'p1',
      listSessions: async () => [],
      isTurnBusy: () => false,
      hasRunningDevServers: () => false,
      hasLocalPreviewShares: () => manager.hasProjectShares('p1'),
      listShares: async () => [],
    });
    expect(activity.observations).toEqual([{ reason: 'unknown', source: 'local_preview' }]);
    const recovery = createSandboxUpdateRecovery({
      store: {
        managedDevServers: { listInstances: async () => [] },
        listPublicPreviewShares: async () => [],
      } as unknown as EventStore,
      devServers: () => undefined,
      public: () => undefined,
      local: () => manager,
    });
    await expect(recovery.capture('p1')).rejects.toThrow('could not be verified');
    expect(manager.list('s1')).toEqual([share]);
    expect(docker.removeContainer).not.toHaveBeenCalled();
    prepare.mockResolvedValue(healthy);
    await manager.reconcile();
    expect(manager.hasProjectShares('p1')).toBe(true);
  },
);

it('keeps a serving connector and marks activity unknown on transient Docker failure', async () => {
  const { manager, docker } = fixture();
  const share = await manager.create('s1', { targetPort: 3000 });
  docker.inspectContainer.mockRejectedValueOnce(new Error('Docker timed out'));
  await manager.reconcile();
  expect(() => manager.hasProjectShares('p1')).toThrow('could not be verified');
  expect(manager.list('s1')).toEqual([share]);
  expect(docker.removeContainer).not.toHaveBeenCalled();
  await manager.reconcile();
  expect(manager.hasProjectShares('p1')).toBe(true);
});

it('clears uncertain restore evidence when Docker confirms the sandbox is absent', async () => {
  const { manager, docker, options } = fixture();
  const share = await manager.create('s1', { targetPort: 3000 });
  await manager.close();
  const restored = new LocalPreviewManager(options);
  managers.push(restored);
  docker.inspectContainer.mockRejectedValueOnce(new Error('Docker unavailable'));
  await restored.reconcile();
  expect(() => restored.hasProjectShares('p1')).toThrow('could not be verified');
  docker.inspectContainer.mockRejectedValueOnce(
    new DockerError({ kind: 'container_not_found', id: 'sandbox' }),
  );
  await restored.reconcile();
  expect(restored.hasProjectShares('p1')).toBe(false);
  expect(restored.liveProjectShares('p1')).toEqual([]);
  expect(restored.list('s1')).toEqual([share]);
});

it('captures a concurrent public creation under both preview fences before retiring connectors', async () => {
  const { manager, options } = fixture();
  const localShare = await manager.create('s1', { targetPort: 3000 });
  let publicShare: { id: string; state: string } | undefined;
  let online = false;
  Object.assign(options.store, {
    listPublicPreviewShares: async () => (publicShare ? [publicShare] : []),
    getPublicPreviewShare: async () => publicShare,
    managedDevServers: { listInstances: async () => [] },
  });
  const publicManager = new PreviewShareManager({
    ...options,
    edge: {
      create: async () => {
        throw new Error('unused edge');
      },
      remove: async () => {},
    },
  });
  let finishCreation!: () => void;
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const creationDone = new Promise<void>((resolve) => {
    finishCreation = resolve;
  });
  // Retain the manager's real project lifecycle lock around a delayed creation.
  vi.spyOn(
    publicManager as unknown as { createTimed: () => Promise<unknown> },
    'createTimed',
  ).mockImplementation(async () => {
    entered();
    await creationDone;
    publicShare = { id: 'late-public', state: 'active' };
    online = true;
    return publicShare;
  });
  vi.spyOn(publicManager, 'isOnline').mockImplementation(async () => online);
  vi.spyOn(
    publicManager as unknown as { replaceConnector: () => Promise<void> },
    'replaceConnector',
  ).mockImplementation(async () => {
    online = false;
  });
  vi.spyOn(publicManager, 'reconcile').mockResolvedValue(undefined);
  const creating = publicManager.create({ projectId: 'p1', pin: '123456', ttlSeconds: 3600 });
  await started;
  const recovery = createSandboxUpdateRecovery({
    store: options.store,
    local: () => manager,
    public: () => publicManager,
    devServers: () => undefined,
    timeoutMs: 5,
    pollMs: 1,
  });
  await recovery.prepare();
  vi.spyOn(manager, 'reconcile').mockImplementation(async () => {
    await publicManager.beginSessionMove('p1').then((release) => release());
  });
  const capture = vi.fn(async () => {
    expect(manager.liveProjectShares('p1').map((share) => share.id)).toEqual([localShare.id]);
    expect(online).toBe(true);
    return recovery.capture('p1');
  });
  let check: Awaited<ReturnType<typeof recovery.capture>> | undefined;
  const replacing = withPreviewProjectMutation(
    'p1',
    async () => {
      expect(manager.liveProjectShares('p1')).toEqual([]);
      expect(online).toBe(false);
    },
    { local: manager, public: publicManager },
    async () => {
      check = await capture();
    },
  );
  await Promise.resolve();
  expect(capture).not.toHaveBeenCalled();
  finishCreation();
  await creating;
  await replacing;
  expect(capture).toHaveBeenCalledOnce();
  expect(await check!()).toMatchObject({
    state: 'failed',
    detail: expect.stringContaining('Public preview late-public is offline'),
  });
  // Recovery reconciliation reacquires the fence after replacement releases it.
  const release = await publicManager.beginSessionMove('p1');
  release();
});

it('releases both fences without retiring serving shares when recovery capture fails', async () => {
  const { manager, options, docker } = fixture();
  const share = await manager.create('s1', { targetPort: 3000 });
  Object.assign(options.store, { listPublicPreviewShares: async () => [] });
  const publicManager = new PreviewShareManager({
    ...options,
    edge: {
      create: async () => {
        throw new Error('unused edge');
      },
      remove: async () => {},
    },
  });
  const replace = vi.fn(async () => {});
  await expect(
    withPreviewProjectMutation(
      'p1',
      replace,
      { local: manager, public: publicManager },
      async () => {
        throw new Error('identity capture failed');
      },
    ),
  ).rejects.toThrow('identity capture failed');
  expect(replace).not.toHaveBeenCalled();
  expect(docker.removeContainer).not.toHaveBeenCalled();
  expect(manager.liveProjectShares('p1').map((entry) => entry.id)).toEqual([share.id]);
  const releaseLocal = await manager.beginSessionMove('p1');
  const releasePublic = await publicManager.beginSessionMove('p1');
  releasePublic();
  releaseLocal();
});
