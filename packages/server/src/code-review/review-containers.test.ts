import { describe, expect, it } from 'vitest';
import type { ContainerSpec } from '../docker.js';
import {
  exportSpec,
  reviewerSpec,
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
  baseSha: 'b'.repeat(40),
  headSha: 'a'.repeat(40),
  policySha: 'c'.repeat(40),
  relayContainer: 'verity-relay-p1',
  egress: {
    binds: ['/secrets/egress_ca.crt:/run/verity/egress-ca.crt:ro'],
    env: ['VERITY_CLAUDE_CONNECTOR_PORT=7443', 'VERITY_RUNNER_RUNTIME_UID=1101'],
  },
  knowledgeBind: '/data/knowledge/p1/insights:/knowledge:ro',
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

function fakeDocker(outputs: { exporter: unknown; reviewer?: unknown; failReviewer?: boolean }) {
  const created: ContainerSpec[] = [];
  const calls: string[] = [];
  const docker: ReviewDocker = {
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
    containerLogs: async (id) =>
      result(id.includes('export') ? outputs.exporter : outputs.reviewer),
    removeContainer: async (id) => void calls.push(`remove ${id}`),
    ensureVolume: async (name) => {
      calls.push(`volume ${name}`);
      return { mountpoint: undefined };
    },
    removeVolume: async (name) => void calls.push(`remove-volume ${name}`),
    ensureNetwork: async (name, opts) =>
      void calls.push(`network ${name}${opts?.internal ? ' internal' : ''}`),
    inspectNetwork: async (name) =>
      calls.some((call) => call.startsWith(`network ${name}`))
        ? ({
            Id: 'f'.repeat(64),
            Name: name,
            Containers: {},
            Labels: { 'verity.code-review': input.reviewId },
          } as never)
        : undefined,
    removeNetwork: async (id) => void calls.push(`remove-network ${id}`),
    connectNetwork: async (network, container) =>
      void calls.push(`connect ${network} ${container}`),
    disconnectNetwork: async (network, container) =>
      void calls.push(`disconnect ${network} ${container}`),
  };
  return { docker, created, calls };
}

const clean = { ok: true, scan: 0, secretFindings: [], diffBytes: 1200 };

describe('review container specs', () => {
  it('exports without network, with the clone read-only and no egress', () => {
    const spec = exportSpec(input);
    expect(spec.network).toBe('none');
    expect(spec.volumeMounts?.map((mount) => mount.target)).toEqual(['/out', '/scratch']);
    expect(spec.binds).toEqual(['/data/workspaces/p1:/work:ro']);
    expect(spec.env).toBeUndefined();
    expect(spec.capDrop).toEqual(['ALL']);
    expect(spec.capAdd).toBeUndefined();
    expect(spec.user).toBe('0:0');
    expect(spec.command).toContain('c'.repeat(40));
    expect(spec.readOnlyRootfs).toBe(true);
    expect(spec.securityOpt).toContain('no-new-privileges=true');
  });

  it('gives the reviewer no clone, no Docker and a network of its own', () => {
    const spec = reviewerSpec(input);
    const mounts = [...(spec.binds ?? []), ...(spec.volumeMounts ?? []).map((m) => m.target)];
    // The clone holds every session's worktree: the reviewer sees only the export.
    expect(mounts.some((mount) => mount.includes('/data/workspaces') || mount === '/work')).toBe(
      false,
    );
    expect(mounts.some((mount) => mount.includes('docker.sock'))).toBe(false);
    expect(spec.volumeMounts).toEqual([
      { volume: expect.stringMatching(/^verity-review-/), target: '/review', readOnly: true },
    ]);
    // The export's private object copy stays out of the reviewer's reach.
    expect(JSON.stringify(spec.volumeMounts)).not.toContain('scratch');
    expect(spec.binds).toContain('/data/knowledge/p1/insights:/knowledge:ro');
    expect(spec.network).toMatch(/^verity-review-/);
    expect(spec.network).not.toBe('none');
    expect(spec.capAdd).not.toContain('DAC_OVERRIDE');
    expect(spec.securityOpt).toContain('no-new-privileges=true');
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

describe('runReviewContainers', () => {
  it('reviews in its own network that only the relay joins, then removes everything', async () => {
    const reviewer = { ok: true, findings: [], model: 'opus' };
    const { docker, calls } = fakeDocker({ exporter: clean, reviewer });
    await expect(runReviewContainers(docker, input)).resolves.toEqual({
      exported: clean,
      reviewed: reviewer,
    });
    const created = calls.find((call) => call.startsWith('network '))!;
    // No route out: the relay is the only way to anything.
    expect(created.endsWith(' internal')).toBe(true);
    const network = created.slice('network '.length, -' internal'.length);
    expect(calls).toContain(`connect ${network} verity-relay-p1`);
    expect(calls.filter((call) => call.startsWith('connect '))).toHaveLength(1);
    expect(calls).toContain(`disconnect ${network} verity-relay-p1`);
    expect(calls).toContain(`remove-network ${'f'.repeat(64)}`);
    expect(calls.some((call) => call.startsWith('remove-volume '))).toBe(true);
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
    expect(calls.some((call) => call.startsWith('connect '))).toBe(false);
  });

  it('cleans up when the reviewer fails', async () => {
    const { docker, calls } = fakeDocker({ exporter: clean, failReviewer: true });
    await expect(runReviewContainers(docker, input)).rejects.toThrow('start failed');
    expect(calls.some((call) => call.startsWith('disconnect '))).toBe(true);
    expect(calls.some((call) => call.startsWith('remove-network '))).toBe(true);
    expect(calls.some((call) => call.startsWith('remove-volume '))).toBe(true);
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
