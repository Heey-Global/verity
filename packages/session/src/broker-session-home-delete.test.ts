import { chmod, lstat, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  runAgentSpawnBroker,
  sessionHomePath,
} from '../../../features/verity-sandbox-toolkit/bin/verity-agent-spawn-broker.mjs';
import { requestRunnerSupervisor } from './runner-supervisor-client.js';

let runtimeDir: string;

beforeEach(async () => {
  runtimeDir = await mkdtemp(join(tmpdir(), 'verity-home-delete-'));
  await chmod(runtimeDir, 0o770);
});

afterEach(async () => {
  // A failed case may leave a home the owner cannot traverse.
  await chmod(sessionHomePath(runtimeDir, 'stuck'), 0o700).catch(() => undefined);
  await rm(runtimeDir, { recursive: true, force: true });
});

async function withBroker(run: (socketPath: string) => Promise<void>): Promise<void> {
  const broker = await runAgentSpawnBroker({
    runtimeDir,
    worktreeRoot: runtimeDir,
    enforceRoot: false,
    agentUid: process.getuid!(),
    agentGid: process.getgid!(),
    spawnChild: vi.fn(() => {
      throw new Error('session home requests never launch an agent');
    }),
  });
  try {
    await run(broker.socketPath);
  } finally {
    await broker.close();
  }
}

describe('delete-session-home', () => {
  it('finishes a deletion that an earlier attempt left handed over to the agent', async () => {
    await withBroker(async (socketPath) => {
      await requestRunnerSupervisor(socketPath, {
        kind: 'prepare-session-home',
        sessionId: 'stuck',
      });
      const home = sessionHomePath(runtimeDir, 'stuck');
      // An interrupted fallback removal leaves the home out of the broker's 0755
      // layout, and the broker can no longer traverse it. A retry that refuses on
      // the legacy manifest it cannot read never gets to remove it, and the
      // Server's admission cleanup then fails every Sandbox start.
      await chmod(home, 0o600);
      await requestRunnerSupervisor(socketPath, {
        kind: 'delete-session-home',
        sessionId: 'stuck',
      });
      await expect(lstat(home)).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });

  it('still refuses an unreadable legacy manifest in a home the broker owns', async () => {
    await withBroker(async (socketPath) => {
      await requestRunnerSupervisor(socketPath, {
        kind: 'prepare-session-home',
        sessionId: 'stuck',
      });
      const home = sessionHomePath(runtimeDir, 'stuck');
      // Here the purge has not run yet: skipping the manifest would leave the
      // session's legacy native state behind in the shared store.
      await writeFile(join(home, '.legacy-opencode.json'), '{}', { mode: 0o000 });
      await expect(
        requestRunnerSupervisor(socketPath, { kind: 'delete-session-home', sessionId: 'stuck' }),
      ).rejects.toThrow(/EACCES/);
      expect((await lstat(home)).isDirectory()).toBe(true);
    });
  });
});
