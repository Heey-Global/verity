import { chmod, lstat, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  runAgentSpawnBroker,
  sessionHomeHandedOver,
  sessionHomePath,
} from '../../../features/verity-sandbox-toolkit/bin/verity-agent-spawn-broker.mjs';
import { requestRunnerSupervisor } from './runner-supervisor-client.js';

const BROKER_UID = 0;
const AGENT_UID = 1000;

function home(uid: number, kind: 'directory' | 'symlink' = 'directory') {
  return {
    uid,
    isDirectory: () => kind === 'directory',
    isSymbolicLink: () => kind === 'symlink',
  };
}

describe('sessionHomeHandedOver', () => {
  it('recognises the agent-owned home an interrupted fallback removal leaves behind', () => {
    // A retry that cannot read the legacy manifest in this home must still
    // remove it: refusing fails the Server's admission cleanup, and with it every
    // Sandbox start of the project.
    expect(sessionHomeHandedOver(home(AGENT_UID), BROKER_UID, AGENT_UID)).toBe(true);
  });

  it.each([
    ['a broker-owned home, whose purge has not run yet', home(BROKER_UID), BROKER_UID, AGENT_UID],
    ['a home owned by an unrelated identity', home(4242), BROKER_UID, AGENT_UID],
    ['a symlink in place of the home', home(AGENT_UID, 'symlink'), BROKER_UID, AGENT_UID],
    ['any home of a broker running as the agent', home(AGENT_UID), AGENT_UID, AGENT_UID],
  ])('keeps the legacy purge mandatory for %s', (_name, metadata, brokerUid, agentUid) => {
    expect(sessionHomeHandedOver(metadata, brokerUid, agentUid)).toBe(false);
  });
});

describe('delete-session-home', () => {
  let runtimeDir: string;

  beforeEach(async () => {
    runtimeDir = await mkdtemp(join(tmpdir(), 'verity-home-delete-'));
    await chmod(runtimeDir, 0o770);
  });

  afterEach(async () => {
    await rm(runtimeDir, { recursive: true, force: true });
  });

  // Root reads a mode-000 file regardless, so the refusal cannot be provoked there.
  it.skipIf(process.getuid?.() === 0)(
    'still refuses an unreadable legacy manifest when the broker runs as the agent',
    async () => {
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
        await requestRunnerSupervisor(broker.socketPath, {
          kind: 'prepare-session-home',
          sessionId: 'unreadable',
        });
        const path = sessionHomePath(runtimeDir, 'unreadable');
        // This broker never hands a home over, so its purge has not run: skipping
        // the manifest would leave the session's legacy native state behind in the
        // shared store.
        await writeFile(join(path, '.legacy-opencode.json'), '{}', { mode: 0o000 });
        await expect(
          requestRunnerSupervisor(broker.socketPath, {
            kind: 'delete-session-home',
            sessionId: 'unreadable',
          }),
        ).rejects.toThrow(/EACCES/);
        expect((await lstat(path)).isDirectory()).toBe(true);
      } finally {
        await broker.close();
      }
    },
  );
});
