import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createEmbeddedSessionCleanupBindings } from './embedded-session-cleanup.js';
import { sandboxPersonTag } from './sandbox-identity.js';
import { finishSessionCleanup, queueSessionCleanup } from './pending-session-cleanup.js';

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

it('requires fresh broker fences from both shared and personal runtimes after restart', async () => {
  const dataVolumeRoot = await mkdtemp(join(tmpdir(), 'fence-'));
  try {
    const projectId = 'project';
    const ids = ['project', 'u0123456789abcdef/project'];
    const payload = JSON.stringify({
      session: { sessionId: 'old', projectId, worktree: '/work/old' },
      cleanupRunners: ids,
    });
    const replies = new Set(['project']);
    const { cleanupDeletedSessionRuntime } = createEmbeddedSessionCleanupBindings({
      dataVolumeRoot,
      config: { runnerSupervisor: true, controlPlaneRunner: false },
      eventStore: {
        getSessionDeletion: async () => ({ payload, cleanupPending: true }),
        getProject: vi.fn().mockResolvedValue({ id: projectId }),
        projectSandboxes: {
          list: async () => [{ projectDefault: false, userId: 'created-later', projectId }],
        } as unknown as import('@verity/store').EventStore['projectSandboxes'],
        getSessionBackendStates: async () => [],
      },
      purgeRunnerArtifacts: async () => {},
      sessionSandboxCwd: (path) => path,
      sessionCleanupWorker: undefined,
      cleanupProcessor: {
        run: async () => {},
        runSession: async (_id, record, _wait, fence) => {
          expect(record?.runnerProjectIds).toEqual(ids);
          for (const id of replies) fence?.(id);
        },
      },
    });
    expect(await cleanupDeletedSessionRuntime!('old', projectId)).toBe('clean');
    replies.add(ids[1]!);
    expect(await cleanupDeletedSessionRuntime!('old', projectId)).toBe('fenced');
  } finally {
    await rm(dataVolumeRoot, { recursive: true, force: true });
  }
});

it('reconstructs personal targets despite a shared-only legacy queue', async () => {
  const dataVolumeRoot = await mkdtemp(join(tmpdir(), 'legacy-fence-'));
  try {
    const projectId = 'project';
    const sessionId = 'old';
    const root = join(dataVolumeRoot, 'pending-session-cleanup');
    const personal = sandboxPersonTag('member') + '/' + projectId;
    const payload = JSON.stringify({ session: { sessionId, projectId, worktree: '/work/old' } });
    await queueSessionCleanup(root, {
      sessionId,
      sandboxCwd: '/work/old',
      runnerProjectIds: [projectId],
      bindings: [],
    });
    const updateSessionDeletionPayload = vi.fn(async () => {});
    const { cleanupDeletedSessionRuntime } = createEmbeddedSessionCleanupBindings({
      dataVolumeRoot,
      config: { runnerSupervisor: true, controlPlaneRunner: false },
      eventStore: {
        getSessionDeletion: async () => ({ payload, cleanupPending: true }),
        updateSessionDeletionPayload,
        getProject: vi.fn().mockResolvedValue({ id: projectId }),
        projectSandboxes: {
          list: async () => [{ projectDefault: false, userId: 'member', projectId }],
        } as unknown as import('@verity/store').EventStore['projectSandboxes'],
        getSessionBackendStates: async () => [],
      },
      purgeRunnerArtifacts: async () => {},
      sessionSandboxCwd: (path) => path,
      sessionCleanupWorker: undefined,
      cleanupProcessor: {
        run: async () => {},
        runSession: async (id, record, _wait, fence) => {
          expect(record?.runnerProjectIds).toEqual([projectId, personal]);
          fence?.(projectId);
          await finishSessionCleanup(root, id);
        },
      },
    });
    expect(await cleanupDeletedSessionRuntime!(sessionId, projectId)).toBe('clean');
    expect(updateSessionDeletionPayload).toHaveBeenCalledWith(
      sessionId,
      JSON.stringify({ cleanupRunners: [projectId, personal] }),
    );
  } finally {
    await rm(dataVolumeRoot, { recursive: true, force: true });
  }
});
