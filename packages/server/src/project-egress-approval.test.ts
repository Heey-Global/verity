import { mkdtemp, rm } from 'node:fs/promises';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { EventStore, type EgressTarget } from '@verity/store';
import { createTestDb } from '@verity/store/testing';
import { ProjectEgressHost } from './project-egress-host.js';
import { createProjectEgressHostClient } from './project-egress-host-client.js';
import { listenProjectEgressHost } from './project-egress-host-control.js';
import { createProjectEgressHostEnforcement } from './project-egress-host-enforcement.js';
import { ProjectEgressLifecycle } from './project-egress-lifecycle.js';
import { createEgressResolutionCache } from './project-egress-resolver.js';

/** An approval from the stored rule to the relay's name answer: real store, admission,
 * host controller, control socket and Server lifecycle. Only kernel, Docker and DNS are
 * simulated. Each part can pass alone while an approved name stays refused. */
const admin = '00000000-0000-4000-8000-000000000001';
const token = 'a'.repeat(64);
const https = (host: string): EgressTarget => ({ host, protocol: 'tcp', port: 443 });
const identity = (generation = 'g1') => ({ projectId: 'a', containerGeneration: generation });
let ctx: Awaited<ReturnType<typeof createTestDb>>;
let store: EventStore['projectEgress'];
let directory: string;
let server: Server;
let lifecycle: ProjectEgressLifecycle;
let host: ProjectEgressHost;
const upstream = new Map<string, () => Promise<{ addresses: string[]; expiresAt: number }>>();
const inspectAttachment = vi.fn(async () => undefined);

const facts = (generation: string) => {
  const n = generation === 'g1' ? 1 : 2;
  const network = {
    projectId: 'a',
    generation,
    networkId: String(n).repeat(64),
    networkName: `a-${generation}`,
    bridge: `vep${String(n).repeat(12)}`,
  };
  const sandbox = (n === 1 ? 'b' : 'd').repeat(64);
  const relay = (n === 1 ? 'c' : 'e').repeat(64);
  const ipv4 = `172.30.${String(n)}.2`;
  return {
    network,
    ids: { sandbox, relay },
    transport: {
      sandbox: { address: ipv4, mac: '02:42:ac:1e:01:02', device: 'veth1', index: 11 },
      relay: {
        address: `172.30.${String(n)}.3`,
        mac: '02:42:ac:1e:01:03',
        device: 'veth2',
        index: 12,
      },
      codex: false,
    },
    corridor: {
      binding: {
        projectId: 'a',
        generation,
        networkId: network.networkId,
        bridge: network.bridge,
        containerId: sandbox,
        endpointId: 'f'.repeat(64),
        ipv4,
        ipv6: `fd42:${String(n)}::2`,
      },
      gateway4: `172.30.${String(n)}.1`,
      gateway6: `fd42:${String(n)}::1`,
    },
  };
};

beforeAll(async () => {
  ctx = await createTestDb();
  await sql`insert into projects(id, owner, repo, container_name, kind, state, overview_visible)
    values ('a', 'o', 'r', 'a', 'local', 'absent', true)`.execute(ctx.db);
  store = new EventStore(ctx.db).projectEgress;
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await sql`delete from project_egress_policy`.execute(ctx.db);
  upstream.clear();
  inspectAttachment.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  const nanos = (ms: number) => BigInt(Math.floor(ms * 1_000)) * 1_000n;
  const enforcement = createProjectEgressHostEnforcement({
    deadline: {
      prepare: async () => undefined,
      revoke: async () => undefined,
      renew: async () => undefined,
      configureRelay: async () => undefined,
      clearRelay: async () => undefined,
      clock: async () => ({
        bootId: 'c5bc8433-b1ee-424e-94fe-fb91b0f77f69',
        realNs: nanos(Date.now()).toString(),
        bootBeforeNs: nanos(performance.now()).toString(),
        bootAfterNs: nanos(performance.now()).toString(),
      }),
      arm: async (_binding, lease) => {
        // The kernel refuses a lease whose second has already passed.
        if (BigInt(lease.bootDeadlineNs) <= nanos(performance.now()))
          throw new Error('Packet deadline expired');
      },
    },
    store,
    requests: store,
    directAuthority: () => true,
    inspect: async (binding) => ({
      corridor: facts(binding.generation).corridor,
      relayEndpointId: 'e'.repeat(64),
    }),
    dependencies: {
      inspect: async (binding) => {
        await inspectAttachment();
        return { ...binding };
      },
      apply: async () => undefined,
      directTargetAllowed: async (name) => name !== 'api.github.com',
      destinationAllowed: async () => true,
      resolve: createEgressResolutionCache({
        resolve: (name) =>
          upstream.get(name)?.() ??
          Promise.resolve({ addresses: ['93.184.215.14'], expiresAt: Date.now() + 300_000 }),
      }),
    },
  });
  host = new ProjectEgressHost(
    {
      version: 1,
      records: [{ binding: facts('g1').network, containers: facts('g1').ids, retired: false }],
    },
    {
      enforcement,
      allocateNetwork: async ({ generation }) => facts(generation).network,
      save: async () => undefined,
      apply: async () => undefined,
      inspectContainer: async () => undefined,
      inspectNetwork: async () => undefined,
      inspectTransport: async (binding) => facts(binding.generation).transport,
      startContainer: async () => undefined,
      stopContainer: async () => undefined,
    },
  );
  directory = await mkdtemp('/tmp/approval-');
  server = await listenProjectEgressHost({ directory, token, controller: host });
  lifecycle = new ProjectEgressLifecycle(
    createProjectEgressHostClient({ socketPath: join(directory, 'control.sock'), token }),
    {},
    true,
    ({ projectId, containerGeneration }) => store.expireSandbox(projectId, containerGeneration),
  );
});
afterEach(async () => {
  await lifecycle.close();
  await new Promise((resolve) => server.close(resolve));
  await rm(directory, { recursive: true });
  vi.restoreAllMocks();
});

const approve = async (name: string) => {
  const { revision } = await store.read('a', admin);
  return store.setPermanent('a', admin, https(name), revision);
};
const resolves = (name: string, generation = 'g1') =>
  lifecycle.resolveDirect(identity(generation), name);
const opens = (name: string, generation = 'g1') =>
  vi.waitFor(async () => expect((await resolves(name, generation))?.addresses).toHaveLength(1), {
    timeout: 4000,
    interval: 50,
  });

it('opens an approval in the running sandbox, name by name, until it is revoked', async () => {
  await lifecycle.connect(identity());
  // The refused lookup itself files the request a person then approves.
  expect(await resolves('test.de')).toBeUndefined();
  const policy = await store.read('a', admin);
  const [request] = Object.values(policy.requests);
  expect(request?.target).toEqual(https('test.de'));
  await store.decide('a', admin, request!.id, policy.revision, true, 'always');
  await opens('test.de');
  // The apex and its www name are two destinations.
  expect(await resolves('www.test.de')).toBeUndefined();
  await approve('www.test.de');
  await opens('www.test.de');
  expect(
    await lifecycle.destinationStates(identity(), [
      https('test.de'),
      { ...https('test.de'), port: 80 },
      https('example.org'),
    ]),
  ).toEqual(['active', 'not_granted', 'not_granted']);
  const current = await store.read('a', admin);
  const grant = current.grants.find(({ target }) => target.host === 'test.de')!;
  await store.revoke('a', admin, grant.id, current.revision);
  await vi.waitFor(async () => expect(await resolves('test.de')).toBeUndefined(), 3000);
  await opens('www.test.de');
});

it('keeps renewing when an approval lands in the middle of a renewal', async () => {
  // The renewal reads the rules, then finds another revision before it admits anything and
  // is refused. Ending renewal there refused every approved name until the next restart.
  await approve('example.org');
  await lifecycle.connect(identity());
  await opens('example.org');
  inspectAttachment.mockImplementationOnce(async () => {
    await approve('test.de');
  });
  await opens('test.de');
  await opens('example.org');
  expect(console.warn).toHaveBeenCalledWith(
    'verity: direct network access was not renewed; retrying',
    expect.objectContaining({ reason: 'direct_refresh_failed' }),
  );
});

it('starts although the rules change during the first admission', async () => {
  // This refused the whole start with HTTP 409; only a second wake succeeded.
  await approve('example.org');
  upstream.set('example.org', async () => {
    upstream.delete('example.org');
    await approve('test.de');
    return { addresses: ['93.184.215.14'], expiresAt: Date.now() + 300_000 };
  });
  await expect(lifecycle.connect(identity())).resolves.toBe('172.30.1.3');
  await opens('test.de');
});

it('starts and keeps every other destination while one approved name cannot resolve', async () => {
  for (const name of ['example.org', 'down.example.org', 'slow.example.org', 'api.github.com'])
    await approve(name);
  upstream.set('down.example.org', () => Promise.reject(new Error('queryA ETIMEOUT')));
  upstream.set('slow.example.org', () => new Promise(() => undefined));
  await expect(lifecycle.connect(identity())).resolves.toBe('172.30.1.3');
  await opens('example.org');
  // An approved name that is not open fails; only an unapproved one is refused.
  await expect(resolves('down.example.org')).rejects.toThrow('not open');
  await expect(resolves('slow.example.org')).rejects.toThrow('not open');
  expect(await resolves('unknown.example.org')).toBeUndefined();
  expect(
    await lifecycle.destinationStates(
      identity(),
      ['example.org', 'down.example.org', 'slow.example.org', 'api.github.com'].map(https),
    ),
  ).toEqual(['active', 'dns_failed', 'pending', 'broker_required']);
});

it('keeps an approved name open while an upstream cache counts its TTL down', async () => {
  await approve('example.org');
  upstream.set('example.org', () =>
    Promise.resolve({ addresses: ['93.184.215.14'], expiresAt: Date.now() + 1000 }),
  );
  await lifecycle.connect(identity());
  for (let i = 0; i < 15; i++) {
    expect((await resolves('example.org'))?.addresses).toEqual(['93.184.215.14']);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
});

it('applies earlier approvals to a recreated sandbox', async () => {
  await approve('test.de');
  await lifecycle.connect(identity());
  await opens('test.de');
  await lifecycle.retire(identity());
  await lifecycle.create(identity('g2'));
  await lifecycle.start(identity('g2'), 'relay', facts('g2').ids.relay);
  await lifecycle.startSandbox(identity('g2'), facts('g2').ids.sandbox);
  await opens('test.de', 'g2');
  expect(await resolves('test.de')).toBeUndefined();
});
