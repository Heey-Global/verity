import { describe, expect, it } from 'vitest';
import type { ContainerSpec } from '../docker.js';
import {
  exportSpec,
  forwarderSpec,
  removeReviewResources,
  reviewerSpec,
  withGatewayDetail,
  runReviewContainers,
  type ReviewContainersInput,
  type ReviewDocker,
} from './review-containers.js';

const input: ReviewContainersInput = {
  reviewId: '0f8e3c1a-2b4d-4e6f-8a9b-0c1d2e3f4a5b',
  projectId: 'p1',
  base: { image: 'sandbox@sha256:abc', runtime: 'runsc', memoryBytes: 2 ** 31, securityOpt: [] },
  clone: { kind: 'bind', hostRoot: '/data/workspaces/p1' },
  worktree: '/work/.verity-sessions/s1',
  seedHostDir: '/srv/verity/agent-seed/.current',
  baseSha: 'b'.repeat(40),
  headSha: 'a'.repeat(40),
  policySha: 'c'.repeat(40),
  gateway: {
    relayHost: 'verity-relay-p1',
    relay: { runtime: 'runsc-relay', user: '65532:65532' },
    sockets: [
      {
        kind: 'claude',
        source: { kind: 'volume', volume: 'verity-data', subpath: 'relay/claude/p1-g1' },
      },
      { kind: 'codex', source: { kind: 'bind', hostDir: '/srv/relay/codex/p1-g1' } },
    ],
  },
  egress: {
    env: [
      'VERITY_CLAUDE_CONNECTOR_PORT=7443',
      'VERITY_RUNNER_RUNTIME_UID=1101',
      'VERITY_CLAUDE_EGRESS_URL=https://verity-relay-p1:8443',
      'VERITY_CLAUDE_EGRESS_CA=/run/verity/claude-egress/ca.crt',
    ],
    mounts: [
      {
        source: { kind: 'bind', hostDir: '/secrets/egress_ca.crt' },
        target: '/run/verity/claude-egress/ca.crt',
      },
    ],
  },
  knowledge: [
    {
      source: { kind: 'volume', volume: 'verity-data', subpath: 'knowledge/p1/insights' },
      target: '/knowledge/insights',
    },
  ],
  reviewerEnv: ['VERITY_SESSION_BACKEND=claude'],
  timeoutMs: 60_000,
};

/** The worker's output: progress lines, then the result in numbered base64 parts. */
const result = (value: unknown, partSize = 8000) => {
  const encoded = Buffer.from(JSON.stringify(value)).toString('base64');
  const total = Math.max(1, Math.ceil(encoded.length / partSize));
  const parts = Array.from(
    { length: total },
    (_, i) =>
      `2026-12-20T10:00:0${String(i % 10)}Z VERITY_REVIEW_RESULT ${String(i + 1)}/${String(total)} ${encoded.slice(i * partSize, (i + 1) * partSize)}`,
  );
  return `2026-12-20T10:00:00Z some progress\n${parts.join('\n')}\n`;
};

const RELAY_ADDRESS = '172.30.0.2';
const NETWORK_ID = 'e'.repeat(64);

function fakeDocker(outputs: {
  exporter: unknown;
  reviewer?: unknown;
  failReviewer?: boolean;
  relayLogs?: string;
}) {
  const created: ContainerSpec[] = [];
  const calls: string[] = [];
  const networks = new Map<string, Record<string, string>>();
  const docker: ReviewDocker = {
    inspectContainer: async (id) => ({
      id,
      running: true,
      networks: {
        [created.find((spec) => spec.name === id)?.network ?? '']: { ipAddress: RELAY_ADDRESS },
      },
    }),
    createReviewNetwork: async (name, labels) => {
      calls.push(`network ${name}`);
      networks.set(name, labels);
      return { id: NETWORK_ID };
    },
    inspectNetwork: async (name) => {
      const labels = networks.get(name);
      return labels
        ? {
            Id: NETWORK_ID,
            Name: name,
            Driver: 'bridge',
            Labels: labels,
            Options: {},
            Containers: {},
          }
        : undefined;
    },
    removeNetwork: async (id) => {
      calls.push(`remove-network ${id}`);
      networks.clear();
    },
    createContainer: async (spec) => {
      created.push(spec);
      calls.push(`create ${spec.name}`);
      return { id: spec.name } as never;
    },
    startContainer: async (id) => {
      calls.push(`start ${id}`);
      if (outputs.failReviewer && !id.includes('export')) throw new Error('start failed');
    },
    waitContainer: async () => 0,
    // The real client refuses more than 1000 lines and keeps 64 KiB unless asked
    // for more: a review asking past either never read its own result.
    containerLogs: async (id, tail, _window, maxBytes) => {
      if (id.includes('relay')) return outputs.relayLogs ?? '';
      if (tail > 1000) throw new TypeError('container log tail must be between 1 and 1000');
      if ((maxBytes ?? 0) < 4 * 1024 * 1024) throw new Error('a large result would be cut off');
      return result(id.includes('export') ? outputs.exporter : outputs.reviewer);
    },
    removeContainer: async (id) => void calls.push(`remove ${id}`),
    ensureVolume: async (name) => {
      calls.push(`volume ${name}`);
      return { mountpoint: undefined };
    },
    removeVolume: async (name) => void calls.push(`remove-volume ${name}`),
  };
  return { docker, created, calls, networks };
}

const clean = { ok: true, scan: 0, secretFindings: [], diffBytes: 1200 };

describe('review container specs', () => {
  it('exports without network, with the clone read-only and no egress', () => {
    const spec = exportSpec(input);
    expect(spec.network).toBe('none');
    expect(spec.volumeMounts?.map((mount) => mount.target)).toEqual(['/out', '/scratch']);
    expect(spec.binds).toEqual([
      '/data/workspaces/p1:/work:ro',
      '/srv/verity/agent-seed/.current:/opt/agent-seed:ro',
    ]);
    expect(spec.env).toBeUndefined();
    expect(spec.capDrop).toEqual(['ALL']);
    // It reads the clone as the clone's owner; nothing bypasses file permissions.
    expect(spec.capAdd).toEqual(['SETUID', 'SETGID', 'CHOWN']);
    expect(spec.user).toBe('0:0');
    expect(spec.command).toContain('c'.repeat(40));
    expect(spec.readOnlyRootfs).toBe(true);
    expect(spec.securityOpt).toContain('no-new-privileges=true');
  });

  it('gives the reviewer no clone, no Docker, no gateway socket and only the review network', () => {
    const spec = reviewerSpec(input, RELAY_ADDRESS);
    const mounts = [...(spec.binds ?? []), ...(spec.volumeMounts ?? []).map((m) => m.target)];
    // The clone holds every session's worktree: the reviewer sees only the export.
    expect(mounts.some((mount) => mount.includes('/data/workspaces') || mount === '/work')).toBe(
      false,
    );
    expect(mounts.some((mount) => mount.includes('docker.sock'))).toBe(false);
    // gVisor lets the reviewer create host sockets, never open one: a mounted
    // gateway socket would only fail every model request with ECONNREFUSED.
    expect(JSON.stringify(spec)).not.toContain('relay/claude');
    expect(JSON.stringify(spec)).not.toContain('/run/verity-egress');
    expect(spec.volumeMounts).toEqual([
      { volume: expect.stringMatching(/^verity-review-/), target: '/review', readOnly: true },
      {
        volume: 'verity-data',
        subpath: 'knowledge/p1/insights',
        target: '/knowledge/insights',
        readOnly: true,
      },
    ]);
    expect(spec.binds).toContain('/secrets/egress_ca.crt:/run/verity/claude-egress/ca.crt:ro');
    // The export's private object copy stays out of the reviewer's reach.
    expect(JSON.stringify(spec.volumeMounts)).not.toContain('scratch');
    // The sandbox's runtime, on the review's own network; the relay's name
    // resolves to the review's relay there.
    expect(spec.runtime).toBe('runsc');
    expect(spec.network).toBe(forwarderSpec(input).network);
    expect(spec.network).toMatch(/^verity-review-net-/u);
    expect(spec.extraHosts).toEqual([`verity-relay-p1:${RELAY_ADDRESS}`]);
    expect(spec.env).toContain('VERITY_REVIEW_GATEWAY_SOCKETS=claude,codex');
    expect(spec.env?.some((entry) => entry.startsWith('VERITY_REVIEW_GATEWAY_GID='))).toBe(false);
    expect(spec.capAdd).not.toContain('DAC_OVERRIDE');
    expect(spec.securityOpt).toContain('no-new-privileges=true');
  });

  it('refuses a relay address that is not an IP address', () => {
    for (const address of ['', 'relay', '1.2.3.4 evil:5.6.7.8'])
      expect(() => reviewerSpec(input, address)).toThrow('relay address');
  });

  it("runs the review's relay like the project relay, with the sockets and nothing else", () => {
    const spec = forwarderSpec(input);
    expect(spec.runtime).toBe('runsc-relay');
    expect(spec.user).toBe('65532:65532');
    expect(spec.capDrop).toEqual(['ALL']);
    expect(spec.capAdd).toBeUndefined();
    expect(spec.securityOpt).toEqual(['no-new-privileges=true']);
    expect(spec.readOnlyRootfs).toBe(true);
    // Without a capability, a relay port below 1024 binds only with this.
    expect(spec.sysctls).toEqual({ 'net.ipv4.ip_unprivileged_port_start': '53' });
    expect(spec.command).toEqual(['forward']);
    expect(spec.volumeMounts).toEqual([
      {
        volume: 'verity-data',
        subpath: 'relay/claude/p1-g1',
        target: '/run/verity-egress/claude',
        readOnly: true,
      },
    ]);
    expect(spec.binds).toEqual([
      '/srv/verity/agent-seed/.current:/opt/agent-seed:ro',
      '/srv/relay/codex/p1-g1:/run/verity-egress/codex:ro',
    ]);
    // Its ports, and not the connector's key, CA or Runner identity.
    expect(spec.env).toEqual([
      'VERITY_CLAUDE_EGRESS_URL=https://verity-relay-p1:8443',
      'VERITY_REVIEW_GATEWAY_SOCKETS=claude,codex',
    ]);
    expect(JSON.stringify(spec)).not.toMatch(/knowledge|claude-egress|\/work|\/review/u);
  });

  it("keeps Docker's default runtime where the project relay has it, and refuses root", () => {
    const relay = { user: '65532:65532' };
    expect(
      forwarderSpec({ ...input, gateway: { ...input.gateway, relay } }).runtime,
    ).toBeUndefined();
    for (const user of ['0:65532', '65532:0', 'root', '65532'])
      expect(() =>
        forwarderSpec({ ...input, gateway: { ...input.gateway, relay: { user } } }),
      ).toThrow('relay identity');
  });
});

describe('the worker both steps run', () => {
  // A sandbox started before an update keeps its image: the worker, secret scan
  // and prompt come from this Server's seed, not from that image.
  it.each([
    ['export', exportSpec(input)],
    [
      'export from a volume clone',
      exportSpec({
        ...input,
        clone: { kind: 'volume', volume: 'verity-data', subpath: 'workspaces/p1' },
      }),
    ],
    ['review', reviewerSpec(input, RELAY_ADDRESS)],
    ['forward', forwarderSpec(input)],
  ])("runs the %s step from the Server's agent-seed", (_step, spec) => {
    expect(spec.entrypoint).toEqual(['/opt/agent-seed/bin/verity-review-worker']);
    expect(spec.binds).toContain('/srv/verity/agent-seed/.current:/opt/agent-seed:ro');
    expect(spec.image).toBe('sandbox@sha256:abc');
  });

  it('refuses a seed path Docker would read as more than a path', () => {
    for (const seedHostDir of ['agent-seed', '/srv/seed:/work', ''])
      expect(() => exportSpec({ ...input, seedHostDir })).toThrow('Invalid agent-seed path');
  });
});

describe('withGatewayDetail', () => {
  const logs = 'Traceback (most recent call last):\nEACCES\nENOENT\n';
  it.each([
    [
      'the reviewer did not finish (exit 1; egress: connector X/Y): out',
      'the reviewer did not finish (exit 1; egress: gateway socket ENOENT, connector X/Y): out',
    ],
    [
      'the reviewer did not finish (exit 1): out',
      'the reviewer did not finish (exit 1; egress: gateway socket ENOENT): out',
    ],
    ['the reviewer timed out', 'the reviewer timed out (egress: gateway socket ENOENT)'],
    [
      'the reviewer timed out (egress: connector X)',
      'the reviewer timed out (egress: gateway socket ENOENT, connector X)',
    ],
    ['no egress connector port', 'egress: gateway socket ENOENT; no egress connector port'],
  ])('puts the last errno into %s', (error, expected) => {
    expect(withGatewayDetail(error, logs)).toBe(expected);
  });

  it('names why the relay stopped, before its last socket error', () => {
    expect(
      withGatewayDetail(
        'the reviewer did not finish (exit 1)',
        "ECONNREFUSED\nVERITY_REVIEW_RELAY listen-EACCES\nVERITY_REVIEW_RELAY see 'x'\n",
      ),
    ).toBe(
      'the reviewer did not finish (exit 1; egress: relay listen-EACCES, gateway socket ECONNREFUSED)',
    );
  });

  it("matches only the worker's own prefix, never the reviewer's output", () => {
    expect(
      withGatewayDetail('the reviewer did not finish (exit 1): proxy said egress: denied', logs),
    ).toBe(
      'the reviewer did not finish (exit 1; egress: gateway socket ENOENT): proxy said egress: denied',
    );
  });

  it('takes nothing but errno names from the relay', () => {
    expect(withGatewayDetail('x', 'ECONNREFUSED because\nE\u001b[31m\n')).toBe('x');
  });
});

describe('parseWorkerResult', () => {
  it('reassembles a result Docker split into parts, and ignores a partial earlier one', async () => {
    const { parseWorkerResult } = await import('./review-containers.js');
    const { z } = await import('zod');
    const big = { text: 'x'.repeat(50_000) };
    const partial = result({ text: 'old' }, 4).split('\n').slice(0, 2).join('\n');
    expect(
      parseWorkerResult(`${partial}\n${result(big, 8000)}`, z.object({ text: z.string() })),
    ).toEqual(big);
    expect(() => parseWorkerResult(partial, z.object({ text: z.string() }))).toThrow(
      'no complete result',
    );
  });
});

describe('the Docker client reading a result', () => {
  it('returns a log far past 64 KiB whole when the review asks for more bytes', async () => {
    const { createDockerClient } = await import('../docker.js');
    const { parseWorkerResult } = await import('./review-containers.js');
    const { z } = await import('zod');
    // 200 findings near the worker's clamps: about 1.6 MB of JSON.
    const big = { findings: Array.from({ length: 200 }, () => 'y'.repeat(8000)) };
    const body = result(big);
    const docker = createDockerClient({
      baseUrl: 'http://127.0.0.1:9234/v1.41',
      fetch: async () => ({
        ok: true,
        status: 200,
        json: async () => ({}),
        text: async () => body,
      }),
    });
    const logs = await docker.containerLogs!('review', 1000, undefined, 8 * 1024 * 1024);
    expect(parseWorkerResult(logs, z.object({ findings: z.array(z.string()) }))).toEqual(big);
  });
});

describe('runReviewContainers', () => {
  it("reviews through the review's relay, then removes containers, network and volumes", async () => {
    const reviewer = { ok: true, findings: [], model: 'opus' };
    const { docker, calls, created, networks } = fakeDocker({ exporter: clean, reviewer });
    await expect(runReviewContainers(docker, input)).resolves.toEqual({
      exported: clean,
      reviewed: reviewer,
    });
    expect(created.map((spec) => spec.command?.[0])).toEqual(['export', 'forward', 'review']);
    // The relay's network is internal and the review's own.
    expect(calls.indexOf(`network ${created[1]!.network!}`)).toBeLessThan(
      calls.indexOf(`create ${created[1]!.name}`),
    );
    expect(created[2]!.extraHosts).toEqual([`verity-relay-p1:${RELAY_ADDRESS}`]);
    // Docker keeps a network that still has an endpoint: containers go first.
    const removedNetwork = calls.indexOf(`remove-network ${NETWORK_ID}`);
    expect(removedNetwork).toBeGreaterThan(calls.indexOf(`remove ${created[1]!.name}`));
    expect(removedNetwork).toBeGreaterThan(calls.indexOf(`remove ${created[2]!.name}`));
    expect(networks.size).toBe(0);
    expect(calls.filter((call) => call.startsWith('remove-volume ')).length).toBeGreaterThanOrEqual(
      2,
    );
  });

  it("adds the relay's failed socket connect to the reviewer's failure", async () => {
    const reviewer = {
      ok: false,
      error:
        'the reviewer did not finish (exit 1; egress: connector Error/ECONNRESET): API Error: 502',
    };
    const { docker } = fakeDocker({
      exporter: clean,
      reviewer,
      relayLogs: '2026-12-22T15:14:03Z ECONNREFUSED\n2026-12-22T15:14:04Z Traceback (x)\n',
    });
    await expect(runReviewContainers(docker, input)).resolves.toMatchObject({
      reviewed: {
        ok: false,
        error:
          'the reviewer did not finish (exit 1; egress: gateway socket ECONNREFUSED, connector Error/ECONNRESET): API Error: 502',
      },
    });
  });

  it('removes no network that is not this review’s', async () => {
    const { docker, networks, calls } = fakeDocker({ exporter: clean });
    networks.set(forwarderSpec(input).network!, { 'verity.component': 'project-network' });
    await removeReviewResources(docker, input.reviewId);
    expect(calls.some((call) => call.startsWith('remove-network'))).toBe(false);
  });

  it('rejects a relay name that would not be a host name', () => {
    expect(() =>
      reviewerSpec(
        { ...input, gateway: { ...input.gateway, relayHost: 'relay:1.2.3.4' } },
        RELAY_ADDRESS,
      ),
    ).toThrow('relay host');
  });

  it('starts no reviewer when the secret scan matched', async () => {
    const found = {
      ok: true,
      scan: 1,
      secretFindings: [{ rule: 'github-pat', file: '.env', line: 1, commit: 'a'.repeat(40) }],
      diffBytes: 10,
    };
    const { docker, created, calls } = fakeDocker({ exporter: found });
    await expect(runReviewContainers(docker, input)).resolves.toEqual({ exported: found });
    expect(created).toHaveLength(1);
    expect(calls.some((call) => call.startsWith('network '))).toBe(false);
    expect(calls.some((call) => call.includes('verity-review-0f8e'))).toBe(true);
  });

  it('cleans up when the reviewer fails', async () => {
    const { docker, calls } = fakeDocker({ exporter: clean, failReviewer: true });
    await expect(runReviewContainers(docker, input)).rejects.toThrow('start failed');
    expect(calls.filter((call) => call.startsWith('remove verity-review-'))).not.toHaveLength(0);
    expect(calls).toContain(`remove-network ${NETWORK_ID}`);
    expect(calls.some((call) => call.startsWith('remove-volume '))).toBe(true);
  });

  it("starts no reviewer when the review's relay has no address, and says why", async () => {
    const { docker, created, calls } = fakeDocker({
      exporter: clean,
      relayLogs: '2026-12-22T15:14:03Z VERITY_REVIEW_RELAY no-claude-socket\n',
    });
    docker.inspectContainer = async (id) => ({ id, running: false });
    await expect(runReviewContainers(docker, input)).rejects.toThrow(
      "The review's relay did not start (no-claude-socket)",
    );
    expect(created.map((spec) => spec.command?.[0])).toEqual(['export', 'forward']);
    expect(calls).toContain(`remove-network ${NETWORK_ID}`);
  });

  it('takes no answer from a worker that died midway', async () => {
    const { docker } = fakeDocker({ exporter: clean });
    // A complete result earlier in the output does not count when the step failed.
    docker.waitContainer = async () => 1;
    await expect(runReviewContainers(docker, input)).rejects.toThrow('exited with 1');
  });

  it('rejects a result the worker did not produce in its own shape', async () => {
    const { docker } = fakeDocker({
      exporter: clean,
      reviewer: { ok: true, findings: [{ severity: 'CRITICAL', text: 'x' }], model: null },
    });
    await expect(runReviewContainers(docker, input)).rejects.toThrow();
  });
});
