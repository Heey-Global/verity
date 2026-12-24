import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createEmbeddedSessionCleanupBindings } from './embedded-session-cleanup.js';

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
