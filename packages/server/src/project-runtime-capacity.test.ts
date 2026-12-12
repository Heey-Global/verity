import { describe, expect, it, vi } from 'vitest';
import type { ProjectRecord } from '@verity/store';
import { DockerProjectRuntime, type RuntimeRunner } from './project-runtime.js';

const project = { id: 'project-one', containerName: 'sandbox-person' } as ProjectRecord;
const input = {
  userId: 'user-one',
  generation: 'generation-one',
  action: 'create' as const,
  operationId: 'f58431a8-fcce-4d63-a401-3583c98a55d1',
};
const containerId = 'a'.repeat(64);
const reply = {
  ok: true,
  capacityLeaseVersion: 1,
  operationId: input.operationId,
  generation: input.generation,
  state: 'idle',
  path: `/run/verity-capacity-leases/${input.operationId}.lock`,
  identity: { device: '1', inode: '123' },
};
const inspect = (generation = input.generation, running = true, projectId = project.id) =>
  [containerId, running, projectId, generation].map((item) => JSON.stringify(item)).join('\n');

describe('immutable sandbox capacity lease bridge', () => {
  it('pins the authoritative project and generation before executing by immutable container id', async () => {
    const runner = vi
      .fn<RuntimeRunner>()
      .mockResolvedValueOnce({ stdout: inspect(), stderr: '' })
      .mockResolvedValueOnce({ stdout: JSON.stringify(reply), stderr: '' });
    const runtime = new DockerProjectRuntime({ runner });
    expect(await runtime.capacityLease(project, input)).toEqual(reply);
    expect(runner.mock.calls[0]?.[1]).toEqual([
      'inspect',
      '--format',
      expect.any(String),
      project.containerName,
    ]);
    expect(runner.mock.calls[1]?.[1]).toEqual([
      'exec',
      '-i',
      '--user',
      '0',
      containerId,
      'node',
      '-e',
      expect.any(String),
    ]);
    expect(JSON.parse(runner.mock.calls[1]?.[2]?.stdin ?? '')).toEqual({
      protocolVersion: 1,
      kind: 'capacity-lease',
      action: 'create',
      generation: input.generation,
      operationId: input.operationId,
    });
  });

  it.each([
    inspect('replaced'),
    inspect(input.generation, false),
    inspect(input.generation, true, 'foreign'),
    '',
  ])('fails closed for unproven container evidence %s', async (stdout) => {
    const runner = vi.fn<RuntimeRunner>().mockResolvedValue({ stdout, stderr: '' });
    expect((await new DockerProjectRuntime({ runner }).capacityLease(project, input)).state).toBe(
      'unknown',
    );
    expect(runner).toHaveBeenCalledTimes(1);
  });

  it.each([
    { ...reply, generation: 'foreign' },
    { ...reply, identity: undefined },
    { ...reply, path: '/tmp/foreign.lock' },
    { ...reply, state: 'absent' },
  ])('refuses unbound broker responses', async (response) => {
    const runner = vi
      .fn<RuntimeRunner>()
      .mockResolvedValueOnce({ stdout: inspect(), stderr: '' })
      .mockResolvedValueOnce({ stdout: JSON.stringify(response), stderr: '' });
    expect((await new DockerProjectRuntime({ runner }).capacityLease(project, input)).state).toBe(
      'unknown',
    );
  });
});

describe('host evidence that a capacity lease generation ended', () => {
  const leaseCreatedAt = new Date('2026-12-01T10:00:00Z');
  const owner = { projectId: project.id, generation: input.generation, leaseCreatedAt };
  const state = (running: boolean, startedAt: string, generation = input.generation) =>
    [running, startedAt, project.id, generation].map((item) => JSON.stringify(item)).join('\n');
  const ended = (runner: RuntimeRunner) =>
    new DockerProjectRuntime({ runner }).capacityOwnerEnded(owner);

  // An empty inventory only proves the end when it queries exactly the labels the
  // lease bridge matched before the lease could start; renaming one side would
  // silently release every live reservation.
  it('queries the same labels the lease bridge matched before the lease started', async () => {
    const bridge = vi.fn<RuntimeRunner>().mockResolvedValue({ stdout: '', stderr: '' });
    await new DockerProjectRuntime({ runner: bridge }).capacityLease(project, input);
    const format = String(bridge.mock.calls[0]?.[1]?.[2]);
    const [projectLabel, generationLabel] = [...format.matchAll(/\.Config\.Labels "([^"]+)"/g)].map(
      (match) => match[1],
    );
    const runner = vi.fn<RuntimeRunner>().mockResolvedValue({ stdout: '', stderr: '' });
    expect(await ended(runner)).toBe(true);
    expect(runner.mock.calls[0]?.[1]).toEqual(
      expect.arrayContaining([
        '--all',
        `label=${projectLabel}=${project.id}`,
        `label=${generationLabel}=${input.generation}`,
      ]),
    );
  });

  it.each([
    ['stopped', state(false, '2026-12-01T09:00:00Z'), true],
    ['restarted after the lease', state(true, '2026-12-01T11:00:00Z'), true],
    ['still running since before the lease', state(true, '2026-12-01T09:00:00Z'), false],
    ['started within the clock margin', state(true, '2026-12-01T10:00:30Z'), false],
    ['labelled for another generation', state(false, '2026-12-01T09:00:00Z', 'other'), false],
    ['unparseable', 'garbage', false],
  ])('treats a container that is %s accordingly', async (_name, stdout, expected) => {
    const runner = vi
      .fn<RuntimeRunner>()
      .mockResolvedValueOnce({ stdout: `${containerId}\n`, stderr: '' })
      .mockResolvedValueOnce({ stdout, stderr: '' })
      .mockResolvedValueOnce({ stdout: JSON.stringify(new Date().toISOString()), stderr: '' });
    expect(await ended(runner)).toBe(expected);
  });

  // Without the measured offset, a daemon two hours ahead makes a container that
  // started before the lease look restarted, releasing a live writer's allowance.
  it('corrects the container start by the measured daemon clock offset', async () => {
    const ahead = 2 * 60 * 60_000;
    const runner = vi
      .fn<RuntimeRunner>()
      .mockResolvedValueOnce({ stdout: `${containerId}\n`, stderr: '' })
      .mockResolvedValueOnce({ stdout: state(true, '2026-12-01T11:00:00Z'), stderr: '' })
      .mockResolvedValueOnce({
        stdout: JSON.stringify(new Date(Date.now() + ahead).toISOString()),
        stderr: '',
      });
    expect(await ended(runner)).toBe(false);
    expect(runner.mock.calls[2]?.[1]?.[0]).toBe('info');
  });

  it('fails closed for a running container when the daemon clock is unavailable', async () => {
    const runner = vi
      .fn<RuntimeRunner>()
      .mockResolvedValueOnce({ stdout: `${containerId}\n`, stderr: '' })
      .mockResolvedValueOnce({ stdout: state(true, '2026-12-01T11:00:00Z'), stderr: '' })
      .mockResolvedValueOnce({ stdout: '"not a time"', stderr: '' });
    expect(await ended(runner)).toBe(false);
  });

  it('fails closed when the daemon cannot be asked', async () => {
    expect(await ended(vi.fn<RuntimeRunner>().mockRejectedValue(new Error('down')))).toBe(false);
    expect(await ended(vi.fn<RuntimeRunner>().mockResolvedValue(undefined))).toBe(false);
    expect(
      await ended(vi.fn<RuntimeRunner>().mockResolvedValue({ stdout: 'not-an-id\n', stderr: '' })),
    ).toBe(false);
  });
});
