import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createEmbeddedSessionCleanupBindings } from './embedded-session-cleanup.js';
import { queueSessionCleanup } from './pending-session-cleanup.js';

it('requires a missing project and a successful absence probe for runner termination', async () => {
  const dataVolumeRoot = await mkdtemp(join(tmpdir(), 'verity-runtime-'));
  try {
    const { cleanupDeletedSessionRuntime } = createEmbeddedSessionCleanupBindings({
      dataVolumeRoot,
      config: { runnerSupervisor: true, controlPlaneRunner: false },
      eventStore: {
        getSessionDeletion: async () => undefined,
        getProject: async () => undefined,
        getSessionBackendStates: async () => [],
      },
      purgeRunnerArtifacts: async () => {},
      sessionSandboxCwd: (path) => path,
      cleanupProcessor: undefined,
      sessionCleanupWorker: undefined,
    });
    await expect(cleanupDeletedSessionRuntime!('session', null)).resolves.toBe('not-applicable');
    await expect(cleanupDeletedSessionRuntime!('session', 'project')).resolves.toBe('absent');
    await writeFile(join(dataVolumeRoot, 'runners'), '');
    await expect(cleanupDeletedSessionRuntime!('session', 'project')).rejects.toThrow(
      /^Runner directory lookup failed$/,
    );
  } finally {
    await rm(dataVolumeRoot, { recursive: true, force: true });
  }
});

it('reports sleeping after a previous home retry deadline expires', async () => {
  const dataVolumeRoot = await mkdtemp(join(tmpdir(), 'verity-runtime-'));
  try {
    await queueSessionCleanup(join(dataVolumeRoot, 'pending-session-cleanup'), {
      sessionId: 'session',
      sandboxCwd: '/work/test',
      bindings: [],
      runnerProjectIds: ['project'],
      progress: { project: { failures: 4, retryAt: 1 } },
    });
    const { cleanupDeletedSessionRuntime } = createEmbeddedSessionCleanupBindings({
      dataVolumeRoot,
      config: { runnerSupervisor: true, controlPlaneRunner: false },
      eventStore: {
        getSessionDeletion: async () => undefined,
        getProject: async () => undefined,
        getSessionBackendStates: async () => [],
      },
      purgeRunnerArtifacts: async () => {},
      sessionSandboxCwd: (path) => path,
      sessionCleanupWorker: undefined,
      cleanupProcessor: {
        run: async () => {},
        runSession: async (_id, _captured, waiting) => {
          waiting?.('sleeping');
        },
      },
    });
    const blocked = vi.fn();
    await expect(cleanupDeletedSessionRuntime!('session', 'project', blocked)).resolves.toBe(
      'deferred',
    );
    expect(blocked).toHaveBeenCalledWith('runtime_sleeping');
  } finally {
    await rm(dataVolumeRoot, { recursive: true, force: true });
  }
});
