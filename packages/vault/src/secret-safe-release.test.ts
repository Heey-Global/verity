import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { DopplerSecretResolutionError } from './doppler-secret-download.js';
import {
  assertSecretSafeOperation,
  releaseSecretValue,
  SecretSafeOutdatedError,
  SecretSafeUnavailableError,
  secretHttpSocketPath,
  startSecretHttpServer,
  type SecretHttpServer,
} from './secret-http-service.js';

const source = {
  dopplerProject: 'acme',
  dopplerConfig: 'prod',
  secretName: 'API_TOKEN',
  token: 'dp.st.prod.token',
};

let root: string | undefined;
let safe: SecretHttpServer | undefined;
let raw: Server | undefined;
afterEach(async () => {
  await safe?.close();
  safe = undefined;
  await new Promise<void>((resolve) => (raw ? raw.close(() => resolve()) : resolve()));
  raw = undefined;
  if (root !== undefined) await rm(root, { recursive: true, force: true });
  root = undefined;
});

async function socket(): Promise<string> {
  root = await mkdtemp(join(tmpdir(), 'vsr-'));
  return secretHttpSocketPath(join(root, 'control.sock'));
}

async function start(
  resolveSecret: NonNullable<Parameters<typeof startSecretHttpServer>[0]['resolveSecret']>,
): Promise<string> {
  const socketPath = await socket();
  safe = await startSecretHttpServer({ socketPath, resolveSecret });
  return socketPath;
}

/** A peer answering every frame with `answer`, to stand in for another release. */
async function startRaw(answer: unknown): Promise<string> {
  const socketPath = await socket();
  raw = createServer((peer) => {
    peer.once('data', () => peer.end(`${JSON.stringify(answer)}\n`));
  });
  await new Promise<void>((resolve) => raw!.listen(socketPath, resolve));
  return socketPath;
}

const release = (socketPath: string) =>
  releaseSecretValue({ socketPath, projectId: 'project-1', source });

describe('Safe status', () => {
  it('offers brokered HTTP and release', async () => {
    const socketPath = await start(async () => Buffer.from('v'));
    await expect(assertSecretSafeOperation(socketPath, 'use-http')).resolves.toBeUndefined();
    await expect(assertSecretSafeOperation(socketPath, 'release')).resolves.toBeUndefined();
  });

  // An outdated gateway must be told apart from a missing one: the operator fix differs.
  it('reports a Safe that answers without the operation as outdated', async () => {
    const older = await startRaw({ type: 'error', kind: 'rejected' });
    await expect(assertSecretSafeOperation(older, 'release')).rejects.toBeInstanceOf(
      SecretSafeOutdatedError,
    );
    await new Promise<void>((resolve) => raw!.close(() => resolve()));
    raw = undefined;
    const partial = await startRaw({ type: 'status', operations: ['use-http'] });
    await expect(assertSecretSafeOperation(partial, 'use-http')).resolves.toBeUndefined();
    await expect(assertSecretSafeOperation(partial, 'release')).rejects.toMatchObject({
      operation: 'release',
      phase: 'Secret Safe connection',
    });
  });

  it('reports a missing socket as unreachable, not outdated', async () => {
    const failure = assertSecretSafeOperation(await socket(), 'release');
    await expect(failure).rejects.toBeInstanceOf(SecretSafeUnavailableError);
    await expect(failure).rejects.not.toBeInstanceOf(SecretSafeOutdatedError);
  });

  // The startup probe asks for `status`; a live Safe must not be unlinked by a second one.
  it('refuses to start a second Safe on a live socket', async () => {
    const socketPath = await start(async () => Buffer.from('v'));
    await expect(
      startSecretHttpServer({ socketPath, resolveSecret: async () => Buffer.from('v') }),
    ).rejects.toThrow('Secret HTTP socket is already active');
    await expect(assertSecretSafeOperation(socketPath, 'release')).resolves.toBeUndefined();
  });
});

describe('Safe release', () => {
  it('returns the exact bytes and wipes the Safe copy', async () => {
    const value = Uint8Array.from([0xff, 0x00, 0x01, 0x7f]);
    const seen: unknown[] = [];
    const socketPath = await start(async (input) => {
      seen.push(input);
      return value;
    });
    expect([...(await release(socketPath))]).toEqual([0xff, 0x00, 0x01, 0x7f]);
    expect(seen).toEqual([{ ...source, projectId: 'project-1' }]);
    expect(value.every((byte) => byte === 0)).toBe(true);
  });

  // The size cap must leave the largest allowed value inside the 1 MiB frame limit.
  it('releases a value of exactly the largest allowed size', async () => {
    const socketPath = await start(async () => new Uint8Array(512 * 1024).fill(0x41));
    expect((await release(socketPath)).length).toBe(512 * 1024);
  });

  it.each([
    ['empty', 0],
    ['larger than one frame can carry', 512 * 1024 + 1],
  ])('refuses a value that is %s', async (_case, length) => {
    const socketPath = await start(async () => new Uint8Array(length).fill(0x41));
    const failure = release(socketPath);
    await expect(failure).rejects.toBeInstanceOf(DopplerSecretResolutionError);
    await expect(failure).rejects.toMatchObject({ phase: undefined });
  });

  // Error fields leave the Safe only when they match the shapes the agent may see.
  it('drops Doppler error details that fail validation', async () => {
    const socketPath = await start(async () => {
      throw new DopplerSecretResolutionError(
        'Secret resolution failed. No secret value was exposed.',
        'Doppler response status',
        502,
        'not a configuration id',
      );
    });
    await expect(release(socketPath)).rejects.toMatchObject({
      phase: undefined,
      message: 'Secret resolution failed. No secret value was exposed.',
    });
  });

  it('reports a Safe that drops the connection as a Safe connection failure', async () => {
    const socketPath = await socket();
    raw = createServer((peer) => peer.once('data', () => peer.destroy()));
    await new Promise<void>((resolve) => raw!.listen(socketPath, resolve));
    await expect(release(socketPath)).rejects.toBeInstanceOf(SecretSafeUnavailableError);
  });

  it('reports an unreachable Safe as a Safe connection failure', async () => {
    const failure = release(await socket());
    await expect(failure).rejects.toBeInstanceOf(SecretSafeUnavailableError);
    await expect(failure).rejects.toMatchObject({ phase: 'Secret Safe connection' });
  });
});
