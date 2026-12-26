import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EgressGrant, EgressPolicy } from '@verity/store';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createLocalNetworkGuard,
  guardSandboxStarts,
  localNetworkState,
  sandboxBridges,
} from './local-network-guard.js';
import { guardContainerSpec } from './local-network-guard-spec.js';
import { parseLocalNetworkState, type LocalNetworkAttempt } from './local-network-rules.js';

const network = (
  name: string,
  id: string,
  labels: Record<string, string> | null,
  options = {},
) => ({
  Id: id.repeat(64),
  Name: name,
  Driver: 'bridge' as const,
  Labels: labels,
  Options: options,
  Containers: {},
});
const project = { 'verity.project-id': 'p1', 'verity.component': 'project-network' };
const grant = (host: string, change: Partial<EgressGrant> = {}): EgressGrant => ({
  id: host,
  target: { host, protocol: 'tcp', port: 445 },
  approvedBy: 'u1',
  approvedAt: 0,
  expiresAt: null,
  ...change,
});
const policy = (grants: EgressGrant[], change: Partial<EgressPolicy> = {}): EgressPolicy => ({
  revision: 0,
  requests: {},
  grants,
  ...change,
});

describe('local network state', () => {
  it('guards project networks only, old ones without a component label included', () => {
    expect(
      sandboxBridges([
        network('one', 'a', project),
        network('old', 'b', { 'verity.project-id': 'p2' }),
        network('named', 'c', project, { 'com.docker.network.bridge.name': 'custom0' }),
        network('verity-egress-x', 'd', project),
        network('review', 'e', { ...project, 'verity.component': 'code-review' }),
        network('bridge', 'f', null),
      ]),
    ).toEqual(
      new Map([
        ['br-aaaaaaaaaaaa', 'p1'],
        ['br-bbbbbbbbbbbb', 'p2'],
        ['custom0', 'p1'],
      ]),
    );
  });

  it('allows only current rules for addresses a person may open', () => {
    const allowed = (entry: EgressPolicy) =>
      localNetworkState(new Map([['br-a', 'p1']]), new Map([['p1', entry]]), [], 1000).allowed.map(
        ({ address }) => address,
      );
    expect(allowed(policy([grant('100.101.20.7'), grant('192.168.1.40')]))).toEqual([
      '100.101.20.7',
      '192.168.1.40',
    ]);
    expect(
      allowed(
        policy([
          grant('10.0.0.1', { revokedAt: 1 }),
          grant('10.0.0.2', { expiredAt: 1 }),
          grant('10.0.0.3', { expiresAt: 1000 }),
          grant('10.0.0.4', { lifetime: { sessionId: 's', sandboxGeneration: 'g' } }),
          grant('nas.example.com'),
          // Stored rules from elsewhere must not open these either.
          grant('169.254.169.254'),
          grant('127.0.0.1'),
          grant('100.100.100.100'),
          grant('fd00:ec2::254'),
        ]),
      ),
    ).toEqual([]);
    expect(
      allowed(
        policy([grant('10.0.0.5')], {
          blockedHosts: { '10.0.0.5': { blockedBy: 'u', blockedAt: 0 } },
        }),
      ),
    ).toEqual([]);
  });

  // A different order would replace the table on every run and forget refused attempts.
  it('does not depend on the order Docker lists networks in', () => {
    const rules = new Map([['p1', policy([grant('10.0.0.2'), grant('10.0.0.1')])]]);
    const state = (names: string[]) =>
      localNetworkState(new Map(names.map((name) => [name, 'p1'])), rules, [], 0);
    expect(state(['br-b', 'br-a'])).toEqual(state(['br-a', 'br-b']));
  });

  it('never sends name servers the guard would refuse the whole state for', () => {
    const servers = [
      'fe80::1%eth0',
      ...Array.from({ length: 20 }, (_, i) => `10.0.0.${String(i)}`),
    ];
    const state = localNetworkState(new Map([['br-a', 'p1']]), new Map(), servers, 0);
    expect(parseLocalNetworkState(state).sandboxResolvers).toContain('fe80::1');
  });

  it('gives the guard container one capability and no project data', () => {
    const spec = guardContainerSpec({
      image: 'server@sha256:1',
      dataVolume: 'verity-data',
      gid: 1000,
    });
    expect(spec).toMatchObject({
      network: 'host',
      capDrop: ['ALL'],
      capAdd: ['NET_ADMIN'],
      readOnlyRootfs: true,
      volumeMounts: [{ subpath: 'local-network' }],
    });
    expect(spec.binds?.some((bind) => bind.includes('docker.sock'))).toBe(false);
  });
});

describe('local network guard', () => {
  const guards: { close(): Promise<void> }[] = [];
  afterEach(async () => {
    await Promise.all(guards.splice(0).map((guard) => guard.close()));
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  const roots: string[] = [];
  const dataRoot = () => {
    const root = mkdtempSync(join(tmpdir(), 'guard-'));
    mkdirSync(join(root, 'local-network'));
    roots.push(root);
    return root;
  };
  const setup = (
    attempts: () => LocalNetworkAttempt[] = () => [],
    root = dataRoot(),
    networks = [network('one', 'a', project)],
    containers: unknown[] = [],
  ) => {
    const sync = vi.fn<
      (state: unknown) => Promise<{ refused: LocalNetworkAttempt[]; boot: boolean }>
    >(() => Promise.resolve({ refused: attempts(), boot: true }));
    const requestFromSandbox = vi.fn<
      (project: string, target: { host: string }) => Promise<{ covered: true }>
    >(() => Promise.resolve({ covered: true as const }));
    const warn = vi.fn();
    let time = 1_000_000;
    const guard = createLocalNetworkGuard({
      docker: {
        listNetworks: () => Promise.resolve(networks),
        listContainers: () => Promise.resolve(containers),
      } as never,
      policies: {
        policies: () => Promise.resolve(new Map([['p1', policy([grant('100.101.20.7')])]])),
        requestFromSandbox,
      },
      dataVolume: 'verity-data',
      dataVolumeRoot: root,
      image: () => Promise.resolve('server@sha256:1'),
      gid: 1000,
      log: { warn, info: vi.fn() },
      sync,
      now: () => time,
      wait: () => Promise.resolve(),
    });
    guards.push(guard);
    return { guard, sync, requestFromSandbox, warn, advance: (ms: number) => (time += ms) };
  };
  const attempt = (address: string, port = 445): LocalNetworkAttempt => ({
    bridge: 'br-aaaaaaaaaaaa',
    address,
    protocol: 'tcp',
    port,
  });

  it('claims the block only after the guard confirmed the rules', async () => {
    const { guard, sync } = setup();
    // No claim either way before the first attempt has ended.
    expect(guard.status()).toBeUndefined();
    await guard.refresh();
    expect(guard.status()).toBe('enforced');
    expect(guard.problem()).toBeUndefined();
    expect(sync).toHaveBeenCalledWith(
      expect.objectContaining({ sandboxes: ['br-aaaaaaaaaaaa'], builds: ['verity-bk0'] }),
    );
    sync.mockRejectedValue(new Error('nft failed'));
    await guard.refresh();
    expect(guard.status()).toBe('open');
  });

  it('leaves the networks of another installation on the same host alone', async () => {
    const { guard, sync } = setup(undefined, undefined, [
      network('one', 'a', project),
      network('foreign', 'b', { ...project, 'verity.project-id': 'elsewhere' }),
    ]);
    await guard.refresh();
    expect(sync).toHaveBeenCalledWith(expect.objectContaining({ sandboxes: ['br-aaaaaaaaaaaa'] }));
  });

  // Without the retry, a sandbox on a new network would start before any rule names it.
  it('survives a single failed call once it has worked', async () => {
    const { guard, sync } = setup();
    await guard.refresh();
    sync.mockRejectedValueOnce(new Error('socket closed'));
    await guard.refresh();
    expect(guard.status()).toBe('enforced');
    expect(sync).toHaveBeenCalledTimes(3);
  });

  it('starts a guard container that disappeared again within one run', async () => {
    const root = dataRoot();
    const startContainer = vi.fn(() => Promise.resolve());
    const guard = createLocalNetworkGuard({
      docker: {
        listNetworks: () => Promise.resolve([]),
        listContainers: () =>
          Promise.resolve([
            {
              id: 'g1',
              names: ['verity-local-network-guard'],
              labels: guardContainerSpec({ image: 'server', dataVolume: 'verity-data', gid: 1 })
                .labels,
            },
          ]),
        inspectContainer: () => Promise.resolve({ id: 'g1', running: false, image: 'server' }),
        startContainer,
      } as never,
      policies: {
        policies: () => Promise.resolve(new Map()),
        requestFromSandbox: () => Promise.resolve({ covered: true }),
      },
      dataVolume: 'verity-data',
      dataVolumeRoot: root,
      image: () => Promise.resolve('server'),
      gid: 1,
      log: { warn: vi.fn(), info: vi.fn() },
      wait: () => Promise.resolve(),
    });
    guards.push(guard);
    // Nothing listens on the control socket here, so every try fails after the start.
    await guard.refresh();
    expect(guard.status()).toBe('open');
    expect(guard.problem()).toBe('guard_unreachable');
    expect(startContainer.mock.calls.length).toBeGreaterThan(1);
  });

  // With full network protection on, only a sandbox still on an open network is a warning.
  it('knows whether a running sandbox is without the block', async () => {
    const containers = [{ id: 'c1', imageId: 'i', state: 'running', networkNames: ['one'] }];
    const networks = [
      network('one', 'a', project),
      network('foreign', 'b', { ...project, 'verity.project-id': 'elsewhere' }),
    ];
    const { guard, sync } = setup(undefined, undefined, networks, containers);
    sync.mockRejectedValue(new Error('nft failed'));
    await guard.refresh();
    expect(guard.exposed()).toBe(true);
    // Another installation's sandbox is not this one's to warn about.
    for (const name of ['verity-egress-x', 'foreign']) {
      containers[0]!.networkNames = [name];
      await guard.refresh();
      expect(guard.exposed()).toBe(false);
    }
  });

  it('reports a failing block once, not on every run', async () => {
    const { guard, sync, warn } = setup();
    sync.mockRejectedValue(new Error('nft failed'));
    await guard.refresh();
    const first = sync.mock.calls.length;
    await guard.refresh();
    expect(warn).toHaveBeenCalledTimes(1);
    // A sandbox start on such a host must not wait for retries again.
    expect(sync.mock.calls.length - first).toBe(1);
  });

  it('turns a refused attempt into one request with its real port', async () => {
    const { guard, requestFromSandbox, advance } = setup(() => [attempt('100.101.20.7')]);
    await guard.refresh();
    advance(5_000);
    await guard.refresh();
    expect(requestFromSandbox).toHaveBeenCalledTimes(1);
    expect(requestFromSandbox).toHaveBeenCalledWith('p1', {
      host: '100.101.20.7',
      protocol: 'tcp',
      port: 445,
    });
    advance(61_000);
    await guard.refresh();
    expect(requestFromSandbox).toHaveBeenCalledTimes(2);
  });

  it('never asks for destinations nobody may allow, and limits a port scan', async () => {
    const scan = Array.from({ length: 200 }, (_, index) => attempt('192.168.1.40', index + 1));
    const { guard, requestFromSandbox } = setup(() => [
      attempt('169.254.169.254', 80),
      attempt('100.100.100.100', 53),
      { ...attempt('10.0.0.9'), bridge: 'br-unknown' },
      ...scan,
    ]);
    await guard.refresh();
    expect(requestFromSandbox).toHaveBeenCalledTimes(5);
    expect(new Set(requestFromSandbox.mock.calls.map(([, target]) => target.host))).not.toContain(
      '169.254.169.254',
    );
  });

  it('announces the change only where projects existed before it', async () => {
    const root = dataRoot();
    const first = setup(undefined, root, []);
    await first.guard.refresh();
    // A project added later never turns a new installation into an existing one.
    const later = setup(undefined, root);
    await later.guard.refresh();
    expect(later.guard.changedExistingProjects()).toBe(false);
    const existing = setup();
    await existing.guard.refresh();
    expect(existing.guard.changedExistingProjects()).toBe(true);
    // A phone added months later must not present it as news.
    existing.advance(Date.now() + 31 * 24 * 60 * 60_000);
    expect(existing.guard.changedExistingProjects()).toBe(false);
    // Settings reads ask this every time, so a missing marker must not make them fail.
    for (const each of roots) rmSync(join(each, 'local-network', 'introduced'), { force: true });
    expect(existing.guard.changedExistingProjects()).toBe(false);
  });

  it('leaves room for a new device while old ones keep retrying', async () => {
    let attempts = [1, 2, 3, 4, 5].map((port) => attempt('192.168.1.40', port));
    const { guard, requestFromSandbox, advance } = setup(() => attempts);
    await guard.refresh();
    advance(61_000);
    attempts = [...attempts, attempt('100.101.20.7')];
    await guard.refresh();
    expect(requestFromSandbox.mock.calls.map(([, target]) => target.host)).toContain(
      '100.101.20.7',
    );
  });

  it('enforces the rules before a sandbox starts', async () => {
    const order: string[] = [];
    const docker = guardSandboxStarts(
      { startContainer: (id: string) => Promise.resolve(void order.push(id)) },
      { refresh: () => Promise.resolve(void order.push('rules')) },
    );
    await docker.startContainer('c1');
    expect(order).toEqual(['rules', 'c1']);
  });
});
