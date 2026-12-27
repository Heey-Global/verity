import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContainerSpec, DockerClient } from '../docker.js';
import { sealDeploymentSpec, type ServerDeploymentSpec } from './deployment-spec.js';
import { runHostRenewalJob } from './host-runtime-renewal.js';
import { withUpdateJournalLease } from './update-journal.js';
import { initializeManagedDeployment, PROJECT_EGRESS_MOUNTS } from './managed-deployment.js';
import {
  newProjectEgressRecoveryState,
  recoverProjectEgressController,
} from './project-egress-recovery.js';
import {
  PROJECT_EGRESS_VERIFICATION_LABEL,
  verifyCandidateProjectEgress,
} from './project-egress-verification.js';

vi.mock('./host-runtime-renewal.js', () => ({
  runHostRenewalJob: vi.fn(async (_docker: unknown, spec: ContainerSpec) =>
    String(spec.labels?.['verity.managed-role']),
  ),
}));

const image = `ghcr.io/heey-global/verity/verity-server@sha256:${'a'.repeat(64)}`;
const MINUTE = 60_000;
const spec = (mounts = PROJECT_EGRESS_MOUNTS): ServerDeploymentSpec =>
  sealDeploymentSpec({
    schemaVersion: 2,
    deploymentId: 'test',
    image,
    environment: [{ name: 'DATABASE_URL', source: { kind: 'env', name: 'DATABASE_URL' } }],
    mounts: [
      { source: { kind: 'volume', name: 'verity-data' }, target: '/srv/verity', readOnly: false },
      {
        source: { kind: 'volume', name: 'verity-agent-gateway-control' },
        target: '/run/verity-agent-gateway',
        readOnly: false,
      },
      {
        source: { kind: 'bind', path: '/var/run/docker.sock' },
        target: '/var/run/docker.sock',
        readOnly: false,
      },
      {
        source: { kind: 'bind', path: '/etc/verity' },
        target: '/run/verity-pairing',
        readOnly: true,
      },
      ...mounts,
    ],
    user: { uid: 1000, gid: 1001, supplementaryGids: [65531] },
    restart: 'unless-stopped',
    network: 'verity-net',
    platform: { os: 'linux', architecture: 'amd64' },
    security: { noNewPrivileges: true, readOnlyRootFilesystem: false, capAdd: [] },
  });

let root: string;
beforeEach(async () => {
  vi.mocked(runHostRenewalJob).mockClear();
  root = await mkdtemp(join(tmpdir(), 'recovery-'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

function daemon(logs: Record<string, string>, label = '1') {
  const docker = {
    inspectImageLabels: vi.fn(async () => ({ [PROJECT_EGRESS_VERIFICATION_LABEL]: label })),
    listContainers: vi.fn(async () => [] as { id: string; names?: string[] }[]),
    inspectContainer: vi.fn(async () => ({ running: true })),
    containerLogs: vi.fn(async (id: string) => logs[id] ?? ''),
    removeContainer: vi.fn(async () => undefined),
  };
  return docker as typeof docker & DockerClient;
}
const hostStatus = (reason: string) =>
  JSON.stringify({ version: 1, state: reason === 'ready' ? 'ready' : 'unavailable', reason });
const jobs = (role: string) =>
  vi
    .mocked(runHostRenewalJob)
    .mock.calls.map((call) => call[1])
    .filter((job) => job.labels?.['verity.managed-role'] === role);

it('starts a controller that stays down once, then backs off', async () => {
  const body: Omit<ServerDeploymentSpec, 'checksum'> & { checksum?: string } = { ...spec() };
  delete body.checksum;
  await initializeManagedDeployment({ root, deploymentId: 'test', spec: body });
  const logs: Record<string, string> = {
    'egress-status-probe': hostStatus('controller_failed'),
    'egress-recovery': '{"version":1,"outcome":"start_failed"}',
  };
  const docker = daemon(logs);
  const state = newProjectEgressRecoveryState();
  const check = (now: number) =>
    recoverProjectEgressController({ docker, managedRoot: root, state, now: () => now });
  // systemd restarts the unit within seconds; one sighting is not an outage.
  expect(await check(0)).toBe('observing');
  expect(await check(2 * MINUTE)).toBe('start_failed');
  expect(await check(4 * MINUTE)).toBe('deferred');
  expect(await check(12 * MINUTE)).toBe('start_failed');
  expect(await check(24 * MINUTE)).toBe('deferred');
  expect(await check(32 * MINUTE)).toBe('start_failed');
  expect(jobs('egress-recovery')).toHaveLength(3);
  // The host manager's socket is the whole authority of this container.
  expect(jobs('egress-recovery')[0]).toMatchObject({
    network: 'none',
    capDrop: ['ALL'],
    binds: ['/run/systemd:/run/systemd', '/var/lib/verity-egress:/var/lib/verity-egress:ro'],
  });
  expect(jobs('egress-recovery')[0]).not.toHaveProperty('capAdd');
  logs['egress-status-probe'] = hostStatus('ready');
  expect(await check(33 * MINUTE)).toBe('serving');
  expect(state).toEqual(newProjectEgressRecoveryState());
});

it('leaves changed packages, unsupported hosts and unsealed deployments alone', async () => {
  const state = newProjectEgressRecoveryState();
  const body: Omit<ServerDeploymentSpec, 'checksum'> & { checksum?: string } = { ...spec() };
  delete body.checksum;
  await initializeManagedDeployment({ root, deploymentId: 'test', spec: body });
  for (const reason of [
    'native_packages_changed',
    'runtime_unsupported',
    'provisioning_in_progress',
  ])
    for (let check = 0; check < 3; check++)
      expect(
        await recoverProjectEgressController({
          docker: daemon({ 'egress-status-probe': hostStatus(reason) }),
          managedRoot: root,
          state,
        }),
      ).toBe('serving');
  expect(
    await recoverProjectEgressController({ docker: daemon({}, '0'), managedRoot: root, state }),
  ).toBe('not-managed');
  expect(jobs('egress-recovery')).toHaveLength(0);
});

const verify = (
  reason: string,
  options: { label?: string; mounts?: []; required?: boolean } = {},
) =>
  verifyCandidateProjectEgress({
    docker: daemon(
      {
        'egress-check': JSON.stringify({ version: 1, reason, required: options.required ?? true }),
      },
      options.label,
    ),
    spec: spec(options.mounts),
    image,
    databaseUrl: 'postgres://verity@postgres/verity',
    updateId: 'update',
    generation: 2,
    log: () => {},
  });

it('accepts an update only when the candidate’s own user and mounts reach a ready service', async () => {
  expect(await verify('ready')).toBe('ready');
  expect(jobs('egress-check')[0]).toMatchObject({
    user: '1000:1001',
    groupAdd: ['65531'],
    network: 'verity-net',
    env: ['DATABASE_URL=postgres://verity@postgres/verity'],
    binds: [
      '/run/verity-egress:/run/verity-egress:ro',
      '/etc/verity-egress-server:/run/verity-egress-key:ro',
    ],
  });
  for (const reason of [
    'socket_missing',
    'controller_failed',
    'authentication_failed',
    'mandatory_inventory_incomplete',
    'private error',
  ])
    await expect(verify(reason), reason).rejects.toThrow('cannot use the network protection');
});

it('neither blocks unsupported hosts nor probes unprotected deployments', async () => {
  expect(await verify('runtime_unsupported')).toBe('unavailable');
  expect(await verify('ready', { label: '0' })).toBe('unverifiable');
  expect(await verify('ready', { mounts: [] })).toBe('unconfigured');
});

it('never rolls an update back for a service nobody switched on', async () => {
  // A configured endpoint can keep the inventory incomplete forever; with protection
  // off that would have blocked every update of the host.
  for (const reason of ['mandatory_inventory_incomplete', 'socket_missing', 'controller_failed'])
    expect(await verify(reason, { required: false }), reason).toBe('not-required');
});

it('leaves the update slot free while it only watches', async () => {
  const body: Omit<ServerDeploymentSpec, 'checksum'> & { checksum?: string } = { ...spec() };
  delete body.checksum;
  await initializeManagedDeployment({ root, deploymentId: 'test', spec: body });
  const docker = daemon({ 'egress-recovery': '{"version":1,"outcome":"started"}' });
  let slotFree: boolean | undefined;
  const tryLease = async () => {
    slotFree = await withUpdateJournalLease(root, async () => true).catch(() => false);
  };
  docker.containerLogs.mockImplementation(async (id: string) => {
    if (id !== 'egress-status-probe') return '{"version":1,"outcome":"started"}';
    await tryLease();
    return hostStatus('controller_failed');
  });
  const state = newProjectEgressRecoveryState();
  expect(await recoverProjectEgressController({ docker, managedRoot: root, state })).toBe(
    'observing',
  );
  expect(slotFree).toBe(true);
  // The start itself still excludes an update.
  vi.mocked(runHostRenewalJob).mockImplementation(async (_docker, job) => {
    const role = String(job.labels?.['verity.managed-role']);
    if (role === 'egress-recovery') await tryLease();
    return role;
  });
  expect(await recoverProjectEgressController({ docker, managedRoot: root, state })).toBe(
    'started',
  );
  expect(slotFree).toBe(false);
});

it('does not count a check that found systemd still at work as an attempt', async () => {
  const body: Omit<ServerDeploymentSpec, 'checksum'> & { checksum?: string } = { ...spec() };
  delete body.checksum;
  await initializeManagedDeployment({ root, deploymentId: 'test', spec: body });
  const logs = {
    'egress-status-probe': hostStatus('controller_failed'),
    'egress-recovery': '{"version":1,"outcome":"busy"}',
  };
  const docker = daemon(logs);
  const state = newProjectEgressRecoveryState();
  const check = (now: number) =>
    recoverProjectEgressController({ docker, managedRoot: root, state, now: () => now });
  expect(await check(0)).toBe('observing');
  expect(await check(2 * MINUTE)).toBe('busy');
  logs['egress-recovery'] = '{"version":1,"outcome":"started"}';
  expect(await check(4 * MINUTE)).toBe('started');
});

it('backs off after a recovery job that could not run at all', async () => {
  const body: Omit<ServerDeploymentSpec, 'checksum'> & { checksum?: string } = { ...spec() };
  delete body.checksum;
  await initializeManagedDeployment({ root, deploymentId: 'test', spec: body });
  const docker = daemon({ 'egress-status-probe': hostStatus('controller_failed') });
  const state = newProjectEgressRecoveryState();
  const check = (now: number) =>
    recoverProjectEgressController({ docker, managedRoot: root, state, now: () => now });
  expect(await check(0)).toBe('observing');
  vi.mocked(runHostRenewalJob)
    .mockResolvedValueOnce('egress-status-probe')
    .mockRejectedValueOnce(new Error('manager unavailable'));
  await expect(check(2 * MINUTE)).rejects.toThrow('could not be restarted');
  expect(await check(4 * MINUTE)).toBe('deferred');
});
