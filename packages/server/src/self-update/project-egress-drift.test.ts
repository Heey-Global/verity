import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ContainerSpec, DockerClient } from '../docker.js';
import { sealDeploymentSpec, type ServerDeploymentSpec } from './deployment-spec.js';
import { runHostRenewalJob } from './host-runtime-renewal.js';
import {
  MANAGED_DEPLOYMENT_ROOT,
  MANAGED_EGRESS_REASSESSMENT_FILE,
  MANAGED_STAGING_ASSESSMENT_FILE,
  PROJECT_EGRESS_MOUNTS,
  initializeManagedDeployment,
  writeManagedUpdateChannel,
} from './managed-deployment.js';
import {
  PROJECT_EGRESS_REASSESSMENT_INTERVAL_MS,
  parseHostEgressReason,
  reassessProjectEgressPackageDrift,
} from './project-egress-drift.js';
import { PROJECT_EGRESS_PROVISION_LABEL } from './project-egress-provisioning.js';

vi.mock('./host-runtime-renewal.js', () => ({
  runHostRenewalJob: vi.fn(async (_docker: unknown, spec: ContainerSpec) =>
    spec.labels?.['verity.managed-role'] === 'egress-status-probe' ? 'probe' : 'job',
  ),
}));

const installed = `ghcr.io/heey-global/verity/verity-server@sha256:${'a'.repeat(64)}`;
const environment = { DATABASE_URL: 'postgres://verity:private@postgres/verity' };
const status = (state: string, reason: string) =>
  `${JSON.stringify({ reason, state, version: 1 })}\n`;
const drift = status('unavailable', 'native_packages_changed');

function deploymentSpec(protectedMounts = true): Omit<ServerDeploymentSpec, 'checksum'> {
  const sealed = sealDeploymentSpec({
    schemaVersion: 2,
    deploymentId: 'test',
    image: installed,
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
      ...(protectedMounts ? PROJECT_EGRESS_MOUNTS : []),
    ],
    user: { uid: 1000, gid: 1000, supplementaryGids: [] },
    restart: 'unless-stopped',
    network: 'verity-net',
    platform: { os: 'linux', architecture: 'amd64' },
    security: { noNewPrivileges: true, readOnlyRootFilesystem: false, capAdd: [] },
  });
  const body: Omit<ServerDeploymentSpec, 'checksum'> & { checksum?: string } = { ...sealed };
  delete body.checksum;
  return body;
}

let directory: string;
async function fixture(
  options: {
    channel?: 'stable' | 'staging';
    marker?: string | null;
    incomplete?: boolean;
    protectedMounts?: boolean;
  } = {},
) {
  directory = await mkdtemp(join(tmpdir(), 'verity-egress-drift-'));
  await initializeManagedDeployment({
    root: directory,
    deploymentId: 'test',
    spec: deploymentSpec(options.protectedMounts),
  });
  await writeManagedUpdateChannel(directory, options.channel ?? 'staging');
  const markerImage = options.marker === undefined ? installed : options.marker;
  if (markerImage !== null)
    await writeFile(
      join(directory, MANAGED_STAGING_ASSESSMENT_FILE),
      JSON.stringify({
        version: 1,
        image: markerImage,
        operationId: 'a'.repeat(24),
        // The shape markManagedStagingAssessment records for a finished assessment.
        ...(options.incomplete === true ? {} : { completed: true, completionVersion: 2 }),
      }),
    );
  const updater = {
    running: true,
    user: '0:0',
    image: installed,
    networks: { 'verity-net': {} },
    mounts: [
      {
        type: 'volume',
        name: 'verity-managed-deployment',
        source: '/var/lib/docker/volumes/verity-managed-deployment/_data',
        destination: MANAGED_DEPLOYMENT_ROOT,
        readWrite: true,
      },
    ],
  };
  const containers: { id: string; names?: string[]; labels?: Record<string, string> }[] = [
    { id: 'updater', labels: { 'com.docker.compose.service': 'verity-updater' } },
    { id: 'postgres', labels: { 'com.docker.compose.service': 'postgres' } },
  ];
  const daemon = {
    output: drift,
    inspectImageLabels: vi.fn(async () => ({
      [PROJECT_EGRESS_PROVISION_LABEL]: '1',
      'org.verity.project-egress-deployment': '1',
    })),
    inspectImageEnv: vi.fn(async () => [
      `VERITY_BUNDLED_PROJECT_RELAY_IMAGE=sha256:${'c'.repeat(64)}`,
    ]),
    listContainers: vi.fn(async () => containers),
    inspectContainer: vi.fn(async (id: string) =>
      id === 'updater'
        ? updater
        : id === 'leftover-running'
          ? { running: true }
          : { running: id !== 'leftover-exited', networks: { 'verity-net': {} }, image: 'pg' },
    ),
    containerLogs: vi.fn(async () => daemon.output),
    removeContainer: vi.fn(async () => undefined),
  };
  return { daemon, containers };
}
const run = (daemon: object, now = 1_000_000) =>
  reassessProjectEgressPackageDrift({
    docker: daemon as unknown as DockerClient,
    managedRoot: directory,
    environment,
    now: () => now,
  });
const jobs = () => vi.mocked(runHostRenewalJob).mock.calls.map((call) => call[1]);
const provisioningJobs = () =>
  jobs().filter((job) => job.labels?.['verity.managed-role'] === 'egress-provisioning');

beforeEach(() => vi.clearAllMocks());
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

it('re-assesses package drift from the installed image through the signed Staging payload', async () => {
  const { daemon } = await fixture();
  expect(await run(daemon)).toBe('reassessed');
  const [probe, verify, install] = jobs();
  // The probe sees one directory read-only, without network or capabilities.
  expect(probe).toMatchObject({
    image: installed,
    network: 'none',
    user: '0:0',
    readOnlyRootfs: true,
    capDrop: ['ALL'],
    binds: ['/run/verity-egress:/run/verity-egress-status:ro'],
  });
  expect(probe?.capAdd).toBeUndefined();
  expect(daemon.removeContainer).toHaveBeenCalledWith('probe');
  expect(verify).toMatchObject({ image: installed });
  expect(verify?.command).toContain(installed);
  expect(install?.image).toBe(installed);
  // The re-assessment records the packages now installed: it is a Staging assessment.
  expect(install?.env).toContain('VERITY_EGRESS_ASSESSMENT_TARGET_DIGEST=' + installed);
  expect(
    JSON.parse(await readFile(join(directory, MANAGED_EGRESS_REASSESSMENT_FILE), 'utf8')),
  ).toEqual({ version: 1, image: installed, attemptedAt: 1_000_000 });
  expect(
    JSON.parse(await readFile(join(directory, MANAGED_STAGING_ASSESSMENT_FILE), 'utf8')),
  ).toMatchObject({ image: installed, completed: true });
});

it('re-assesses at most once per interval, even when the attempt does not fix the host', async () => {
  const { daemon } = await fixture();
  expect(await run(daemon, 1_000_000)).toBe('reassessed');
  expect(await run(daemon, 1_000_000 + PROJECT_EGRESS_REASSESSMENT_INTERVAL_MS - 1)).toBe(
    'deferred',
  );
  expect(provisioningJobs()).toHaveLength(2);
  expect(await run(daemon, 1_000_000 + PROJECT_EGRESS_REASSESSMENT_INTERVAL_MS)).toBe('reassessed');
  expect(provisioningJobs()).toHaveLength(4);
  // A clock that moved backwards cannot hold the host unprotected until it catches up.
  expect(await run(daemon, 1)).toBe('reassessed');
  // Each attempt is its own operation, so the host never adopts an earlier job.
  expect(new Set(provisioningJobs().map((job) => job.name)).size).toBe(6);
});

it('counts an attempt that failed during provisioning', async () => {
  const { daemon } = await fixture();
  vi.mocked(runHostRenewalJob).mockImplementation(async (_docker, spec) => {
    if (spec.labels?.['verity.managed-role'] === 'egress-status-probe') return 'probe';
    throw new Error('host failed');
  });
  await expect(run(daemon)).rejects.toThrow('host failed');
  vi.mocked(runHostRenewalJob).mockImplementation(async (_docker, spec) =>
    spec.labels?.['verity.managed-role'] === 'egress-status-probe' ? 'probe' : 'job',
  );
  expect(await run(daemon, 1_000_001)).toBe('deferred');
});

it.each([
  ['a running controller', status('ready', 'ready')],
  ['any other controller failure', status('unavailable', 'controller_failed')],
  ['an unsupported Docker host', status('unavailable', 'docker_host_unsupported')],
  ['provisioning in progress', status('unavailable', 'provisioning_in_progress')],
  ['a contradictory status', status('ready', 'native_packages_changed')],
  ['an unparseable status', 'native_packages_changed\n'],
  ['an oversized status', drift + ' '.repeat(4096)],
])('leaves %s to the operator', async (_case, output) => {
  const { daemon } = await fixture();
  daemon.output = output;
  expect(await run(daemon)).toBe('no-drift');
  expect(provisioningJobs()).toHaveLength(0);
});

it.each([
  ['the stable channel', { channel: 'stable' as const }, 'not-staging'],
  ['a host this image never assessed', { marker: `${installed.slice(0, -1)}b` }, 'not-assessed'],
  ['a host without any assessment', { marker: null }, 'not-assessed'],
  ['an assessment that never completed', { incomplete: true }, 'not-assessed'],
  ['a deployment without protected mounts', { protectedMounts: false }, 'not-assessed'],
])('never probes %s', async (_case, options, outcome) => {
  const { daemon } = await fixture(options);
  expect(await run(daemon)).toBe(outcome);
  expect(runHostRenewalJob).not.toHaveBeenCalled();
});

it('never adopts a finished probe and waits for a running one', async () => {
  const { daemon, containers } = await fixture();
  daemon.output = status('ready', 'ready');
  await run(daemon);
  const probeName = jobs()[0]?.name ?? '';
  expect(probeName).toMatch(/^verity-egress-status-[a-f0-9]{24}$/u);
  vi.clearAllMocks();
  // An exited probe from a crashed run would otherwise be adopted with its old output.
  containers.push({ id: 'leftover-exited', names: [probeName] });
  expect(await run(daemon)).toBe('no-drift');
  expect(daemon.removeContainer).toHaveBeenCalledWith('leftover-exited');
  expect(runHostRenewalJob).toHaveBeenCalledTimes(1);
  vi.clearAllMocks();
  containers[2] = { id: 'leftover-running', names: [probeName] };
  expect(await run(daemon)).toBe('probe-busy');
  expect(runHostRenewalJob).not.toHaveBeenCalled();
  expect(daemon.removeContainer).not.toHaveBeenCalled();
});

it('accepts only a recorded outcome from the host status', () => {
  expect(parseHostEgressReason(drift)).toBe('native_packages_changed');
  expect(parseHostEgressReason(status('ready', 'ready'))).toBe('ready');
  expect(parseHostEgressReason(status('unavailable', 'ready'))).toBe('unknown');
  expect(parseHostEgressReason(status('unavailable', 'Error: /etc/shadow'))).toBe('unknown');
  expect(parseHostEgressReason('{"version":2,"state":"unavailable","reason":"x"}')).toBe('unknown');
  expect(parseHostEgressReason('null')).toBe('unknown');
});
