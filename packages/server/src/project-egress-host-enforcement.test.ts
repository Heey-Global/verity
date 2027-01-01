import { ProjectEgressHealthError, ProjectEgressHostRefusal } from './project-egress-health.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { listenProjectEgressHost } from './project-egress-host-control.js';
import { createProjectEgressHostClient } from './project-egress-host-client.js';
import { ProjectEgressLifecycle } from './project-egress-lifecycle.js';
import { RefreshStepError } from './project-egress-refresh-step.js';
import { EgressDockerReadTimeoutError } from './project-egress-docker-read.js';
import {
  createManagedSystemInventory,
  projectEgressSystemInventoryHash,
} from './project-egress-system-inventory.js';
import { expect, it, vi } from 'vitest';
import { SYSTEM_DIRECT_TARGETS } from './project-egress-classification.js';
import { createProjectEgressHostEnforcement } from './project-egress-host-enforcement.js';
import {
  projectEgressBootstrapRules,
  projectEgressStartupRules,
  ProjectEgressHost,
} from './project-egress-host.js';
import { projectFenceRules } from './project-egress-fence.js';
import type { EgressDirectCorridor } from './project-egress-transport.js';

const network = {
  projectId: 'a',
  generation: 'g1',
  networkId: 'a'.repeat(64),
  networkName: 'a-g1',
  bridge: 'vep0123456789ab',
};
const ids = { sandbox: 'b'.repeat(64), relay: 'c'.repeat(64) };
const corridor: EgressDirectCorridor = {
  binding: {
    projectId: network.projectId,
    generation: network.generation,
    networkId: network.networkId,
    bridge: network.bridge,
    containerId: ids.sandbox,
    endpointId: 'd'.repeat(64),
    ipv4: '172.30.1.2',
    ipv6: 'fd42::2',
  },
  gateway4: '172.30.1.1',
  gateway6: 'fd42::1',
};
const relay = {
  transport: {
    sandbox: {
      address: corridor.binding.ipv4,
      mac: '02:42:ac:1e:01:02',
      device: 'veth1',
      index: 11,
    },
    relay: { address: '172.30.1.3', mac: '02:42:ac:1e:01:03', device: 'veth2', index: 12 },
    codex: false,
  },
  flowLabel: '1'.repeat(32),
};
const grant = {
  id: 'one',
  target: { host: '8.8.8.8', protocol: 'tcp' as const, port: 443 },
  approvedBy: 'manager',
  approvedAt: 100,
  expiresAt: null,
};
function fixture(ready: () => boolean = () => true) {
  const events: string[] = [];
  const deadline = {
    prepare: vi.fn(async () => {
      events.push('tc-prepare');
    }),
    revoke: vi.fn(async () => {
      events.push('tc-revoke');
    }),
    arm: vi.fn(async () => {
      events.push('tc-arm');
    }),
    clock: vi.fn(async () => ({
      bootId: 'c5bc8433-b1ee-424e-94fe-fb91b0f77f69',
      realNs: '1000000000',
      bootBeforeNs: '1000000000',
      bootAfterNs: '1000000000',
    })),
    configureRelay: vi.fn(async () => {
      events.push('relay-configure');
    }),
    clearRelay: vi.fn(async () => {
      events.push('relay-clear');
    }),
  };
  const readForAdmission = vi.fn(async (_project: string, _revision?: number) => {
    void _project;
    void _revision;
    if (!ready()) throw new Error('System inventory expired');
    return { revision: 1, grants: [grant], requests: {} };
  });
  const inspect = vi.fn(async () => ({
    corridor: structuredClone(corridor),
    relayEndpointId: 'e'.repeat(64),
  }));
  const apply = vi.fn(async (_script: string) => {
    void _script;
    events.push('nft');
  });
  const inspectAttachment = vi.fn(async (b: typeof corridor.binding) => ({ ...b }));
  const enforcement = createProjectEgressHostEnforcement({
    deadline,
    store: { readForAdmission },
    directAuthority: () => true,
    inspect,
    dependencies: {
      inspect: inspectAttachment,
      apply,
      now: () => 1000,
      directTargetAllowed: async () => ready(),
      destinationAllowed: async () => ready(),
      resolve: async () => {
        throw new Error('Unexpected DNS');
      },
    },
  });
  return { enforcement, deadline, readForAdmission, inspect, inspectAttachment, apply, events };
}
it('requires TC and direct denial before enabling the exact relay pair, without reading grants', async () => {
  const f = fixture();
  await expect(f.enforcement.refresh(network)).rejects.toThrow('not ready');
  expect(await f.enforcement.connect(network, ids, relay)).toEqual(corridor);
  expect(f.events).toEqual(['tc-prepare', 'nft', 'tc-revoke', 'nft', 'relay-configure']);
  expect(f.readForAdmission).not.toHaveBeenCalled();
  expect(f.deadline.configureRelay).toHaveBeenCalledWith(corridor.binding, {
    containerId: ids.relay,
    endpointId: 'e'.repeat(64),
    codex: false,
  });
  const rules = f.apply.mock.calls.at(-1)![0];
  expect(rules).toContain('tcp dport { 53, 8080, 8443 }');
  expect(rules).not.toContain('elements =');
  await f.enforcement.refresh(network);
  expect(f.readForAdmission).toHaveBeenCalledWith('a', 1);
  expect(f.deadline.arm).toHaveBeenCalledOnce();
});
it('direct revocation retains the relay but complete denial clears both paths', async () => {
  const f = fixture();
  await f.enforcement.connect(network, ids, relay);
  await f.enforcement.refresh(network);
  await f.enforcement.revoke(network);
  expect(f.deadline.clearRelay).not.toHaveBeenCalled();
  expect(f.apply.mock.calls.at(-1)![0]).toContain('tcp dport { 53, 8080, 8443 }');
  await f.enforcement.deny(network);
  expect(f.deadline.clearRelay).toHaveBeenCalledWith(corridor.binding);
  expect(f.apply.mock.calls.at(-1)![0]).not.toContain('tcp dport { 53, 8080, 8443 }');
  await expect(f.enforcement.refresh(network)).rejects.toThrow('not ready');
});
it('clears kernel exceptions and refuses readiness after a post-install endpoint change', async () => {
  const f = fixture();
  f.inspect.mockResolvedValueOnce({ corridor, relayEndpointId: 'e'.repeat(64) });
  f.inspect.mockResolvedValue({
    corridor: { ...corridor, gateway4: '172.30.1.9' },
    relayEndpointId: 'e'.repeat(64),
  });
  await expect(f.enforcement.connect(network, ids, relay)).rejects.toThrow('admission failed');
  expect(f.deadline.clearRelay).toHaveBeenCalledOnce();
  expect(f.apply.mock.calls.at(-1)![0]).not.toContain('tcp dport { 53, 8080, 8443 }');
  await expect(f.enforcement.refresh(network)).rejects.toThrow('not ready');
});
it('invalidates pending authority reads immediately when a lifecycle operation arrives', async () => {
  const f = fixture();
  await f.enforcement.connect(network, ids, relay);
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  f.readForAdmission.mockImplementationOnce(async () => {
    await waiting;
    return { revision: 1, grants: [grant], requests: {} };
  });
  const refreshing = f.enforcement.refresh(network);
  await vi.waitFor(() => expect(f.readForAdmission).toHaveBeenCalled());
  f.enforcement.invalidate(network);
  release();
  await expect(refreshing).rejects.toThrow('superseded');
  expect(f.deadline.arm).not.toHaveBeenCalled();
});
it('routes only bound routed addresses through the later direct fence and preserves switched denial', () => {
  const admission = { ...relay, direct: corridor };
  const boot = projectEgressBootstrapRules([{ binding: network, ...admission }]);
  const startup = projectEgressStartupRules(network, admission);
  const fence = projectFenceRules(corridor.binding, [], 1000, false, undefined, relay);
  for (const rules of [boot, startup]) {
    expect(rules).toContain(
      `oifname != "${network.bridge}" ip saddr ${corridor.binding.ipv4} return`,
    );
    expect(rules).toContain('counter drop');
    expect(rules).not.toContain('ct state established accept');
  }
  expect(fence).toContain('tcp dport { 53, 8080, 8443 }');
  expect(fence).toContain(`meta ibrname "${network.bridge}" counter drop`);
  expect(fence).not.toContain('elements =');
  expect(() =>
    projectEgressStartupRules(network, {
      ...admission,
      direct: { ...corridor, binding: { ...corridor.binding, generation: 'foreign' } },
    }),
  ).toThrow('mismatch');
});
it('never acknowledges connected before packet enforcement succeeds and contains a failed install', async () => {
  const f = fixture();
  const stop = vi.fn(async () => undefined);
  const host = new ProjectEgressHost(
    { version: 1, records: [{ binding: network, containers: ids, retired: false }] },
    {
      enforcement: f.enforcement,
      save: async () => undefined,
      apply: async () => undefined,
      inspectContainer: async () => undefined,
      inspectNetwork: async () => undefined,
      inspectTransport: async () => relay.transport,
      startContainer: async () => undefined,
      stopContainer: stop,
    },
  );
  f.deadline.configureRelay.mockRejectedValueOnce(new Error('injected map failure'));
  await expect(
    host.execute({ operation: 'connect', projectId: 'a', generation: 'g1' }),
  ).rejects.toThrow();
  expect(f.deadline.clearRelay).toHaveBeenCalled();
  await expect(
    host.execute({ operation: 'refresh-direct', projectId: 'a', generation: 'g1' }),
  ).rejects.toThrow('not ready');
});

it('preserves same-boot generations but permanently retires them before a new host boot or daemon start', async () => {
  const bootId = 'c5bc8433-b1ee-424e-94fe-fb91b0f77f69';
  let saved: unknown;
  const dependencies = {
    bootId,
    save: async (state: unknown) => {
      saved = state;
    },
    apply: async () => undefined,
    inspectContainer: async () => undefined,
    inspectNetwork: async () => undefined,
    startContainer: async () => undefined,
    stopContainer: async () => undefined,
  };
  const initial = {
    version: 1,
    records: [{ binding: network, retired: false, containers: ids, bootId }],
  };
  const same = new ProjectEgressHost(initial, dependencies);
  await same.restore();
  expect(await same.execute({ operation: 'current', projectId: 'a' })).toMatchObject({
    binding: network,
  });
  await same.restore(true);
  expect(await same.execute({ operation: 'current', projectId: 'a' })).toMatchObject({
    binding: null,
  });
  expect(saved).toMatchObject({ records: [{ retired: true }] });
  const nextBoot = new ProjectEgressHost(initial, {
    ...dependencies,
    bootId: '95e0c359-e907-4d92-bab6-c011dfec9924',
  });
  await nextBoot.restore();
  await expect(
    nextBoot.execute({ operation: 'connect', projectId: 'a', generation: 'g1' }),
  ).rejects.toThrow('Retired');
});

it.each([false, true])(
  'contains admission failures but closes topology failures with batched inspection=%s',
  async (batched) => {
    const f = fixture();
    const inspectTransport = vi.fn(async () => relay.transport);
    const host = new ProjectEgressHost(
      { version: 1, records: [{ binding: network, containers: ids, retired: false }] },
      {
        enforcement: f.enforcement,
        save: async () => undefined,
        apply: async () => undefined,
        inspectContainer: async () => undefined,
        inspectNetwork: async () => undefined,
        inspectTransport,
        ...(batched ? { inspectDirectTransport: inspectTransport } : {}),
        startContainer: async () => undefined,
        stopContainer: async () => undefined,
      },
    );
    await host.execute({ operation: 'connect', projectId: 'a', generation: 'g1' });
    f.readForAdmission.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(
      host.execute({ operation: 'refresh-direct', projectId: 'a', generation: 'g1' }),
    ).rejects.toMatchObject({
      reason: 'direct_refresh_failed',
      cause: expect.objectContaining({ message: 'database unavailable' }),
    });
    expect(f.deadline.clearRelay).not.toHaveBeenCalled();
    expect(f.apply.mock.calls.at(-1)![0]).toContain('tcp dport { 53, 8080, 8443 }');
    await expect(
      host.execute({ operation: 'refresh-direct', projectId: 'a', generation: 'g1' }),
    ).resolves.toMatchObject({ state: 'direct-refreshed' });
    inspectTransport.mockRejectedValueOnce(new Error('endpoint changed'));
    await expect(
      host.execute({ operation: 'refresh-direct', projectId: 'a', generation: 'g1' }),
    ).rejects.toMatchObject({
      reason: 'direct_transport_inspection_failed',
      cause: expect.objectContaining({ message: 'endpoint changed' }),
    });
    expect(f.deadline.clearRelay).toHaveBeenCalled();
  },
);

it('records one Sandbox HTTPS request per ungranted name and caps a project', async () => {
  vi.useFakeTimers({ now: 1_000_000 });
  try {
    const f = fixture();
    const request = vi.fn(async () => ({ covered: true as const }));
    const reportRequestFailure = vi.fn();
    let authority = true;
    let outdated = false;
    const enforcement = createProjectEgressHostEnforcement({
      deadline: f.deadline,
      store: { readForAdmission: f.readForAdmission },
      requests: { requestFromSandbox: request },
      reportRequestFailure,
      systemTargets: SYSTEM_DIRECT_TARGETS,
      directAuthority: () => authority,
      inspect: f.inspect,
      dependencies: {
        inspect: async (b) => ({ ...b }),
        apply: f.apply,
        // `random.example.com` stands in for a broker-only name.
        directTargetAllowed: async (host) => {
          if (outdated) throw new Error('inventory');
          return host !== 'random.example.com';
        },
        destinationAllowed: async () => true,
        resolve: async () => {
          throw new Error('Unexpected DNS');
        },
      },
    });
    await Promise.all([
      enforcement.requestDirect!(network, 'api.example.com'),
      enforcement.requestDirect!(network, 'api.example.com'),
      // Broker names never become cards that could not take effect.
      enforcement.requestDirect!(network, 'random.example.com'),
      enforcement.requestDirect!(network, 'mcp.exa.ai'),
      enforcement.requestDirect!(network, 'api.osv.dev'),
    ]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      'a',
      { host: 'api.example.com', protocol: 'tcp', port: 443 },
      network.generation,
    );
    await vi.advanceTimersByTimeAsync(60_001);
    await enforcement.requestDirect!(network, 'api.example.com');
    expect(request).toHaveBeenCalledTimes(2);
    // Without configured direct authority no grant could take effect, so nothing is asked.
    authority = false;
    await enforcement.requestDirect!(network, 'down.example.com');
    expect(request).toHaveBeenCalledTimes(2);
    authority = true;
    // An outdated inventory must not let a Sandbox fill the host journal.
    outdated = true;
    await enforcement.requestDirect!(network, 'down.example.com');
    expect(reportRequestFailure).not.toHaveBeenCalled();
    outdated = false;
    request.mockRejectedValueOnce(new Error('store down'));
    await enforcement.requestDirect!(network, 'down.example.com');
    expect(reportRequestFailure).toHaveBeenCalledWith(new Error('store down'));
    // A Sandbox resolving many names files at most 20 new requests per project and minute.
    await vi.advanceTimersByTimeAsync(60_001);
    request.mockClear();
    await Promise.all([
      ...Array.from({ length: 30 }, () => enforcement.requestDirect!(network, 'api.example.com')),
      ...Array.from({ length: 30 }, (_, i) =>
        enforcement.requestDirect!(network, `n${String(i)}.example.com`),
      ),
    ]);
    expect(request).toHaveBeenCalledTimes(20);
  } finally {
    vi.useRealTimers();
  }
});

it('fences existing packet grants before inventory ACK and leaves unchanged heartbeats connected', async () => {
  let now = 0;
  const inventory = createManagedSystemInventory({
    managed: true,
    now: () => now,
    replace: async () => undefined,
    invalidate: () => undefined,
  });
  const initial = '00000000-0000-4000-8000-000000000001';
  inventory.begin(initial);
  await inventory.commit(initial, []);
  const f = fixture(() => inventory.ready());
  const host = new ProjectEgressHost(
    { version: 1, records: [{ binding: network, containers: ids, retired: false }] },
    {
      enforcement: f.enforcement,
      systemInventory: inventory,
      save: async () => undefined,
      apply: async () => undefined,
      inspectContainer: async () => undefined,
      inspectNetwork: async () => undefined,
      inspectTransport: async () => relay.transport,
      startContainer: async () => undefined,
      stopContainer: async () => undefined,
    },
  );
  await host.execute({ operation: 'connect', projectId: 'a', generation: 'g1' });
  await host.execute({ operation: 'refresh-direct', projectId: 'a', generation: 'g1' });
  expect(f.deadline.arm).toHaveBeenCalledOnce();
  const priorRevokes = f.deadline.revoke.mock.calls.length;
  const token = '00000000-0000-4000-8000-000000000002';
  expect(await host.execute({ operation: 'inventory-begin', token })).toEqual({
    state: 'inventory-denied',
    token,
  });
  expect(f.deadline.revoke.mock.calls.length).toBeGreaterThan(priorRevokes);
  expect(f.deadline.clearRelay).not.toHaveBeenCalled();
  expect(f.apply.mock.calls.at(-1)?.[0]).toContain('tcp dport { 53, 8080, 8443 }');
  await host.execute({ operation: 'inventory-abort', token: initial });
  expect(inventory.ready()).toBe(false);
  await host.execute({ operation: 'inventory-commit', token, hosts: [], addresses: [] });
  await host.execute({ operation: 'inventory-abort', token: initial });
  expect(inventory.ready()).toBe(true);

  const revokes = f.deadline.revoke.mock.calls.length;
  await host.execute({
    operation: 'inventory-renew',
    token,
    hash: projectEgressSystemInventoryHash([]),
  });
  expect(f.deadline.revoke.mock.calls.length).toBe(revokes);
  now = 25_001;
  await expect(
    host.execute({ operation: 'refresh-direct', projectId: 'a', generation: 'g1' }),
  ).rejects.toMatchObject({
    reason: 'direct_refresh_failed',
    cause: expect.objectContaining({ message: 'System inventory expired' }),
  });
  expect(f.deadline.arm).toHaveBeenCalledOnce();
  expect(f.deadline.revoke.mock.calls.length).toBeGreaterThan(revokes);
});

it('keeps duplicate DNS refusals waiting until their shared approval record is persisted', async () => {
  const f = fixture();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const request = vi.fn(async () => {
    await gate;
    return { covered: true as const };
  });
  const enforcement = createProjectEgressHostEnforcement({
    deadline: f.deadline,
    store: { readForAdmission: f.readForAdmission },
    requests: { requestFromSandbox: request },
    directAuthority: () => true,
    inspect: f.inspect,
    dependencies: {
      inspect: async (b) => ({ ...b }),
      apply: f.apply,
      directTargetAllowed: async () => true,
      destinationAllowed: async () => true,
      resolve: async () => {
        throw new Error('Unexpected DNS');
      },
    },
  });
  let completed = 0;
  const calls = [0, 1].map(async () => {
    await enforcement.requestDirect!(network, 'api.example.com');
    completed++;
  });
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
  expect(completed).toBe(0);
  release();
  await Promise.all(calls);
  expect(completed).toBe(2);
});

it('recovers the first attachment timeout through a contained HTTP 409 without replaying connect', async () => {
  const f = fixture();
  const controller = new ProjectEgressHost(
    { version: 1, records: [{ binding: network, containers: ids, retired: false }] },
    {
      enforcement: f.enforcement,
      save: async () => undefined,
      apply: async () => undefined,
      inspectContainer: async () => undefined,
      inspectNetwork: async () => undefined,
      inspectTransport: async () => relay.transport,
      startContainer: async () => undefined,
      stopContainer: async () => undefined,
    },
  );
  const directory = await mkdtemp('/tmp/refresh-');
  const token = 'a'.repeat(64);
  const server = await listenProjectEgressHost({ directory, token, controller });
  const send = createProjectEgressHostClient({
    socketPath: join(directory, 'control.sock'),
    token,
  });
  const operations: string[] = [];
  const lifecycle = new ProjectEgressLifecycle(async (command, deadline) => {
    operations.push(command.operation);
    const result = await send(command, deadline);
    if (command.operation === 'connect')
      f.inspectAttachment.mockRejectedValueOnce(
        new RefreshStepError('docker-attachment-inspection', new EgressDockerReadTimeoutError()),
      );
    return result;
  }, {});
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await expect(lifecycle.connect({ projectId: 'a', containerGeneration: 'g1' })).resolves.toBe(
      relay.transport.relay.address,
    );
    expect(operations).toEqual(['connect', 'refresh-direct', 'current', 'refresh-direct']);
    expect(log).toHaveBeenCalledWith(
      'verity: host control refused',
      expect.objectContaining({ status: 409, reason: 'direct_refresh_transient' }),
    );
    expect(f.deadline.arm).toHaveBeenCalledTimes(1);
  } finally {
    log.mockRestore();
    await lifecycle.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(['save', 'restore', 'revalidate', 'deny'])(
  'signals one fatal %s failure and closes admission',
  async (stage) => {
    const binding = network;
    const id = ids.sandbox;
    const start = {
      operation: 'start',
      projectId: 'a',
      generation: 'g1',
      role: 'sandbox',
      containerId: id,
    };
    const initial = {
      version: 1 as const,
      records: [{ binding, containers: { sandbox: id }, retired: false }],
    };
    const noop = () => vi.fn(async () => {});
    const deps = {
      save: noop(),
      apply: noop(),
      inspectContainer: noop(),
      inspectNetwork: noop(),
      startContainer: noop(),
      stopContainer: noop(),
    };
    const fatal = vi.fn();
    const host = new ProjectEgressHost(initial, { ...deps, onFatalRegistryError: fatal });
    const failure = new Error('injected');
    if (stage === 'save') deps.save.mockRejectedValueOnce(failure);
    else if (stage === 'revalidate') deps.inspectContainer.mockRejectedValueOnce(failure);
    else deps.apply.mockRejectedValueOnce(failure);
    const operation =
      stage === 'restore'
        ? host.restore()
        : stage === 'revalidate'
          ? host.revalidate()
          : host.execute(start);
    const queued = host.execute({ operation: 'health' });
    await expect(operation).rejects.toThrow();
    await expect(queued).rejects.toMatchObject({ reason: 'registry_restart_required' });
    await expect(
      host.execute({ operation: 'current', projectId: binding.projectId }),
    ).rejects.toMatchObject({ reason: 'registry_restart_required' });
    expect(fatal).toHaveBeenCalledOnce();
    expect(deps.startContainer).not.toHaveBeenCalled();
  },
);

it.each(['recover', 'prepared', 'retired', 'lost', 'malformed', 'relay-only'])(
  'restores transport only for an untouched generation (%s)',
  async (scenario) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const identity = { projectId: 'a', containerGeneration: 'g1' };
    const startContainer = vi.fn(async () => {});
    function create() {
      const f = fixture();
      const host = new ProjectEgressHost(
        { version: 1, records: [{ binding: network, containers: ids, retired: false }] },
        {
          enforcement: { ...f.enforcement, directAuthority: () => scenario !== 'relay-only' },
          save: async () => {},
          apply: async () => {},
          inspectContainer: async () => {},
          inspectNetwork: async () => {},
          inspectTransport: async () => relay.transport,
          startContainer,
          stopContainer: async () => {},
        },
      );
      return { host, ...f };
    }
    let current = create();
    let online = true;
    let attempts = 0;
    let inspectionTimeout = false;
    const lifecycle = new ProjectEgressLifecycle(async (input) => {
      if (!online) throw new ProjectEgressHealthError('service_unreachable');
      if (inspectionTimeout && input.operation === 'inspect-start') {
        inspectionTimeout = false;
        throw new ProjectEgressHealthError('timeout', { operation: 'inspect-start' });
      }
      try {
        const result = await current.host.execute(input);
        if (input.operation === 'connect' && input.restoredOnly) {
          attempts++;
          if (scenario === 'malformed')
            throw new ProjectEgressHealthError('protocol_mismatch', { operation: 'connect' });
          if (scenario === 'lost' || scenario === 'relay-only')
            throw new ProjectEgressHealthError('timeout', { operation: 'connect' });
        }
        return result;
      } catch (error) {
        if (error instanceof ProjectEgressHostRefusal)
          throw new ProjectEgressHealthError('host_not_ready', { hostReason: error.reason });
        throw error;
      }
    }, {});
    try {
      await lifecycle.connect(identity);
      await lifecycle.confirmTransport(identity, ids.sandbox, relay.transport.relay.address);
      if (scenario === 'relay-only') {
        inspectionTimeout = true;
        await vi.advanceTimersByTimeAsync(15500);
        expect(inspectionTimeout).toBe(false);
        expect(attempts).toBe(0);
        await lifecycle.confirmTransport(identity, ids.sandbox, relay.transport.relay.address);
      }
      online = false;
      await vi.advanceTimersByTimeAsync(2500);
      current = create();
      await current.host.restore();
      await current.host.revalidate();
      online = true;
      if (scenario === 'prepared')
        await current.host.execute({ operation: 'prepare', projectId: 'a', generation: 'g1' });
      if (scenario === 'retired') await lifecycle.retire(identity);
      await vi.advanceTimersByTimeAsync(scenario === 'relay-only' ? 14000 : 11000);
      expect(startContainer).not.toHaveBeenCalled();
      const resumed = ['recover', 'lost', 'malformed', 'relay-only'].includes(scenario);
      expect(current.deadline.configureRelay).toHaveBeenCalledTimes(resumed ? 1 : 0);
      if (resumed) {
        expect(attempts).toBe(1);
        if (scenario === 'relay-only') expect(current.deadline.arm).not.toHaveBeenCalled();
        else expect(current.deadline.arm.mock.calls.length).toBeGreaterThan(1);
        await lifecycle.confirmTransport(identity, ids.sandbox, relay.transport.relay.address);
      } else expect(current.deadline.arm).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
      await lifecycle.close();
    }
  },
);

it.each(['relay-only', 'missing-enforcement', 'missing-renewal'] as const)(
  'checks boot transport independently of direct authority (%s)',
  async (mode) => {
    const f = fixture();
    const host = new ProjectEgressHost(
      { version: 1, records: [{ binding: network, containers: ids, retired: false }] },
      {
        ...(mode === 'missing-enforcement'
          ? {}
          : {
              enforcement: { ...f.enforcement, directAuthority: () => mode === 'missing-renewal' },
            }),
        save: async () => {},
        apply: async () => {},
        inspectContainer: async () => {},
        inspectNetwork: async () => {},
        inspectTransport: async () => relay.transport,
        startContainer: async () => {},
        stopContainer: async () => {},
      },
    );
    const lifecycle = new ProjectEgressLifecycle(
      (command) => host.execute(command),
      {},
      mode !== 'missing-renewal',
    );
    const identity = { projectId: 'a', containerGeneration: 'g1' };
    const address = await lifecycle.connect(identity);
    const check = lifecycle.confirmTransport(identity, ids.sandbox, address);
    if (mode === 'relay-only') {
      await expect(check).resolves.toBe(relay.transport.codex);
      expect(f.deadline.configureRelay).toHaveBeenCalledOnce();
    } else await expect(check).rejects.toThrow('Protected');
    expect(f.deadline.arm).not.toHaveBeenCalled();
    await lifecycle.close();
  },
);

function hostWith(f: ReturnType<typeof fixture>, onFatalRegistryError = vi.fn()) {
  const stopContainer = vi.fn(async () => {});
  const host = new ProjectEgressHost(
    { version: 1, records: [{ binding: network, retired: false, containers: {} }] },
    {
      save: async () => {},
      apply: async () => {},
      inspectNetwork: async () => {},
      inspectContainer: async () => {},
      inspectTransport: async () => relay.transport,
      startContainer: async () => {},
      stopContainer,
      enforcement: f.enforcement,
      onFatalRegistryError,
    },
  );
  const start = (role: 'sandbox' | 'relay') =>
    host.execute({
      operation: 'start',
      projectId: 'a',
      generation: 'g1',
      role,
      containerId: ids[role],
    });
  return { host, start, stopContainer, onFatalRegistryError };
}

it('refuses one start instead of ending the controller when its first packet admission fails', async () => {
  // The silent failure: containment revoked a fence that was never activated, that
  // refusal counted as a broken registry, and every start took the controller down
  // for all projects while health probes between restarts still answered `ready`.
  const f = fixture();
  f.deadline.prepare.mockRejectedValueOnce(new Error('Missing sandbox interface'));
  f.deadline.clearRelay.mockRejectedValue(new Error('No such file'));
  const { host, start, stopContainer, onFatalRegistryError } = hostWith(f);
  await start('relay');
  await expect(start('sandbox')).rejects.toMatchObject({ containmentConfirmed: true });
  expect(onFatalRegistryError).not.toHaveBeenCalled();
  expect(stopContainer).toHaveBeenCalledWith(ids.sandbox);
  expect(await host.execute({ operation: 'current', projectId: 'a' })).toMatchObject({
    state: 'current',
  });
});

it('still restarts when the packet deadline helper itself is gone', async () => {
  const f = fixture();
  f.deadline.prepare.mockRejectedValueOnce(new Error('Host deadline operation timed out'));
  f.deadline.clock.mockRejectedValue(new Error('Host deadline channel closed'));
  const { start, onFatalRegistryError } = hostWith(f);
  await start('relay');
  await expect(start('sandbox')).rejects.toMatchObject({ containmentConfirmed: false });
  expect(onFatalRegistryError).toHaveBeenCalledOnce();
});
