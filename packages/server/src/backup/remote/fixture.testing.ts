import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll } from 'vitest';
import { CompactStore, readCompact } from '../compact-store.js';
import { digest, type CompactRecord } from '../compact-format.js';
import { generateBackupKeys, sealMetadata } from '../crypto.js';
import { BackupRepository } from '../repository.js';
import { RemoteBackupClient } from './client.js';
import { startReferenceServer } from './reference-server.testing.js';
import { RemoteSource } from './source.js';
import { uploadSnapshot } from './upload.js';

const exec = promisify(execFile);
export const SECRET = 'projects/private-name';
export const signal = AbortSignal.timeout(100_000);
let certificates: string;
export let key: Buffer;
export let cert: Buffer;
export const cleanup: (() => Promise<unknown>)[] = [];

beforeAll(async () => {
  certificates = await mkdtemp(join(tmpdir(), 'remote-tls-'));
  await exec(
    'openssl',
    [
      ...['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes'],
      ...['-keyout', join(certificates, 'key.pem'), '-out', join(certificates, 'cert.pem')],
      ...['-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost'],
    ],
    { env: { ...process.env, OPENSSL_CONF: '/dev/null' } },
  );
  key = await readFile(join(certificates, 'key.pem'));
  cert = await readFile(join(certificates, 'cert.pem'));
});
afterAll(() => rm(certificates, { recursive: true, force: true }));
afterEach(async () => {
  for (const action of cleanup.splice(0).reverse()) await action();
});

/** Three pages: two of random data and one small one. */
// eslint-disable-next-line @typescript-eslint/require-await -- the store takes an async source
export async function* records(
  marker: string,
  body: Buffer,
  complete: boolean,
): AsyncGenerator<CompactRecord> {
  const text = Buffer.from(marker);
  yield { type: 'file', path: SECRET, size: text.length, mode: 0o600, digest: digest(text) };
  yield { type: 'data', bytes: text.toString('base64') };
  yield { type: 'file', path: 'projects/z', size: body.length, mode: 0o600, digest: digest(body) };
  for (let at = 0; at < body.length; at += 1024 * 1024)
    yield { type: 'data', bytes: body.subarray(at, at + 1024 * 1024).toString('base64') };
  if (!complete)
    yield { type: 'incomplete', id: randomUUID(), path: 'workspaces/a', reason: 'unstable' };
}

export async function fixture(options: { hybrid?: boolean; ecdhCurve?: string } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'remote-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const installation = randomUUID();
  const name = `${installation}-r1`;
  const { host, recoveryKey } = await generateBackupKeys(options.hybrid ?? true);
  await mkdir(join(root, 'repositories'));
  await new BackupRepository(
    join(root, 'repositories'),
    join(root, 'state'),
    name,
    host,
  ).initialize();
  const store = new CompactStore(root, join(root, 'state'), name, host);
  const server = await startReferenceServer({
    key,
    cert,
    ...(options.ecdhCurve === undefined ? {} : { ecdhCurve: options.ecdhCurve }),
  });
  cleanup.push(() => server.close());
  const client = new RemoteBackupClient({
    repositoryId: randomBytes(16).toString('hex'),
    ca: cert,
    retryDelayMs: 1,
    grant: () =>
      Promise.resolve({
        origin: server.origin,
        token: server.token(),
        expiresAt: Date.now() + 600_000,
      }),
  });
  cleanup.push(() => Promise.resolve(client.close()));
  const source = new RemoteSource(root, name, host);
  const body = randomBytes(2 * 1024 * 1024);
  const capture = (sequence: number, marker: string, complete = true) =>
    store.write(
      { sequence, capturedAt: '2026-12-25T10:00:00Z', kind: 'manual' },
      records(marker, body, complete),
    );
  const upload = async () =>
    uploadSnapshot((await source.newest(signal))!, { client, source, host, signal });
  const revoke = async (sequence: number, deviceId: string) => {
    const journal = join(root, 'revocations', `${installation}-k1`);
    await mkdir(journal, { recursive: true });
    await writeFile(
      join(journal, String(sequence)),
      await sealMetadata(host, Buffer.from(JSON.stringify({ deviceId }))),
    );
  };
  return {
    ...{ root, installation, name, host, recoveryKey, server, client, source },
    ...{ capture, upload, revoke },
  };
}

export async function contents(base: string, name: string, sequence: number, recoveryKey: string) {
  const found: CompactRecord[] = [];
  await readCompact(base, name, sequence, recoveryKey, (record) => {
    found.push(record);
    return Promise.resolve();
  });
  return found;
}
export async function restoreDirectory() {
  const path = await mkdtemp(join(tmpdir(), 'remote-restore-'));
  cleanup.push(() => rm(path, { recursive: true, force: true }));
  return path;
}
