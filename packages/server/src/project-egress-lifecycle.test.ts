import { relayProbe } from './sandbox-relay-readiness.js';
import { generationNetworkIdentity } from './project-network-cleanup.js';
import { expect, it, vi } from 'vitest';
import { ProjectEgressHost, type ProjectEgressHostState } from './project-egress-host.js';
import { ProjectEgressHealthError } from './project-egress-health.js';
import { ProjectEgressLifecycle } from './project-egress-lifecycle.js';

const identity = { projectId: 'p1', containerGeneration: 'g1' };
function fixture(transportReady = false) {
  let state: ProjectEgressHostState = { version: 1, records: [] };
  const starts = vi.fn<(id: string) => Promise<void>>(async () => {});
  const apply = vi.fn(async () => {});
  const createEgressNetwork = vi.fn(async () => ({ id: 'a'.repeat(64) }));
  const transport = {
    sandbox: { address: '172.30.0.3', mac: '02:42:ac:1e:00:03', device: 'vethsandbox', index: 10 },
    relay: { address: '172.30.0.2', mac: '02:42:ac:1e:00:02', device: 'vethrelay', index: 11 },
    codex: true,
  };
  const inspectTransport = vi.fn(async () => (transportReady ? transport : undefined));
  const stopContainer = vi.fn<(id: string) => Promise<void>>(async () => {});
  const deps = {
    allocateNetwork: async (identity: { projectId: string; generation: string }) => ({
      ...identity,
      ...generationNetworkIdentity(identity.projectId, identity.generation),
      networkId: (await createEgressNetwork()).id,
    }),
    save: async (value: ProjectEgressHostState) => {
      state = value;
    },
    apply,
    inspectNetwork: async () => {},
    inspectContainer: async () => {},
    startContainer: starts,
    stopContainer,
    inspectTransport,
  };
  const host = new ProjectEgressHost(state, deps);
  const lifecycle = new ProjectEgressLifecycle((command) => host.execute(command), {
    createEgressNetwork,
  });
  return {
    host,
    lifecycle,
    stopContainer,
    starts,
    apply,
    createEgressNetwork,
    reconstruct: () =>
      new ProjectEgressLifecycle((command) => new ProjectEgressHost(state, deps).execute(command), {
        createEgressNetwork,
      }),
  };
}
it('creates an isolated generation and recovers its authority across Server reconstruction', async () => {
  const h = fixture();
  const binding = await h.lifecycle.create(identity);
  expect(binding.networkName).toMatch(/^verity-egress-[a-f0-9]{32}$/u);
  expect(binding.bridge).toMatch(/^vep[a-f0-9]{12}$/u);
  expect(await h.reconstruct().prepare(identity)).toEqual(binding);
  await h.lifecycle.start(identity, 'sandbox', 'b'.repeat(64));
  expect(h.starts).toHaveBeenCalledWith('b'.repeat(64));
  await h.lifecycle.retire(identity);
  await expect(h.reconstruct().prepare(identity)).rejects.toThrow('Unknown or stale');
  await expect(h.lifecycle.start(identity, 'sandbox', 'b'.repeat(64))).rejects.toThrow('Retired');
});
it('completes a host-acknowledged retirement even when expiring temporary rules fails', async () => {
  // The host has already retired the generation. Surfacing the rule cleanup failure
  // would make a finished stop or restart look failed and leave the caller retrying it.
  const h = fixture();
  const onRetired = vi.fn(async () => {
    throw new Error('audit unavailable');
  });
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const lifecycle = new ProjectEgressLifecycle(
    (command) => h.host.execute(command),
    { createEgressNetwork: h.createEgressNetwork },
    true,
    onRetired,
  );
  await lifecycle.create(identity);
  await expect(lifecycle.retire(identity)).resolves.toBeUndefined();
  expect(onRetired).toHaveBeenCalledWith(identity);
  await expect(h.reconstruct().prepare(identity)).rejects.toThrow('Unknown or stale');
  warn.mockRestore();
});
it('never adopts another generation or starts after a failed fence', async () => {
  const h = fixture();
  await h.lifecycle.create(identity);
  await expect(h.lifecycle.create({ ...identity, containerGeneration: 'g2' })).rejects.toThrow(
    'Retire',
  );
  expect(h.createEgressNetwork).toHaveBeenCalledTimes(1);
  await expect(h.lifecycle.prepare({ ...identity, containerGeneration: 'g2' })).rejects.toThrow(
    'stale',
  );
  h.apply.mockRejectedValueOnce(new Error('fence unavailable'));
  await expect(h.lifecycle.start(identity, 'sandbox', 'b'.repeat(64))).rejects.toThrow();
  expect(h.starts).not.toHaveBeenCalled();
});
it('does not retry failed network creation or register a guessed network ID', async () => {
  const h = fixture();
  h.createEgressNetwork.mockRejectedValueOnce(new Error('conflict'));
  await expect(h.lifecycle.create(identity)).rejects.toThrow('conflict');
  expect(await h.lifecycle.current(identity.projectId)).toBeUndefined();
  expect(h.createEgressNetwork).toHaveBeenCalledTimes(1);
  await expect(h.lifecycle.retire(identity)).resolves.toBeUndefined();
});

it('renews only a host-acknowledged direct authority and stops on prepare or Server shutdown', async () => {
  vi.useFakeTimers();
  const commands: string[] = [];
  const binding = {
    projectId: 'p1',
    generation: 'g1',
    networkId: 'a'.repeat(64),
    networkName: 'p1-g1',
    bridge: 'vep0123456789ab',
  };
  const lifecycle = new ProjectEgressLifecycle(async (input) => {
    commands.push(input.operation);
    if (input.operation === 'current') return { state: 'current', projectId: 'p1', binding };
    if (input.operation === 'connect')
      return {
        state: 'connected',
        generation: 'g1',
        relayAddress: '172.30.1.3',
        directAuthority: true,
      };
    if (input.operation === 'refresh-direct')
      return { state: 'direct-refreshed', generation: 'g1' };
    if (input.operation === 'revoke-direct') return { state: 'direct-revoked', generation: 'g1' };
    return { state: 'denied', generation: 'g1' };
  }, {});
  try {
    await lifecycle.connect(identity);
    expect(commands.filter((command) => command === 'refresh-direct')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(commands.filter((command) => command === 'refresh-direct')).toHaveLength(3);
    await lifecycle.prepare(identity);
    await vi.advanceTimersByTimeAsync(1000);
    expect(commands.filter((command) => command === 'refresh-direct')).toHaveLength(3);
    await lifecycle.connect(identity);
    await lifecycle.close();
    expect(commands.at(-1)).toBe('revoke-direct');
    const count = commands.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(commands).toHaveLength(count);
    await expect(lifecycle.connect(identity)).rejects.toThrow('closed');
  } finally {
    await lifecycle.close();
    vi.useRealTimers();
  }
});

it('stops renewing after an ambiguous host failure and attempts direct revocation without retrying admission', async () => {
  vi.useFakeTimers();
  let calls = 0;
  const operations: string[] = [];
  const lifecycle = new ProjectEgressLifecycle(async (input) => {
    operations.push(input.operation);
    if (input.operation === 'connect')
      return {
        state: 'connected',
        generation: 'g1',
        relayAddress: '172.30.1.3',
        directAuthority: true,
      };
    if (input.operation === 'refresh-direct') {
      if (++calls > 1) throw new Error('unknown execution outcome');
      return { state: 'direct-refreshed', generation: 'g1' };
    }
    return { state: 'direct-revoked', generation: 'g1' };
  }, {});
  try {
    await lifecycle.connect(identity);
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls).toBe(2);
    expect(operations.at(-1)).toBe('revoke-direct');
  } finally {
    await lifecycle.close();
    vi.useRealTimers();
  }
});

it('does not let an obsolete failed refresh cancel a replacement renewal', async () => {
  vi.useFakeTimers();
  let rejectOld!: (error: Error) => void;
  let calls = 0;
  const operations: string[] = [];
  const lifecycle = new ProjectEgressLifecycle(async (input) => {
    operations.push(input.operation);
    if (input.operation === 'connect')
      return {
        state: 'connected',
        generation: 'g1',
        relayAddress: '172.30.1.3',
        directAuthority: true,
      };
    if (input.operation === 'refresh-direct') {
      if (++calls === 2)
        await new Promise<void>((_resolve, reject) => {
          rejectOld = reject;
        });
      return { state: 'direct-refreshed', generation: 'g1' };
    }
    return { state: 'direct-revoked', generation: 'g1' };
  }, {});
  try {
    await lifecycle.connect(identity);
    await vi.advanceTimersByTimeAsync(250);
    expect(calls).toBe(2);
    await lifecycle.connect(identity);
    rejectOld(new Error('obsolete request failed'));
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toBe(5);
    expect(operations).not.toContain('revoke-direct');
  } finally {
    await lifecycle.close();
    vi.useRealTimers();
  }
});

it('counts refresh work toward renewal cadence without overlapping requests', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  let active = 0;
  let maximum = 0;
  const starts: number[] = [];
  const lifecycle = new ProjectEgressLifecycle(async (input) => {
    if (input.operation === 'connect')
      return {
        state: 'connected',
        generation: 'g1',
        relayAddress: '172.30.1.3',
        directAuthority: true,
      };
    if (input.operation === 'refresh-direct') {
      starts.push(performance.now());
      maximum = Math.max(maximum, ++active);
      await new Promise<void>((resolve) => setTimeout(resolve, 400));
      active--;
      return { state: 'direct-refreshed', generation: 'g1' };
    }
    return { state: 'direct-revoked', generation: 'g1' };
  }, {});
  try {
    const connected = lifecycle.connect(identity);
    await vi.advanceTimersByTimeAsync(400);
    await connected;
    await vi.advanceTimersByTimeAsync(402);
    expect(starts).toHaveLength(3);
    expect(starts[1]! - starts[0]!).toBeLessThanOrEqual(401);
    expect(starts[2]! - starts[1]!).toBeLessThanOrEqual(401);
    expect(maximum).toBe(1);
  } finally {
    await lifecycle.close();
    await vi.advanceTimersByTimeAsync(400);
    vi.useRealTimers();
  }
});

it('probes health without creating networks, registering projects or renewing leases', async () => {
  const h = fixture();
  await expect(h.lifecycle.health()).resolves.toEqual({
    available: false,
    reason: 'packet_enforcement_unavailable',
  });
  expect(h.apply).not.toHaveBeenCalled();
  expect(h.starts).not.toHaveBeenCalled();
  expect(h.createEgressNetwork).not.toHaveBeenCalled();
  const command = vi.fn(async () => ({
    state: 'health' as const,
    protocolVersion: 1 as const,
    packetEnforcement: true,
  }));
  const lifecycle = new ProjectEgressLifecycle(command, {});
  expect(await lifecycle.available()).toBe(true);
  expect(command).toHaveBeenCalledExactlyOnceWith({ operation: 'health' });
  await lifecycle.close();
  expect(await lifecycle.health()).toEqual({ available: false, reason: 'host_not_ready' });
});

it.each(['start', 'connect'] as const)(
  'recovers a lost %s reply only after the queued host command confirms transport',
  async (lost) => {
    const { host, lifecycle, starts } = fixture(true);
    const id = 'b'.repeat(64);
    await lifecycle.create(identity);
    await lifecycle.start(identity, 'relay', 'c'.repeat(64));
    let onStart!: () => void;
    let finishStart!: () => void;
    const entered = new Promise<void>((resolve) => {
      onStart = resolve;
    });
    const release = new Promise<void>((resolve) => {
      finishStart = resolve;
    });
    if (lost === 'start')
      starts.mockImplementationOnce(async () => {
        onStart();
        await release;
      });
    let pending: ReturnType<typeof host.execute> | undefined;
    const commands: string[] = [];
    const client = new ProjectEgressLifecycle(async (command) => {
      commands.push(command.operation);
      const result = host.execute(command);
      if (command.operation === lost) {
        pending = result;
        throw new ProjectEgressHealthError('timeout', { operation: lost });
      }
      return result;
    }, {});
    const recovered = client.startSandbox(identity, id);
    if (lost === 'start') {
      await entered;
      expect(commands).toEqual(['start', 'inspect-start']);
      finishStart();
    }
    await expect(recovered).resolves.toBe('172.30.0.2');
    await pending;
    expect(commands).toEqual(
      lost === 'start' ? ['start', 'inspect-start'] : ['start', 'connect', 'inspect-start'],
    );
    expect(starts.mock.calls.filter(([container]) => container === id)).toHaveLength(1);
  },
);

it('rejects a partial start and retirement fences later commands for its generation', async () => {
  const { host, lifecycle, stopContainer } = fixture();
  const id = 'b'.repeat(64);
  const ref = { projectId: identity.projectId, generation: identity.containerGeneration };
  await lifecycle.create(identity);
  await lifecycle.start(identity, 'relay', 'c'.repeat(64));
  let pending: ReturnType<typeof host.execute> | undefined;
  const client = new ProjectEgressLifecycle(async (command) => {
    if (command.operation === 'start') {
      pending = host.execute(command);
      throw new ProjectEgressHealthError('timeout', { operation: 'start' });
    }
    return host.execute(command);
  }, {});
  await expect(client.startSandbox(identity, id)).rejects.toThrow('start failed (timeout)');
  await expect(pending).resolves.toMatchObject({ state: 'started-denied' });
  await client.retire(identity);
  expect(stopContainer).toHaveBeenCalledWith(id);
  await expect(host.execute({ operation: 'connect', ...ref })).rejects.toThrow('Retired');
});

it('records generation expiry only after the host acknowledges retirement', async () => {
  const { host, lifecycle } = fixture();
  await lifecycle.create(identity);
  const expire = vi.fn(async () => undefined);
  const failure = new Error('lost retirement acknowledgment');
  const client = new ProjectEgressLifecycle(
    vi
      .fn<typeof host.execute>()
      .mockRejectedValueOnce(failure)
      .mockImplementation((request) => host.execute(request)),
    {},
    true,
    expire,
  );
  await expect(client.retire(identity)).rejects.toThrow(failure);
  expect(expire).not.toHaveBeenCalled();
  await client.retire(identity);
  expect(expire).toHaveBeenCalledExactlyOnceWith(identity);
});

it.each(['recover', 'persistent', 'unknown', 'stale', 'retire', 'deadline'] as const)(
  'reconciles only a contained transient startup refusal (%s)',
  async (scenario) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const commands: string[] = [];
    const binding = {
      projectId: 'p1',
      generation: scenario === 'stale' ? 'g2' : 'g1',
      networkId: 'a'.repeat(64),
      networkName: 'p1-g1',
      bridge: 'vep0123456789ab',
    };
    let attempts = 0;
    const lifecycle = new ProjectEgressLifecycle(async (input, deadline) => {
      commands.push(input.operation);
      if (input.operation === 'start') return { state: 'started-denied', generation: 'g1' };
      if (input.operation === 'connect')
        return {
          state: 'connected',
          generation: 'g1',
          relayAddress: '172.30.1.3',
          directAuthority: true,
        };
      if (input.operation === 'current') {
        expect(deadline).toBe(5000);
        if (scenario === 'deadline')
          await new Promise<void>((resolve) => setTimeout(resolve, 5000));
        return { state: 'current', projectId: 'p1', binding };
      }
      if (input.operation === 'retire') return { state: 'retired', generation: 'g1' };
      if (input.operation === 'refresh-direct') {
        attempts++;
        if (scenario === 'recover' && attempts >= 2)
          return { state: 'direct-refreshed', generation: 'g1' };
        throw new ProjectEgressHealthError('host_not_ready', {
          operation: input.operation,
          httpStatus: 409,
          hostReason: 'direct_refresh_transient',
          completed: scenario !== 'unknown',
        });
      }
      return { state: 'direct-revoked', generation: 'g1' };
    }, {});
    try {
      const started = lifecycle.startSandbox(identity, 'b'.repeat(64));
      const checked =
        scenario === 'recover'
          ? expect(started).resolves.toBe('172.30.1.3')
          : expect(started).rejects.toMatchObject({ httpStatus: 409 });
      await vi.advanceTimersByTimeAsync(99);
      expect(attempts).toBe(1);
      if (scenario === 'retire') await lifecycle.retire(identity);
      await vi.advanceTimersByTimeAsync(scenario === 'deadline' ? 5200 : 401);
      await checked;
      expect(commands.filter((c) => c === 'start')).toHaveLength(1);
      expect(commands.filter((c) => c === 'connect')).toHaveLength(1);
      expect(attempts).toBe(scenario === 'recover' ? 4 : scenario === 'persistent' ? 3 : 1);
      if (scenario === 'retire' || scenario === 'unknown')
        expect(commands).not.toContain('current');
      if (scenario !== 'recover' && scenario !== 'retire')
        expect(commands.at(-1)).toBe('revoke-direct');
    } finally {
      await lifecycle.close();
      vi.useRealTimers();
    }
  },
);

it('recovers two active projects independently and drops a superseded generation', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const restored: string[] = [];
  let online = true;
  const life = new ProjectEgressLifecycle(async (input) => {
    if (!online) throw new ProjectEgressHealthError('service_unreachable');
    if (input.operation === 'health')
      return { state: 'health', protocolVersion: 1, packetEnforcement: true };
    if (input.operation === 'current')
      return {
        state: 'current',
        projectId: input.projectId,
        binding: {
          projectId: input.projectId,
          generation: input.projectId === 'stale' ? 'g2' : 'g1',
          networkId: 'a'.repeat(64),
          networkName: 'test',
          bridge: 'vep0123456789ab',
        },
      };
    if (input.operation === 'connect') {
      if (input.restoredOnly) restored.push(input.projectId);
      return {
        state: 'connected',
        generation: 'g1',
        relayAddress: '172.30.0.2',
        directAuthority: true,
      };
    }
    if (input.operation === 'refresh-direct')
      return { state: 'direct-refreshed', generation: 'g1' };
    if (input.operation === 'revoke-direct') return { state: 'direct-revoked', generation: 'g1' };
    throw new Error('unexpected ' + input.operation);
  }, {});
  try {
    for (const projectId of ['first', 'stale', 'second'])
      await life.connect({ ...identity, projectId });
    online = false;
    await vi.advanceTimersByTimeAsync(500);
    online = true;
    await vi.advanceTimersByTimeAsync(3500);
    expect(restored).toEqual(['first', 'second']);
  } finally {
    await life.close();
    vi.useRealTimers();
  }
});

it('withholds readiness across two host outages including one during restored refresh', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  let attempts = 0;
  let recovered = 0;
  const address = '172.30.0.2';
  const lifecycle = new ProjectEgressLifecycle(async (input) => {
    if (input.operation === 'health')
      return { state: 'health', protocolVersion: 1, packetEnforcement: true };
    if (input.operation === 'current')
      return {
        state: 'current',
        projectId: 'p1',
        binding: {
          projectId: 'p1',
          generation: 'g1',
          networkId: 'a'.repeat(64),
          networkName: 'test',
          bridge: 'vep0123456789ab',
        },
      };
    if (input.operation === 'connect' || input.operation === 'inspect-start') {
      if (input.operation === 'connect' && input.restoredOnly) recovered++;
      return {
        state: 'connected',
        generation: 'g1',
        relayAddress: address,
        directAuthority: true,
        codex: false,
      };
    }
    if (input.operation === 'refresh-direct') {
      attempts++;
      if (attempts === 2 || attempts === 3)
        throw new ProjectEgressHealthError('service_unreachable');
      return { state: 'direct-refreshed', generation: 'g1' };
    }
    return { state: 'direct-revoked', generation: 'g1' };
  }, {});
  try {
    await lifecycle.connect(identity);
    await vi.advanceTimersByTimeAsync(250);
    await expect(lifecycle.confirmTransport(identity, 'b'.repeat(64), address)).rejects.toThrow(
      'renewal',
    );
    await vi.advanceTimersByTimeAsync(2000);
    expect(recovered).toBe(1);
    await expect(lifecycle.confirmTransport(identity, 'b'.repeat(64), address)).rejects.toThrow(
      'renewal',
    );
    await vi.advanceTimersByTimeAsync(2500);
    expect(recovered).toBe(2);
    expect(attempts).toBeGreaterThan(4);
    await expect(lifecycle.confirmTransport(identity, 'b'.repeat(64), address)).resolves.toBe(
      false,
    );
  } finally {
    await lifecycle.close();
    vi.useRealTimers();
  }
});

it('probes only ports admitted for this relay', () => {
  expect(relayProbe('172.30.0.2', false)).not.toContain('8444');
  expect(relayProbe('172.30.0.2', true)).toContain('[8080,8443,8444]');
  expect(() => relayProbe('not an address', true)).toThrow('Invalid');
});
