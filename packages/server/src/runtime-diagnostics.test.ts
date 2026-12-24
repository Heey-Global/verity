import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import {
  classifyRuntimeLog,
  createDiagnosticDockerRead,
  createRuntimeDiagnostics,
  hostDiagnosticSnapshotSchema,
  resolveRuntimeWindow,
  runtimeDiagnosticSnapshotSchema,
} from './runtime-diagnostics.js';

const now = Date.parse('2026-10-06T18:15:00Z');
const id = 'a'.repeat(64);
const projectId = 'b'.repeat(64);
const image = `sha256:${'c'.repeat(64)}`;
const hostSnapshot = {
  schemaVersion: 1,
  observedAt: '2026-10-06T18:14:00Z',
  since: '2026-10-05T18:14:00Z',
  until: '2026-10-06T18:14:00Z',
  sources: { kernel: 'available', runtime: 'available' },
  truncated: false,
  records: [
    {
      at: '2026-10-06T18:09:11Z',
      source: 'runtime',
      code: 'runtime_disconnect',
      containerId: projectId,
    },
  ],
};
function fixture() {
  const readDocker = vi.fn(async (path: string) => {
    let value: unknown;
    if (path === '/version') value = { Version: '28.0.1', secret: 'credential' };
    else if (path.startsWith('/containers/json'))
      value = [
        {
          Id: id,
          Labels: {
            'com.docker.compose.project': 'verity',
            'com.docker.compose.service': 'verity',
          },
        },
        {
          Id: 'd'.repeat(64),
          Labels: {
            'com.docker.compose.project': 'unrelated',
            'com.docker.compose.service': 'verity',
          },
        },
      ];
    else if (path.includes('/stats?'))
      value = {
        read: '2026-10-06T18:14:00Z',
        memory_stats: { usage: 2400, max_usage: 5000, limit: 6000, failcnt: 0 },
        pids_stats: { current: 10 },
        secret: 'credential',
      };
    else if (path.includes('/logs?'))
      return {
        bytes: Buffer.from(
          '2026-10-06T18:09:11Z runner reconciliation failed credential\n2026-10-06T18:09:12Z private normal message\n',
        ),
        truncated: false,
      };
    else if (path.startsWith('/events?'))
      return {
        bytes: Buffer.from(
          JSON.stringify({
            Type: 'container',
            Action: 'die',
            time: Date.parse('2026-10-06T18:09:11Z') / 1000,
            Actor: {
              ID: projectId,
              Attributes: {
                'verity.project-id': 'project',
                exitCode: '137',
                credential: 'credential',
              },
            },
          }) + '\n',
        ),
        truncated: false,
      };
    else {
      const isProject = path.includes('project-container') || path.includes(projectId);
      value = {
        Id: isProject ? projectId : id,
        Image: image,
        Config: {
          Labels: isProject
            ? { 'verity.project-id': 'project' }
            : { 'com.docker.compose.project': 'verity' },
          Env: ['TOKEN=credential'],
        },
        State: {
          Running: true,
          Status: 'running',
          StartedAt: '2026-10-06T18:09:12Z',
          FinishedAt: '0001-01-01T00:00:00Z',
          OOMKilled: false,
          ExitCode: 0,
        },
        HostConfig: {
          Runtime: 'runsc-project',
          Memory: 6000,
          MemorySwap: 6000,
          NanoCpus: 1e9,
          PidsLimit: 512,
        },
        RestartCount: 0,
      };
    }
    return { bytes: Buffer.from(JSON.stringify(value)), truncated: false };
  });
  return {
    readDocker,
    serverContainerId: id,
    now: () => now,
    readHostSnapshot: async () => JSON.stringify(hostSnapshot),
  };
}
describe('runtime diagnostics', () => {
  it('reports bounded durable dependency reservations without inventing unknown capacity', async () => {
    const read = vi.fn(() => ({
      initialized: true,
      count: 1,
      reservedBytes: 4096,
      reservedInodes: 2,
      oldestAt: '2026-10-06T18:14:00Z',
      leases: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          kind: 'dependency-copy' as const,
          state: 'uncertain' as const,
          bytes: 4096,
          inodes: 2,
          createdAt: '2026-10-06T18:14:00Z',
        },
      ],
    }));
    const result = await createRuntimeDiagnostics({ ...fixture(), dependencyCapacity: read })({});
    expect(read).toHaveBeenCalledTimes(1);
    expect(result.dependencyCapacity).toEqual(read.mock.results[0]?.value);
    expect(
      runtimeDiagnosticSnapshotSchema.safeParse({
        ...result,
        dependencyCapacity: {
          ...result.dependencyCapacity,
          leases: Array.from({ length: 21 }, () => read().leases[0]),
        },
      }).success,
    ).toBe(false);
    const unknown = await createRuntimeDiagnostics({
      ...fixture(),
      dependencyCapacity: () => ({
        initialized: false,
        count: 0,
        problem: 'Durable inventory unavailable',
        leases: [],
      }),
    })({});
    expect(unknown.dependencyCapacity).not.toHaveProperty('reservedBytes');
    expect(unknown.dependencyCapacity).not.toHaveProperty('reservedInodes');
  });

  it('reports network protection readiness as a fixed reason code only', async () => {
    // A stopped host controller was invisible to diagnostics: the app showed
    // `socket_missing` while every diagnostic section looked healthy.
    const projectEgress = vi.fn(async () => ({
      available: false,
      reason: 'controller_failed' as const,
      detail: '/run/verity-egress/control.sock',
    }));
    const result = await createRuntimeDiagnostics({ ...fixture(), projectEgress })({});
    expect(result.projectEgress).toEqual({ available: false, reason: 'controller_failed' });
    expect(
      runtimeDiagnosticSnapshotSchema.safeParse({
        ...result,
        projectEgress: { available: false, reason: 'ENOENT /run/verity-egress' },
      }).success,
    ).toBe(false);
    const unanswered = await createRuntimeDiagnostics({
      ...fixture(),
      projectEgress: () => Promise.reject(new Error('probe failed')),
    })({});
    expect(unanswered).not.toHaveProperty('projectEgress');
    const unknown = await createRuntimeDiagnostics({
      ...fixture(),
      projectEgress: async () => ({ available: false, reason: 'host detail' as 'timeout' }),
    })({});
    expect(unknown).not.toHaveProperty('projectEgress');
  });

  it('correlates scoped lifecycle, memory and technical errors without exposing raw source data', async () => {
    const deps = fixture();
    const result = await createRuntimeDiagnostics(deps)({
      projectId: 'project',
      containerName: 'project-container',
    });
    expect(result.docker.containers.map((container) => container.role)).toEqual([
      'project',
      'server',
    ]);
    expect(result.docker.containers[0]).toMatchObject({
      imageId: image,
      oomKilled: false,
      finishedAt: null,
      memoryLimitBytes: 6000,
      stats: { memoryUsageBytes: 2400, memoryPeakBytes: 5000, pids: 10, pidsPressure: 'normal' },
      logs: { state: 'unavailable' },
    });
    expect(result.docker.containers[1]?.logs.records[0]?.code).toBe('runner_reconcile_failed');
    expect(result.docker.events.records[0]).toMatchObject({
      code: 'die',
      exitCode: 137,
      containerId: projectId,
    });
    expect(result.host.snapshot?.records[0]?.code).toBe('runtime_disconnect');
    expect(JSON.stringify(result)).not.toMatch(
      /credential|private normal message|TOKEN|unrelated/u,
    );
    const paths = deps.readDocker.mock.calls.map(([path]) => path);
    expect(paths.some((path) => path.includes(`${projectId}/logs`))).toBe(false);
    expect(paths.find((path) => path.startsWith('/events?'))).toContain('until=');
    expect(decodeURIComponent(paths.find((path) => path.startsWith('/events?'))!)).toContain(
      'verity.project-id=project',
    );
  });
  it.each([
    [409, 512, 'normal'],
    [410, 512, 'near_limit'],
    [512, 512, 'at_limit'],
    [513, 512, 'at_limit'],
    [0, 512, 'normal'],
    [410, 0, 'unknown'],
    [410, -1, 'unknown'],
    [410, null, 'unknown'],
    [null, 512, 'unknown'],
    [-1, 512, 'unknown'],
  ])('reports PID pressure for current=%s and limit=%s', async (current, limit, pressure) => {
    const deps = fixture();
    const readDocker = async (path: string) => {
      const response = await deps.readDocker(path);
      if (!path.includes('/stats?') && !path.endsWith('/json')) return response;
      const value = JSON.parse(response.bytes.toString()) as Record<string, unknown>;
      if (path.includes('/stats?')) value.pids_stats = { current };
      else value.HostConfig = { PidsLimit: limit };
      return { ...response, bytes: Buffer.from(JSON.stringify(value)) };
    };
    const result = await createRuntimeDiagnostics({ ...deps, readDocker })({});
    expect(result.docker.containers[0]?.stats).toMatchObject({
      pids: current === null || current < 0 ? null : current,
      pidsPressure: pressure,
    });
    expect(result.docker.events.records.every((record) => record.code !== 'resource_limit')).toBe(
      true,
    );
  });
  it('accepts older snapshots without PID pressure metadata', async () => {
    const result = await createRuntimeDiagnostics(fixture())({});
    const previous = JSON.parse(JSON.stringify(result)) as typeof result;
    for (const container of previous.docker.containers) {
      Reflect.deleteProperty(container.stats, 'pidsPressure');
    }
    expect(
      runtimeDiagnosticSnapshotSchema.parse(previous).docker.containers[0]?.stats.pidsPressure,
    ).toBe('unknown');
  });
  it('keeps PID pressure unknown when current stats cannot be read', async () => {
    const deps = fixture();
    const readDocker = async (path: string) => {
      if (path.includes('/stats?')) throw new Error('unavailable');
      return deps.readDocker(path);
    };
    const result = await createRuntimeDiagnostics({ ...deps, readDocker })({});
    expect(result.docker.containers[0]?.stats).toMatchObject({
      state: 'failed',
      pids: null,
      pidsPressure: 'unknown',
    });
  });
  it.each([true, false])(
    'verifies managed Compose companions through the attached network (%s)',
    async (verified) => {
      const compose = parse(await readFile('deploy/docker-compose.yml', 'utf8')) as {
        services: Record<string, unknown>;
        networks: { default: { name: string } };
      };
      const services = [
        'verity-updater',
        'verity-agent-gateway',
        'verity-managed-gateway',
        'postgres',
      ];
      for (const service of services) expect(compose.services).toHaveProperty(service);
      const companions = services.map((service, index) => ({
        Id: String(index + 1).repeat(64),
        Labels: { 'com.docker.compose.project': 'stack', 'com.docker.compose.service': service },
      }));
      const server = {
        Id: id,
        Labels: { 'verity.managed-deployment-id': 'deployment', 'verity.managed-role': 'server' },
      };
      const networkId = 'e'.repeat(64);
      const base = fixture();
      const readDocker = vi.fn(async (path: string) => {
        const response = (value: unknown) => ({
          bytes: Buffer.from(JSON.stringify(value)),
          truncated: false,
        });
        if (path.startsWith('/networks/'))
          return response({
            Id: verified ? networkId : 'f'.repeat(64),
            Name: compose.networks.default.name,
            Labels: {
              'com.docker.compose.project': 'stack',
              'com.docker.compose.network': 'default',
            },
          });
        if (path.startsWith('/containers/json'))
          return response(
            decodeURIComponent(path).includes('verity.managed-deployment-id=')
              ? [server]
              : [
                  ...companions,
                  {
                    Id: 'f'.repeat(64),
                    Labels: {
                      'com.docker.compose.project': 'unrelated',
                      'com.docker.compose.service': 'postgres',
                    },
                  },
                ],
          );
        if (path.startsWith('/events?')) {
          const scoped = decodeURIComponent(path).includes('com.docker.compose.project=');
          const event = (eventId: string, labels: Record<string, string>) => ({
            Type: 'container',
            Action: 'die',
            time: now / 1000,
            Actor: { ID: eventId, Attributes: labels },
          });
          const events = scoped
            ? [
                event(companions[0]!.Id, companions[0]!.Labels),
                // Removed components remain diagnosable from historical role labels.
                event('9'.repeat(64), {
                  'com.docker.compose.project': 'stack',
                  'com.docker.compose.service': services[0]!,
                }),
                ...Array.from({ length: 300 }, () =>
                  event('f'.repeat(64), {
                    'com.docker.compose.project': 'stack',
                    'com.docker.compose.service': 'excluded-service',
                  }),
                ),
              ]
            : [event(id, server.Labels)];
          return {
            bytes: Buffer.from(events.map((entry) => JSON.stringify(entry)).join('\n') + '\n'),
            truncated: false,
          };
        }
        if (path.endsWith('/json')) {
          const original = await base.readDocker(path);
          const value = JSON.parse(original.bytes.toString()) as Record<string, unknown>;
          const target = [server, ...companions].find((entry) => path.includes(entry.Id))!;
          return response({
            ...value,
            Id: target.Id,
            Config: { Labels: target.Labels },
            ...(target.Id === id
              ? {
                  NetworkSettings: {
                    Networks: { [compose.networks.default.name]: { NetworkID: networkId } },
                  },
                }
              : {}),
          });
        }
        return base.readDocker(path);
      });
      const result = await createRuntimeDiagnostics({ ...base, readDocker })({});
      expect(result.docker.containers.map((container) => container.role)).toEqual(
        verified ? ['server', 'updater', 'gateway', 'gateway', 'database'] : ['server'],
      );
      expect(result.docker.events.records.map((record) => record.containerId)).toEqual(
        verified ? [id, companions[0]!.Id, '9'.repeat(64)] : [id],
      );
      expect(result.docker.events.truncated).toBe(false);
      expect(
        result.docker.containers.every(
          (container) =>
            container.stats.state === 'available' && container.logs.state === 'available',
        ),
      ).toBe(true);
      expect(
        readDocker.mock.calls.some(([path]) =>
          decodeURIComponent(path).includes('com.docker.compose.project=stack'),
        ),
      ).toBe(verified);
    },
  );
  it('does not enumerate an unrelated host fleet when deployment identity is unavailable', async () => {
    const deps = fixture();
    const result = await createRuntimeDiagnostics({ readDocker: deps.readDocker, now: deps.now })(
      {},
    );
    expect(result.docker.containers).toEqual([]);
    expect(result.docker.events.state).toBe('unavailable');
    expect(deps.readDocker.mock.calls.map(([path]) => path)).toEqual(['/version']);
  });
  it('does not let a failed Docker version probe hide the remaining container evidence', async () => {
    const deps = fixture();
    const readDocker = async (path: string) => {
      if (path === '/version') throw new Error('version endpoint unavailable');
      return deps.readDocker(path);
    };
    const result = await createRuntimeDiagnostics({ ...deps, readDocker })({});
    expect(result.docker.state).toBe('failed');
    expect(result.docker.containers[0]?.role).toBe('server');
  });

  it('keeps unavailable and failed evidence distinct and never fabricates an OOM verdict', async () => {
    const result = await createRuntimeDiagnostics({ now: () => now })({});
    expect(result.docker.state).toBe('unavailable');
    expect(result.host.state).toBe('unavailable');
    expect(result.resources.rssBytes).toBeGreaterThan(0);
    const failed = await createRuntimeDiagnostics({
      now: () => now,
      readDocker: async () => {
        throw new Error('credential');
      },
      readHostSnapshot: async () => 'malformed credential',
    })({});
    expect(failed.docker.state).toBe('failed');
    expect(failed.host.state).toBe('failed');
    expect(JSON.stringify(failed)).not.toContain('credential');
  });
  it('reports stale host evidence and filters historical records to the requested interval', async () => {
    const deps = fixture();
    const result = await createRuntimeDiagnostics({ ...deps, now: () => now + 10 * 60_000 })({
      window: { since: '2026-10-06T18:10:00Z', until: '2026-10-06T18:15:00Z' },
    });
    expect(result.host.stale).toBe(true);
    expect(result.host.snapshot?.records).toEqual([]);
    expect(result.docker.events.records).toEqual([]);
  });
  it('rejects unsafe query windows before reading data', async () => {
    const deps = fixture();
    const read = createRuntimeDiagnostics(deps);
    await expect(read({ window: { since: '2026-10-01T00:00:00Z' } })).rejects.toThrow('24 hours');
    await expect(read({ window: { until: '2027-01-01T00:00:00Z' } })).rejects.toThrow('future');
    await expect(read({ window: { since: '2026-10-06T18:15:00Z' } })).rejects.toThrow('ordered');
    expect(deps.readDocker).not.toHaveBeenCalled();
    expect(resolveRuntimeWindow({}, now)).toEqual({
      since: '2026-10-06T17:15:00.000Z',
      until: '2026-10-06T18:15:00.000Z',
    });
  });
  it('classifies the observed disconnect while treating unrecognized messages as absent evidence', () => {
    expect(classifyRuntimeLog('containerManager.WaitPID failed: EOF')).toBe('runtime_disconnect');
    expect(classifyRuntimeLog('Killed process 123 (node)')).toBe('oom_kill');
    expect(classifyRuntimeLog('container exited with 137')).toBeUndefined();
    expect(classifyRuntimeLog('sandbox image update completed')).toBe('update_completed');
    expect(classifyRuntimeLog('node segfault at 0')).toBe('kernel_fault');
    expect(classifyRuntimeLog('write failed: no space left on device')).toBe('disk_pressure');
    expect(classifyRuntimeLog('Daemon has completed initialization')).toBe('runtime_started');
    expect(classifyRuntimeLog('new unfamiliar operation failed')).toBe('runtime_error');
    expect(
      classifyRuntimeLog('runtime: failed to create new OS thread (have 512 already; errno=11)'),
    ).toBe('resource_limit');
    expect(classifyRuntimeLog('fatal error: newosproc')).toBe('resource_limit');
  });
  it('projects exported host metadata and rejects oversized snapshots', () => {
    const parsed = hostDiagnosticSnapshotSchema.parse({
      ...hostSnapshot,
      token: 'credential',
      records: hostSnapshot.records.map((record) => ({ ...record, message: 'credential' })),
    });
    expect(JSON.stringify(parsed)).not.toContain('credential');
    expect(
      hostDiagnosticSnapshotSchema.safeParse({
        ...hostSnapshot,
        records: Array(401).fill(hostSnapshot.records[0]),
      }).success,
    ).toBe(false);
  });
  it('reads a bounded host snapshot file and distinguishes an absent file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'verity-diagnostics-'));
    try {
      const path = join(directory, 'snapshot.json');
      const read = createRuntimeDiagnostics({ hostSnapshotPath: path, now: () => now });
      expect((await read({})).host).toMatchObject({
        state: 'unavailable',
        reason: 'snapshot_missing',
      });
      await writeFile(path, JSON.stringify(hostSnapshot));
      expect((await read({})).host).toMatchObject({ state: 'available', reason: null });
      await writeFile(path, 'x'.repeat(512 * 1024 + 1));
      expect((await read({})).host).toMatchObject({ state: 'failed', reason: 'invalid' });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  // A managed Server created before the host bind existed has no snapshot
  // directory at all; reporting that like a silent exporter misdirects remediation.
  it('distinguishes a missing Server snapshot mount from a missing exporter snapshot', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'verity-diagnostics-'));
    try {
      const read = createRuntimeDiagnostics({
        hostSnapshotPath: join(directory, 'absent-mount', 'snapshot.json'),
        now: () => now,
      });
      expect((await read({})).host).toMatchObject({
        state: 'unavailable',
        reason: 'directory_missing',
      });
      expect((await createRuntimeDiagnostics({ now: () => now })({})).host.reason).toBe(
        'not_configured',
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

it('bounds Docker diagnostic bodies over the Unix transport and makes only GET requests', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'verity-diagnostic-socket-'));
  const socket = join(directory, 'docker.sock');
  const server = createServer((request, response) => {
    expect(request.method).toBe('GET');
    if (request.url === '/v1.41/version') response.end('{"Version":"28.0.1"}');
    else response.end('x'.repeat(512 * 1024 + 1));
  });
  await new Promise<void>((resolve) => server.listen(socket, resolve));
  try {
    const read = createDiagnosticDockerRead(`unix://${socket}:/v1.41`);
    expect((await read('/version')).bytes.toString()).toContain('28.0.1');
    await expect(read('/events')).rejects.toThrow('exceeded limit');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

it('exposes only fresh, validated builder migration status to Control diagnostics', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'builder-migration-status-'));
  const path = join(directory, 'status.json');
  try {
    const status = {
      version: 1,
      state: 'deferred',
      message: 'Builds are still running',
      observedAt: new Date(now).toISOString(),
    };
    await writeFile(path, JSON.stringify(status));
    const read = createRuntimeDiagnostics({ builderMigrationPath: path, now: () => now });
    expect((await read({})).builderMigration).toEqual(status);
    await writeFile(
      path,
      JSON.stringify({ ...status, observedAt: new Date(now - 121000).toISOString() }),
    );
    expect((await read({})).builderMigration).toBeUndefined();
    await writeFile(path, JSON.stringify({ ...status, state: 'invented' }));
    expect((await read({})).builderMigration).toBeUndefined();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// A missing migration status alone left Control unable to tell an unprovisioned
// host from one in maintenance; the admission state answers that directly.
it('reports whether the host provisioned build admission', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'builder-admission-'));
  try {
    const read = createRuntimeDiagnostics({ builderAdmissionDirectory: directory, now: () => now });
    expect((await read({})).builderAdmission).toMatchObject({
      state: 'not-provisioned',
      message: expect.stringContaining('Re-run the verified Verity installer'),
    });
    await mkdir(join(directory, 'leases'));
    expect((await read({})).builderAdmission?.state).toBe('incomplete');
    await writeFile(join(directory, 'build-admission.lock'), '');
    expect((await read({})).builderAdmission?.state).toBe('provisioned');
    await writeFile(join(directory, 'migration-pending'), '');
    expect((await read({})).builderAdmission?.state).toBe('migration-pending');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// Build admission no longer refuses on missing storage evidence, so the gap has
// to be visible somewhere other than a failed build.
it('reports gaps in the host storage evidence build admission relies on', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'build-storage-evidence-'));
  const path = join(directory, 'storage.json');
  try {
    const read = createRuntimeDiagnostics({ buildStorageReportPath: path, now: () => now });
    expect((await read({})).buildStorageEvidence).toEqual({
      state: 'partial',
      problems: ['host storage report is missing or invalid'],
    });
    const observedAt = new Date(now).toISOString();
    const root = (kind: string) => ({
      kind,
      path: `/${kind}`,
      state: 'available',
      observedAt,
      filesystemId: '1:1',
      availableBytes: 100,
      freeInodes: 100,
    });
    const roots = ['buildkit', 'docker', 'export', 'project'].map(root);
    await writeFile(
      path,
      JSON.stringify({
        schemaVersion: 1,
        observedAt,
        roots: [...roots, { kind: 'containerd', path: '/x', state: 'unavailable' }],
      }),
    );
    expect((await read({})).buildStorageEvidence).toEqual({
      state: 'partial',
      problems: ['containerd filesystem is not established'],
    });
    await writeFile(
      path,
      JSON.stringify({ schemaVersion: 1, observedAt, roots: [...roots, root('containerd')] }),
    );
    expect((await read({})).buildStorageEvidence).toEqual({ state: 'complete', problems: [] });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// The Docker inspection before this read can take seconds; a report published
// meanwhile is fresh, not future-dated.
it('judges storage evidence freshness when it reads the report', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'build-storage-evidence-clock-'));
  const path = join(directory, 'storage.json');
  try {
    const later = now + 30_000;
    const observedAt = new Date(later).toISOString();
    const roots = ['buildkit', 'docker', 'containerd', 'export', 'project'].map((kind) => ({
      kind,
      path: `/${kind}`,
      state: 'available',
      observedAt,
      filesystemId: '1:1',
      availableBytes: 100,
      freeInodes: 100,
    }));
    await writeFile(path, JSON.stringify({ schemaVersion: 1, observedAt, roots }));
    let calls = 0;
    const read = createRuntimeDiagnostics({
      buildStorageReportPath: path,
      now: () => (calls++ === 0 ? now : later),
    });
    expect((await read({})).buildStorageEvidence).toEqual({ state: 'complete', problems: [] });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// An unconfirmed build attempt no longer blocks every build, so what it still holds, and
// the output of the build that failed, have to be visible where an operator looks.
it.each(['build-export', 'protected-build'] as const)(
  'reports %s storage reservations and the selected project’s last build failure',
  async (operation) => {
    const read = createRuntimeDiagnostics({
      now: () => now,
      buildStorageReservations: () => [
        {
          attempt: 'attempt-HS9hLo',
          operation,
          startedAt: new Date(now).toISOString(),
          reservedBytes: 24 * 1024 ** 3,
          reason: 'remote build/import termination is not yet confirmed',
        },
      ],
      projectBuildFailure: (projectId) =>
        projectId === 'p1'
          ? { recordedAt: new Date(now).toISOString(), tail: 'ERROR: failed to solve: pip' }
          : undefined,
    });
    const all = await read({});
    expect(all.buildStorageReservations).toEqual([
      expect.objectContaining({ attempt: 'attempt-HS9hLo', reservedBytes: 24 * 1024 ** 3 }),
    ]);
    expect(all.projectBuildFailure).toBeUndefined();
    expect((await read({ projectId: 'p1' })).projectBuildFailure?.tail).toContain('pip');
    expect((await read({ projectId: 'p2' })).projectBuildFailure).toBeUndefined();
  },
);

// A build waiting for the single build slot is otherwise indistinguishable from a
// hung one; the holder and its start make the difference visible.
it('reports which build holds the build slot, and omits an idle queue', async () => {
  const held = createRuntimeDiagnostics({
    now: () => now,
    buildQueue: () => ({
      holder: { label: 'heey-global/verity', since: now - 60_000 },
      waiting: 1,
    }),
  });
  expect((await held({})).buildQueue).toEqual({
    holder: { build: 'heey-global/verity', since: new Date(now - 60_000).toISOString() },
    waiting: 1,
  });
  const idle = createRuntimeDiagnostics({ now: () => now, buildQueue: () => ({ waiting: 0 }) });
  expect((await idle({})).buildQueue).toBeUndefined();
});

// A read scoped to one project must not reveal another project's repository.
it('names the holding build only to an unscoped read or a read for the same project', async () => {
  const read = createRuntimeDiagnostics({
    now: () => now,
    buildQueue: () => ({
      holder: { label: 'heey-global/verity', projectId: 'p-verity', since: now },
      waiting: 1,
    }),
  });
  expect((await read({ projectId: 'p-verity' })).buildQueue?.holder?.build).toBe(
    'heey-global/verity',
  );
  expect((await read({ projectId: 'p-k8s' })).buildQueue?.holder?.build).toBe('another project');
});

it('retains storage pinning reasons through the diagnostics schema', async () => {
  const storage = {
    accounting: 'Estimates overlap; unknown measurements are null.',
    // Lease sweeps and ledger pruning are only visible here; a schema that
    // dropped them would hide whether the host's snapshots are being freed.
    maintenance: {
      containerdLeases: {
        observedAt: '2026-12-19T12:00:00.000Z',
        state: 'complete' as const,
        leases: 576,
        unlabeled: 576,
        oldestUnlabeledAt: '2026-10-20T08:42:29.000Z',
        deleted: 576,
        snapshots: 1389,
        error: null,
        dryRun: false,
      },
      runnerFrames: {
        lastRunAt: '2026-12-19T12:00:00.000Z',
        lastDeletedRows: 40,
        lastPrunedTurns: 4,
        totalDeletedRows: 40,
        walkedToEnd: true,
        lastError: null,
      },
    },
    databaseBytes: null,
    nativeBuildkit: null,
    activeBuildkitBytes: null,
    worktrees: {
      observedAt: new Date(now).toISOString(),
      dependenciesRemoved: 0,
      worktreesRetired: 0,
      comparedDependencyBytes: 0,
      worktreeSampledBytes: null,
      dependencySampledBytes: null,
      usageComplete: false,
      dryRun: true,
      blockers: [],
      inventoryProofs: {
        visited: 1,
        truncated: false,
        groups: [
          {
            identity: 'a'.repeat(64),
            reason: 'unverified',
            count: 1,
            measured: 0,
            unknown: 1,
            sampledBytes: 0,
            linkedBytes: 4096,
          },
        ],
      },
    },
    lastGc: {
      observedAt: new Date(now).toISOString(),
      containersRemoved: ['old-sandbox'],
      imagesRemoved: 0,
      lowDisk: true,
      errors: 0,
      stoppedContainerPins: { images: 1, containers: 2, estimatedBytes: 100 },
      keptImageReasons: [{ imageId: image, containers: ['stopped-relay'] }],
    },
  };
  const result = await createRuntimeDiagnostics({
    ...fixture(),
    storageReclamation: async () => storage,
  })({});
  expect(result.storageReclamation).toEqual(storage);
});

it('keeps the cause and time of data volume checkpoint faults', () => {
  const dataVolume = {
    schedule: {
      mode: 'regular',
      reason: 'load-event-loop',
      nextAt: null,
      lastRun: null,
      eventLoop: {
        utilizationLimit: 0.6,
        p95LimitMs: 100,
        lastPause: { measuredAt: new Date(0).toISOString(), utilization: 0.62, p95Ms: 22 },
      },
    },
    checkpointIssue: 'invalid',
    checkpointProblem: { at: new Date(0).toISOString(), kind: 'root-changed', reason: 'device' },
    checkpointWrittenAt: new Date(0).toISOString(),
    complete: null,
    round: null,
  };
  const schema = runtimeDiagnosticSnapshotSchema.shape.storageReclamation.unwrap().shape.dataVolume;
  expect(schema.parse(dataVolume)).toEqual(dataVolume);
  expect(() =>
    schema.parse({
      ...dataVolume,
      checkpointProblem: { ...dataVolume.checkpointProblem, reason: '/x' },
    }),
  ).toThrow();
});

it('classifies structured severity and messages without scanning payloads', () => {
  for (const msg of ['verity: docker exec activity diagnostic', 'verity: session delete phase']) {
    expect(
      classifyRuntimeLog(
        JSON.stringify({
          level: 30,
          msg,
          failed: 1,
          outcome: 'failed',
          nested: { error: 'panic' },
        }),
      ),
    ).toBeUndefined();
  }
  for (const level of [40, 50, 'warn', 'error'])
    expect(classifyRuntimeLog(JSON.stringify({ level, message: 'connection lost' }))).toBe(
      'runtime_error',
    );
  expect(classifyRuntimeLog('{"level":50,"msg":"no space left on device"}')).toBe('disk_pressure');
  expect(classifyRuntimeLog('operation failed')).toBe('runtime_error');
});
