import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  runSupervisorTrustedCli,
  trustedCliDispatchMessage,
  type TrustedCliDispatchError,
} from './runner-supervisor-client.js';

// Placeholder runs (ADR 0036): the flag must reach the supervisor, or the Sandbox
// starts the command without its proxy, and the Sandbox's refusal must reach the
// Server as its own closed code, or the agent cannot be told why nothing ran.

let dir: string;
let server: Server | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'verity-egress-proxy-client-'));
});

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});

async function serve(reply: unknown): Promise<Record<string, unknown>[]> {
  const runtime = join(dir, 'runtime');
  await mkdir(runtime, { recursive: true });
  const requests: Record<string, unknown>[] = [];
  server = createServer((socket) => {
    socket.on('error', () => undefined);
    socket.once('data', (data: Buffer) => {
      requests.push(JSON.parse(data.toString('utf8')) as Record<string, unknown>);
      socket.end(`${JSON.stringify(reply)}\n`);
    });
  });
  await new Promise<void>((resolve) => server!.listen(join(runtime, 'supervisor.sock'), resolve));
  return requests;
}

const PLACEHOLDER = `verity-ph-${'A'.repeat(43)}`;

describe('trusted CLI placeholder runs through the supervisor client', () => {
  it('ask the supervisor for the egress proxy', async () => {
    const requests = await serve({ ok: true, exitCode: 0, stdout: '', stderr: '' });
    await runSupervisorTrustedCli(join(dir, 'runtime'), {
      turnId: 'turn-1',
      secrets: [{ secretAlias: 'API_KEY', env: 'API_KEY', secret: PLACEHOLDER }],
      command: ['/usr/bin/curl', 'https://api.example.com'],
      egressProxy: true,
    });
    expect(requests).toMatchObject([{ kind: 'run-trusted-cli', egressProxy: true }]);
  });

  it('leave the flag out of a run without placeholders', async () => {
    const requests = await serve({ ok: true, exitCode: 0, stdout: '', stderr: '' });
    await runSupervisorTrustedCli(join(dir, 'runtime'), {
      turnId: 'turn-1',
      secrets: [{ secretAlias: 'API_KEY', env: 'API_KEY', secret: 'value' }],
      command: ['/usr/bin/true'],
    });
    expect(requests[0]).not.toHaveProperty('egressProxy');
  });

  it('report a Sandbox that cannot proxy as its own code', async () => {
    await serve({
      ok: false,
      error: 'trusted CLI broker rejected execution: private detail',
      trustedCliFailure: {
        phase: 'validation',
        cause: 'validation failed',
        code: 'validation_egress_proxy_unavailable',
      },
    });
    const failure = await runSupervisorTrustedCli(join(dir, 'runtime'), {
      turnId: 'turn-1',
      secrets: [{ secretAlias: 'API_KEY', env: 'API_KEY', secret: PLACEHOLDER }],
      command: ['/usr/bin/true'],
      egressProxy: true,
    }).catch((error: unknown) => error as TrustedCliDispatchError);
    expect(failure).toMatchObject({
      executionStarted: false,
      brokerFailure: { phase: 'validation', code: 'validation_egress_proxy_unavailable' },
    });
    expect(trustedCliDispatchMessage(failure as TrustedCliDispatchError)).toContain(
      'Error code: validation_egress_proxy_unavailable.',
    );
  });
});
