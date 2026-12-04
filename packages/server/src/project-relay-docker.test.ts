import { ProjectEgressLifecycle } from './project-egress-lifecycle.js';
import { describe, expect, it, vi } from 'vitest';

import {
  DockerError,
  type ContainerSpec,
  type DockerClient,
  type DockerContainerSummary,
} from './docker.js';
import { projectSocketBindingName } from './internal-listener.js';
import { ProjectRelayStartError } from './project-relay-lifecycle.js';
import {
  createDockerProjectRelayStarter,
  projectRelayContainerName,
  RELAY_HEAP_LIMIT_MIB,
  RELAY_MEMORY_BYTES,
} from './project-relay-docker.js';

const SANDBOX_USER = '00000000-0000-4000-8000-000000000001';

/** One `GET /containers/json` entry, narrowed to what the relay sweep reads. */
function summary(id: string, labels: Record<string, string>): DockerContainerSummary {
  return { id, imageId: 'sha256:img', names: [id], labels, created: 0 };
}

function harness(
  options: {
    containers?: DockerContainerSummary[];
    log?: { warn: (obj: unknown, msg?: string) => void };
    relayGid?: number;
    onRestartedInPlace?: (binding: typeof identity) => void;
    forgeProxyEnabled?: (projectId: string) => boolean;
    forgeAuthorities?: (projectId: string) => Promise<readonly string[]>;
  } = {},
) {
  const createContainer = vi.fn(async (spec: ContainerSpec) => {
    void spec;
    return { id: 'relay-cid', warnings: [] };
  });
  const startContainer = vi.fn(async () => {});
  const stopContainer = vi.fn(async (id: string) => void id);
  const removeContainer = vi.fn(async (id: string) => void id);
  const pullImage = vi.fn(async () => {});
  const docker = {
    createContainer,
    startContainer,
    stopContainer,
    removeContainer,
    pullImage,
    inspectContainer: vi.fn(),
    // Absent unless a case supplies state: the adapter must stay correct against
    // a client that predates the listing capability.
    ...(options.containers === undefined
      ? {}
      : { listContainers: vi.fn(async () => options.containers!) }),
  } satisfies DockerClient;
  const start = createDockerProjectRelayStarter({
    docker,
    forgeProxyEnabled: options.forgeProxyEnabled,
    forgeAuthorities: options.forgeAuthorities,
    onRestartedInPlace: options.onRestartedInPlace,
    ...(options.log === undefined ? {} : { log: options.log }),
    image: `ghcr.io/heey-global/verity/verity-project-relay@sha256:${'a'.repeat(64)}`,
    dataVolume: 'verity-data',
    dataVolumeRoot: '/srv/verity',
    brokerSocketRoot: '/srv/verity/broker',
    claudeSocketRoot: '/srv/verity/claude',
    codexSocketRoot: '/srv/verity/codex',
    socketOwnerUid: 1000,
    relayGid: options.relayGid ?? 65_532,
    sandboxNetwork: ({ projectId }) => `verity-proj-${projectId}`,
    validateSocketTree: () => true,
  });
  return {
    createContainer,
    docker,
    pullImage,
    removeContainer,
    start,
    startContainer,
    stopContainer,
  };
}

const identity = {
  projectId: 'p1',
  userId: SANDBOX_USER,
  projectDefault: true,
  containerGeneration: 'generation-1',
};
const context = {
  identity,
  brokerSocketPath: `/srv/verity/broker/${projectSocketBindingName(identity)}/broker.sock`,
  claudeSocketPath: `/srv/verity/claude/${projectSocketBindingName(identity)}/claude.sock`,
  codexSocketPath: `/srv/verity/codex/${projectSocketBindingName(identity)}/codex.sock`,
};

describe('Docker project relay adapter', () => {
  it('enables dynamic server-broker authority checks for a Forgejo relay', async () => {
    const h = harness({
      forgeProxyEnabled: () => true,
      forgeAuthorities: () => Promise.resolve(['forge.test:8443']),
    });
    await h.start(context);
    expect(h.createContainer.mock.calls[0]?.[0].env).toContain(
      'VERITY_FORGE_AUTHORITIES=["forge.test:8443"]',
    );
    expect(h.createContainer.mock.calls[0]?.[0].env).toContain(
      'VERITY_FORGE_AUTHORITY_MODE=broker',
    );
  });
  it('enables forge CONNECT only for explicitly selected projects', async () => {
    const selected = harness({
      forgeProxyEnabled: (projectId) => projectId === identity.projectId,
    });
    await selected.start(context);
    expect(selected.createContainer.mock.calls[0]?.[0].env).toContain('VERITY_FORGE_PROXY=github');
    const other = harness({ forgeProxyEnabled: () => false });
    await other.start(context);
    expect(other.createContainer.mock.calls[0]?.[0].env).not.toContain('VERITY_FORGE_PROXY=github');
  });
  it('creates one hardened, un-published relay on the project network', async () => {
    const h = harness();
    await h.start(context);
    expect(h.createContainer).toHaveBeenCalledWith({
      image: `ghcr.io/heey-global/verity/verity-project-relay@sha256:${'a'.repeat(64)}`,
      name: projectRelayContainerName(identity),
      network: 'verity-proj-p1',
      user: '65532:65532',
      restartPolicy: 'no',
      readOnlyRootfs: true,
      tmpfs: { '/tmp': 'rw,noexec,nosuid,nodev,size=1m' },
      // The capability-less relay binds the DNS port its gVisor Sandbox resolves through.
      sysctls: { 'net.ipv4.ip_unprivileged_port_start': '53' },
      capDrop: ['ALL'],
      securityOpt: ['no-new-privileges=true'],
      pidsLimit: 32,
      memoryBytes: 201_326_592,
      nanoCpus: 250_000_000,
      env: ['NODE_OPTIONS=--max-old-space-size=96'],
      labels: {
        'verity.component': 'project-relay',
        'verity.project-id': 'p1',
        'verity.container-generation': 'generation-1',
      },
      volumeMounts: [
        {
          volume: 'verity-data',
          target: '/run/verity-relay/broker',
          subpath: `broker/${projectSocketBindingName(identity)}`,
          readOnly: true,
        },
        {
          volume: 'verity-data',
          target: '/run/verity-relay/codex',
          subpath: `codex/${projectSocketBindingName(identity)}`,
          readOnly: true,
        },
        {
          volume: 'verity-data',
          target: '/run/verity-relay/claude',
          subpath: `claude/${projectSocketBindingName(identity)}`,
          readOnly: true,
        },
      ],
    });
    expect(h.startContainer).toHaveBeenCalledWith('relay-cid');
  });

  it('caps the V8 heap at half the container memory ceiling', async () => {
    // A cap near the container ceiling leaves no room for native allocations;
    // derive the margin from the actual spec so either setting cannot drift alone.
    const h = harness();
    await h.start(context);
    const spec = h.createContainer.mock.calls[0]![0];
    const nodeOptions = spec.env?.find((entry) => entry.startsWith('NODE_OPTIONS='));
    const heapMib = Number(/--max-old-space-size=(\d+)/.exec(nodeOptions ?? '')?.[1]);
    expect(heapMib).toBe(RELAY_HEAP_LIMIT_MIB);
    expect(spec.memoryBytes).toBe(RELAY_MEMORY_BYTES);
    expect(heapMib * 1024 * 1024).toBeLessThanOrEqual(spec.memoryBytes! / 2);
  });

  it('restarts an exited relay in place and leaves a running one alone', async () => {
    // The relay has no restart policy, so a crash (OOM kill at the ceiling) leaves
    // an exited container. The lifecycle asks the runtime it holds to put it back;
    // the alternative is recreating the sandbox, which kills the turn inside it.
    const warn = vi.fn();
    const onRestartedInPlace = vi.fn();
    const h = harness({ log: { warn }, onRestartedInPlace });
    const runtime = await h.start(context);
    h.startContainer.mockClear();
    expect(onRestartedInPlace).not.toHaveBeenCalled();

    vi.mocked(h.docker.inspectContainer).mockResolvedValueOnce({
      id: 'relay-cid',
      running: false,
      status: 'exited',
    });
    await runtime.ensureRunning!();
    expect(h.startContainer).toHaveBeenCalledWith('relay-cid');
    expect(h.createContainer).toHaveBeenCalledOnce();
    expect(onRestartedInPlace).toHaveBeenCalledExactlyOnceWith(identity);
    expect(h.startContainer).toHaveBeenCalledBefore(onRestartedInPlace);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: 'p1', relay: 'relay-cid', status: 'exited' }),
      expect.stringContaining('restarted in place'),
    );

    h.startContainer.mockClear();
    vi.mocked(h.docker.inspectContainer).mockResolvedValueOnce({ id: 'relay-cid', running: true });
    await runtime.ensureRunning!();
    expect(h.startContainer).not.toHaveBeenCalled();
    expect(onRestartedInPlace).toHaveBeenCalledOnce();

    h.docker.inspectContainer.mockResolvedValueOnce({ id: 'relay-cid', running: false });
    h.startContainer.mockRejectedValueOnce(new Error('Docker unavailable'));
    await expect(runtime.ensureRunning!()).rejects.toThrow('Docker unavailable');
    expect(onRestartedInPlace).toHaveBeenCalledOnce();
  });

  it('reports a removed relay as gone rather than starting whatever now holds its name', async () => {
    // "Gone" is the one answer that justifies an orphan verdict and a sandbox
    // recreate; it must reach the lifecycle as the adapter's not-found error.
    const h = harness();
    const runtime = await h.start(context);
    vi.mocked(h.docker.inspectContainer).mockRejectedValueOnce(
      new DockerError({ kind: 'container_not_found', id: 'relay-cid' }),
    );
    await expect(runtime.ensureRunning!()).rejects.toMatchObject({ kind: 'container_not_found' });
    expect(h.startContainer).toHaveBeenCalledOnce();
  });

  it('adopts a running generation without creating or restarting its container', async () => {
    const onRestartedInPlace = vi.fn();
    const h = harness({ onRestartedInPlace });
    vi.mocked(h.docker.inspectContainer).mockResolvedValueOnce({
      id: 'existing-relay',
      running: true,
      labels: {
        'verity.component': 'project-relay',
        'verity.project-id': 'p1',
        'verity.container-generation': 'generation-1',
      },
    });
    const runtime = await h.start({ ...context, resumeExisting: true });
    expect(runtime.onRestartedDuringAdoption).toBeUndefined();
    expect(onRestartedInPlace).not.toHaveBeenCalled();
    expect(h.createContainer).not.toHaveBeenCalled();
    expect(h.startContainer).not.toHaveBeenCalled();
  });

  it('quiesces without removing and resumes the exact retained generation', async () => {
    const onRestartedInPlace = vi.fn();
    const h = harness({ onRestartedInPlace });
    const runtime = await h.start(context);

    await runtime.quiesce();
    expect(h.stopContainer).toHaveBeenCalledWith('relay-cid');
    expect(h.removeContainer).not.toHaveBeenCalled();

    vi.mocked(h.docker.inspectContainer).mockResolvedValueOnce({
      id: 'relay-cid',
      running: false,
      labels: {
        'verity.component': 'project-relay',
        'verity.project-id': 'p1',
        'verity.container-generation': 'generation-1',
      },
    });
    const adopted = await h.start({ ...context, resumeExisting: true });
    expect(h.createContainer).toHaveBeenCalledOnce();
    expect(h.startContainer).toHaveBeenLastCalledWith('relay-cid');
    expect(onRestartedInPlace).not.toHaveBeenCalled();
    adopted.onRestartedDuringAdoption!();
    expect(onRestartedInPlace).toHaveBeenCalledExactlyOnceWith(identity);
  });

  it('runs the fixed relay uid with the configured socket group', async () => {
    const h = harness({ relayGid: 12_345 });
    await h.start(context);

    expect(h.createContainer).toHaveBeenCalledWith(
      expect.objectContaining({ user: '65532:12345' }),
    );
  });

  it('pulls the fixed image once when create reports image_not_found', async () => {
    const h = harness();
    h.createContainer
      .mockRejectedValueOnce(
        new DockerError({ kind: 'image_not_found', image: 'relay', message: 'missing' }),
      )
      .mockResolvedValueOnce({ id: 'relay-cid', warnings: [] });
    await h.start(context);
    expect(h.pullImage).toHaveBeenCalledOnce();
    expect(h.createContainer).toHaveBeenCalledTimes(2);
  });

  it('removes a created relay when start fails', async () => {
    const h = harness();
    h.startContainer.mockRejectedValueOnce(new Error('start failed'));
    await expect(h.start(context)).rejects.toThrow('start failed');
    expect(h.stopContainer).toHaveBeenCalledWith('relay-cid');
    expect(h.removeContainer).toHaveBeenCalledWith('relay-cid');
  });

  it('returns a retryable runtime when start rollback cannot remove the container', async () => {
    const h = harness();
    h.startContainer.mockRejectedValueOnce(new Error('start failed'));
    h.removeContainer.mockRejectedValueOnce(new Error('daemon busy'));
    let failure: unknown;
    try {
      await h.start(context);
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(ProjectRelayStartError);
    await (failure as ProjectRelayStartError).runtime.close();
    expect(h.removeContainer).toHaveBeenCalledTimes(2);
  });

  it('stops and force-removes the exact created container on close', async () => {
    const h = harness();
    const runtime = await h.start(context);
    await runtime.close();
    expect(h.stopContainer).toHaveBeenCalledWith('relay-cid');
    expect(h.removeContainer).toHaveBeenCalledWith('relay-cid');
  });

  it('waits for stop to finish before removing a relay', async () => {
    let finishStop: (() => void) | undefined;
    const h = harness();
    h.stopContainer.mockImplementation(
      () =>
        new Promise<undefined>((resolve) => {
          finishStop = () => resolve(undefined);
        }),
    );
    const runtime = await h.start(context);
    const closing = runtime.close();

    await vi.waitFor(() => expect(finishStop).toBeDefined());
    expect(h.removeContainer).not.toHaveBeenCalled();
    finishStop!();
    await closing;
    expect(h.removeContainer).toHaveBeenCalledWith('relay-cid');
  });

  it('removes this project’s earlier-generation relays once the new one is up', async () => {
    // What a control-plane restart leaves behind: `stop` could not retire the
    // previous process's relay, so the recreate must not simply run beside it.
    const h = harness({
      containers: [
        summary('relay-old', {
          'verity.component': 'project-relay',
          'verity.project-id': 'p1',
          'verity.container-generation': 'generation-0',
        }),
        summary('relay-other-project', {
          'verity.component': 'project-relay',
          'verity.project-id': 'p2',
          'verity.container-generation': 'generation-0',
        }),
        summary('relay-unstamped', {
          'verity.component': 'project-relay',
          'verity.project-id': 'p1',
        }),
        summary('relay-empty-generation', {
          'verity.component': 'project-relay',
          'verity.project-id': 'p1',
          'verity.container-generation': '',
        }),
        summary('sandbox-old', {
          'verity.project-id': 'p1',
          'verity.container-generation': 'generation-in-use',
        }),
        summary('relay-in-use', {
          'verity.component': 'project-relay',
          'verity.project-id': 'p1',
          'verity.container-generation': 'generation-in-use',
        }),
        {
          ...summary('relay-young', {
            'verity.component': 'project-relay',
            'verity.project-id': 'p1',
            'verity.container-generation': 'generation-concurrent',
          }),
          created: Math.floor(Date.now() / 1000),
        },
        summary('foreign', {}),
      ],
    });
    await h.start(context);

    expect(h.stopContainer.mock.calls.map(([id]) => id)).toEqual(['relay-old']);
    expect(h.removeContainer.mock.calls.map(([id]) => id)).toEqual(['relay-old']);
  });

  it('sweeps a relay left labelled with the pre-ADR-0013 component name', async () => {
    // The upgrade case. A relay minted before the rename carries the old label,
    // which used to put it on the sandbox side of `servedGenerations` — so it
    // vouched for its own generation and no sweep could ever reach it.
    const h = harness({
      containers: [
        summary('relay-legacy', {
          'verity.component': 'project-broker-relay',
          'verity.project-id': 'p1',
          'verity.container-generation': 'generation-0',
        }),
        summary('relay-legacy-other-project', {
          'verity.component': 'project-broker-relay',
          'verity.project-id': 'p2',
          'verity.container-generation': 'generation-0',
        }),
        summary('sandbox-still-served', {
          'verity.project-id': 'p1',
          'verity.container-generation': 'generation-in-use',
        }),
        summary('relay-legacy-in-use', {
          'verity.component': 'project-broker-relay',
          'verity.project-id': 'p1',
          'verity.container-generation': 'generation-in-use',
        }),
      ],
    });
    await h.start(context);

    expect(h.removeContainer.mock.calls.map(([id]) => id)).toEqual(['relay-legacy']);
  });

  it('never removes the relay it just started, and reports a sweep failure without failing', async () => {
    const warn = vi.fn();
    const h = harness({
      containers: [
        summary('relay-cid', {
          'verity.component': 'project-relay',
          'verity.project-id': 'p1',
          'verity.container-generation': 'generation-1',
        }),
        summary('relay-old', {
          'verity.component': 'project-relay',
          'verity.project-id': 'p1',
          'verity.container-generation': 'generation-0',
        }),
      ],
      log: { warn },
    });
    h.removeContainer.mockRejectedValueOnce(new Error('daemon busy'));

    // A cleanup failure must not turn a healthy start into a failed one.
    await expect(h.start(context)).resolves.toBeDefined();
    expect(h.removeContainer.mock.calls.map(([id]) => id)).toEqual(['relay-old']);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('is a no-op when the Docker client cannot list containers', async () => {
    const h = harness();
    await h.start(context);
    expect(h.removeContainer).not.toHaveBeenCalled();
  });

  it('refuses sockets outside the exact project-generation binding', async () => {
    const h = harness();
    await expect(
      h.start({ ...context, brokerSocketPath: '/tmp/foreign/broker.sock' }),
    ).rejects.toThrow('broker socket is not bound');
    const start = createDockerProjectRelayStarter({
      docker: h.docker,
      image: `relay@sha256:${'c'.repeat(64)}`,
      dataVolume: 'verity-data',
      dataVolumeRoot: '/srv/verity',
      brokerSocketRoot: '/srv/verity/broker',
      claudeSocketRoot: '/srv/verity/claude',
      socketOwnerUid: 1000,
      relayGid: 65_532,
      sandboxNetwork: () => 'network',
      validateSocketTree: () => true,
    });
    await expect(
      start({ ...context, claudeSocketPath: '/tmp/foreign/claude.sock' }),
    ).rejects.toThrow('Claude socket is not bound');
    expect(h.createContainer).not.toHaveBeenCalled();
  });

  it('refuses mutable images and untrusted or symlinked socket directories', async () => {
    const h = harness();
    const tagged = createDockerProjectRelayStarter({
      docker: h.docker,
      image: 'ghcr.io/heey-global/verity/verity-project-relay:latest',
      dataVolume: 'verity-data',
      dataVolumeRoot: '/srv/verity',
      brokerSocketRoot: '/srv/verity/broker',
      claudeSocketRoot: '/srv/verity/claude',
      socketOwnerUid: 1000,
      relayGid: 65_532,
      sandboxNetwork: () => 'network',
      validateSocketTree: () => true,
    });
    await expect(tagged(context)).rejects.toThrow('image must be digest-pinned');

    const untrusted = createDockerProjectRelayStarter({
      docker: h.docker,
      image: `relay@sha256:${'b'.repeat(64)}`,
      dataVolume: 'verity-data',
      dataVolumeRoot: '/srv/verity',
      brokerSocketRoot: '/srv/verity/broker',
      claudeSocketRoot: '/srv/verity/claude',
      socketOwnerUid: 1000,
      relayGid: 65_532,
      sandboxNetwork: () => 'network',
      validateSocketTree: () => false,
    });
    await expect(untrusted(context)).rejects.toThrow('directory is not trusted');
  });
});

it('routes new, running and stopped experimental relays through host acknowledgement', async () => {
  const onRestartedInPlace = vi.fn();
  const h = harness({ onRestartedInPlace });
  const egress = new ProjectEgressLifecycle(async () => {
    throw new Error('unexpected command');
  }, {});
  const prepare = vi.spyOn(egress, 'prepare').mockResolvedValue({
    projectId: identity.projectId,
    generation: identity.containerGeneration,
    networkId: 'a'.repeat(64),
    networkName: 'generation-network',
    bridge: 'vep0123456789ab',
  });
  const start = vi.spyOn(egress, 'start').mockResolvedValue(undefined);
  const retire = vi.spyOn(egress, 'retire').mockResolvedValue(undefined);
  const current = vi.spyOn(egress, 'current').mockResolvedValue(await egress.prepare(identity));
  prepare.mockClear();
  const runtime = await h.start({ ...context, egress });
  expect(h.createContainer.mock.calls[0]?.[0]).toMatchObject({
    network: 'generation-network',
    runtime: 'runsc-relay',
    pidsLimit: 64,
    memoryBytes: RELAY_MEMORY_BYTES,
    nanoCpus: 250_000_000,
    restartPolicy: 'no',
  });
  // Under the fence the relay answers names only from host-admitted direct grants.
  expect(h.createContainer.mock.calls[0]?.[0].env).toContain('VERITY_DNS_CONTROLLED=1');
  expect(start).toHaveBeenCalledWith(identity, 'relay', 'relay-cid');
  expect(h.startContainer).not.toHaveBeenCalled();
  for (const running of [true, false]) {
    h.docker.inspectContainer.mockResolvedValue({ id: 'relay-cid', running });
    await runtime.ensureRunning!();
  }
  expect(start).toHaveBeenCalledTimes(3);
  expect(onRestartedInPlace).toHaveBeenCalledExactlyOnceWith(identity);
  start.mockRejectedValueOnce(new Error('host unavailable'));
  await expect(runtime.ensureRunning!()).rejects.toThrow('host unavailable');
  expect(onRestartedInPlace).toHaveBeenCalledOnce();
  expect(h.startContainer).not.toHaveBeenCalled();
  await runtime.quiesce();
  expect(prepare).toHaveBeenCalledTimes(2);
  await runtime.close();
  expect(retire).toHaveBeenCalledWith(identity);
  current.mockRejectedValueOnce(new Error('host unavailable'));
  h.stopContainer.mockClear();
  h.removeContainer.mockClear();
  await runtime.close();
  expect(h.stopContainer).toHaveBeenCalledWith('relay-cid');
  expect(h.removeContainer).toHaveBeenCalledWith('relay-cid');
});
it('does not create an experimental relay without the host fence', async () => {
  const h = harness();
  const egress = new ProjectEgressLifecycle(async () => {
    throw new Error('host unavailable');
  }, {});
  await expect(h.start({ ...context, egress })).rejects.toThrow('host unavailable');
  expect(h.createContainer).not.toHaveBeenCalled();
  expect(h.startContainer).not.toHaveBeenCalled();
});
