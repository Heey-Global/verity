import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { DockerClient } from '../docker.js';
import { RestorePreviousRuntime } from './restore-previous-runtime.js';

it('keeps previous container IDs and restart intent across interrupted stop and repeated rollback', async () => {
  const job = { id: randomUUID() };
  const containers = [
    {
      id: 'a'.repeat(64),
      name: 'verity-server',
      running: true,
      policy: 'unless-stopped',
      retries: 0,
      labels: { 'com.docker.compose.project': 'verity' },
    },
    {
      id: 'b'.repeat(64),
      name: 'verity-updater',
      running: true,
      policy: 'on-failure',
      retries: 5,
      labels: { 'com.docker.compose.project': 'verity' },
    },
    {
      id: 'c'.repeat(64),
      name: 'unrelated',
      running: true,
      policy: 'always',
      retries: 0,
      labels: {},
    },
  ];
  const changes: string[] = [];
  const renameContainer = vi.fn(async (id: string, name: string) => {
    const container = containers.find((container) => container.id === id)!;
    if (containers.some((container) => container.name === name)) throw new Error('name occupied');
    container.name = name;
    changes.push('rename:' + id);
  });
  let interrupted = false;
  const docker = {
    listContainers: async () =>
      containers.map((container) => ({
        id: container.id,
        names: [container.name],
        labels: container.labels,
      })),
    listVolumes: async () => [{ name: 'verity-data', labels: {} }],
    inspectContainer: async (id: string) => {
      const container = containers.find((container) => container.id === id)!;
      return {
        id,
        running: container.running,
        restartPolicy: container.policy,
        restartMaximumRetryCount: container.retries,
        mounts: [],
      };
    },
    renameContainer,
    setContainerRestartPolicy: async (
      id: string,
      policy: { name: string; maximumRetryCount: number },
    ) => {
      const container = containers.find((container) => container.id === id)!;
      container.policy = policy.name;
      container.retries = policy.maximumRetryCount;
      changes.push('policy:' + id);
    },
    stopContainer: async (id: string) => {
      expect(containers.slice(0, 2).every((container) => container.policy === 'no')).toBe(true);
      containers.find((container) => container.id === id)!.running = false;
      if (!interrupted) {
        interrupted = true;
        throw new Error('worker interrupted');
      }
    },
    startContainer: async (id: string) => {
      // A resumed updater may recreate any canonical name still left vacant after interruption.
      expect(containers.slice(0, 2).map((container) => container.name)).toEqual([
        'verity-server',
        'verity-updater',
      ]);
      containers.find((container) => container.id === id)!.running = true;
    },
  } as unknown as DockerClient;
  const runtime = new RestorePreviousRuntime({
    docker,
    job,
    composeProject: 'verity',
    databaseVolume: 'verity_verity-db',
  });
  const previous = await runtime.inspect(true);
  expect(previous.containers).toHaveLength(2);
  await expect(runtime.stop(previous)).rejects.toThrow('worker interrupted');
  await runtime.stop(previous);
  await runtime.stop(previous);
  expect(containers.slice(0, 2).every((container) => !container.running)).toBe(true);
  expect(changes.slice(0, 2)).toEqual(['policy:' + 'a'.repeat(64), 'policy:' + 'b'.repeat(64)]);
  await runtime.resume(previous);
  await runtime.resume(previous);
  expect(
    containers.map(({ name, running, policy, retries }) => ({ name, running, policy, retries })),
  ).toEqual([
    { name: 'verity-server', running: true, policy: 'unless-stopped', retries: 0 },
    { name: 'verity-updater', running: true, policy: 'on-failure', retries: 5 },
    { name: 'unrelated', running: true, policy: 'always', retries: 0 },
  ]);
  expect(renameContainer).toHaveBeenCalledTimes(4);
  containers[1]!.name = 'unexpected';
  changes.length = 0;
  await expect(runtime.stop(previous)).rejects.toThrow('no longer matches');
  expect(changes).toEqual([]);
});

it('starts the updater after the Server so immediate replacement cannot invalidate pending inspections', async () => {
  const updater = 'a'.repeat(64);
  const server = 'b'.repeat(64);
  const previous = {
    containers: [
      {
        id: updater,
        name: 'verity-updater',
        running: true,
        restartPolicy: 'always' as const,
        maximumRetryCount: 0,
      },
      {
        id: server,
        name: 'verity-server',
        running: true,
        restartPolicy: 'always' as const,
        maximumRetryCount: 0,
      },
    ],
    dataVolume: true,
    databaseVolume: true,
    managedVolume: true,
    hostConfiguration: true,
  };
  let serverExists = true;
  const started: string[] = [];
  const docker = {
    listContainers: async () =>
      previous.containers.map((container) => ({
        id: container.id,
        names: [container.name],
        labels: {
          'com.docker.compose.service':
            container.id === updater ? 'verity-updater' : 'verity-server',
        },
      })),
    renameContainer: vi.fn(),
    setContainerRestartPolicy: vi.fn(),
    inspectContainer: async (id: string) => {
      if (id === server && !serverExists) throw new Error('container_not_found');
      return { running: false };
    },
    startContainer: async (id: string) => {
      started.push(id);
      if (id === updater) serverExists = false;
    },
  } as unknown as DockerClient;
  const runtime = new RestorePreviousRuntime({
    docker,
    job: { id: randomUUID() },
    composeProject: 'verity',
    databaseVolume: 'verity_verity-db',
  });
  await runtime.resume(previous);
  expect(started).toEqual([server, updater]);
});

// The Server recreates its guard within seconds, so a guard archived before the Server stops
// would come back under its old name and block a rollback.
it('removes the local network guard after the Server stopped, and never archives it', async () => {
  const guard = {
    id: 'd'.repeat(64),
    names: ['verity-local-network-guard'],
    labels: { 'verity.component': 'local-network-guard', 'verity.data-volume': 'verity-data' },
  };
  const server = {
    id: 'e'.repeat(64),
    names: ['verity-server'],
    labels: { 'com.docker.compose.project': 'verity' },
  };
  const running = new Set([guard.id, server.id]);
  let containers = [guard, server];
  const events: string[] = [];
  const docker = {
    listContainers: async () => containers,
    listVolumes: async () => [],
    inspectContainer: async (id: string) => ({
      id,
      running: running.has(id),
      restartPolicy: 'unless-stopped',
      restartMaximumRetryCount: 0,
      mounts: [{ type: 'volume', name: 'verity-data' }],
    }),
    setContainerRestartPolicy: async () => undefined,
    renameContainer: async (id: string, name: string) => {
      containers.find((container) => container.id === id)!.names = [name];
    },
    stopContainer: async (id: string) => {
      running.delete(id);
      events.push(id === server.id ? 'stop server' : 'stop guard');
    },
    removeContainer: async (id: string) => {
      containers = containers.filter((container) => container.id !== id);
      events.push('remove guard');
    },
  } as unknown as DockerClient;
  const previous = new RestorePreviousRuntime({
    docker,
    job: { id: randomUUID() },
    composeProject: 'verity',
    databaseVolume: 'verity_verity-db',
  });
  const installation = await previous.inspect(false);
  expect(installation.containers.map(({ name }) => name)).toEqual(['verity-server']);
  await previous.stop(installation);
  expect(events).toEqual(['stop server', 'stop guard', 'remove guard']);
  await previous.stop(installation);
  expect(events).toHaveLength(3);
});
