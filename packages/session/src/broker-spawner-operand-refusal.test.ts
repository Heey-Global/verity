import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { runAgentSpawnBroker } from '../../../features/verity-sandbox-toolkit/bin/verity-agent-spawn-broker.mjs';

describe('trusted CLI missing operand classification', () => {
  it('names the refused argument by position, never by its text', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-missing-operand-'));
    const worktree = join(root, 'work');
    const runtimeDir = join(root, 'runtime');
    await mkdir(worktree);
    await mkdir(runtimeDir);
    const spawnChild = vi.fn(() => {
      throw new Error('validation must prevent launch');
    });
    const broker = await runAgentSpawnBroker({
      runtimeDir,
      worktreeRoot: worktree,
      enforceRoot: false,
      agentUid: process.getuid!(),
      agentGid: process.getgid!(),
      env: { PATH: '/usr/bin' },
      spawnChild,
    });
    try {
      const response = await new Promise<Record<string, unknown>>((resolve, reject) => {
        const socket = createConnection(broker.socketPath);
        let buffered = '';
        socket.once('error', reject);
        socket.on('data', (chunk: Buffer) => {
          buffered += chunk.toString('utf8');
          if (!buffered.includes('\n')) return;
          socket.destroy();
          resolve(JSON.parse(buffered.split('\n')[0]!) as Record<string, unknown>);
        });
        socket.once('connect', () => {
          socket.write(
            `${JSON.stringify({
              protocolVersion: 1,
              kind: 'spawn-trusted-cli',
              command: '/usr/bin/true',
              args: ['upload', join(worktree, 'not-yet-written')],
              cwd: worktree,
              secrets: [{ name: 'VERITY_TEST_TOKEN', value: 'nonsecret fixture' }],
            })}\n`,
          );
        });
      });
      expect(response).toMatchObject({
        ok: false,
        trustedCliFailure: {
          phase: 'validation',
          cause: 'validation failed',
          code: 'validation_file_operand_missing',
          argumentIndex: 1,
        },
      });
      expect(JSON.stringify(response.trustedCliFailure)).not.toContain(root);
      expect(spawnChild).not.toHaveBeenCalled();
    } finally {
      await broker.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});
