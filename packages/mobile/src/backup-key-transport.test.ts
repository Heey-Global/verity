import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { VerityClient } from './api.js';
import {
  createRecoveryKeyTransportKey,
  openRecoveryKey,
  recoveryKeyProof,
  sealRecoveryKey,
} from './backup-key-transport.js';

const vector = JSON.parse(
  readFileSync(
    new URL('../../secret-contracts/test-vectors/recovery-key-transport-v1.json', import.meta.url),
    'utf8',
  ),
) as Record<
  'keySeed' | 'sealSeed' | 'id' | 'recoveryKey' | 'publicKey' | 'enc' | 'ciphertext' | 'proof',
  string
>;
const seeded = () => {
  const seeds = [vector.keySeed, vector.sealSeed].map((hex) =>
    Uint8Array.from(Buffer.from(hex, 'hex')),
  );
  return (length: number) => seeds.find((seed) => seed.length === length)!.slice();
};
const sealed = { enc: vector.enc, ciphertext: vector.ciphertext };

function client(answer: (path: string, body: string) => Response) {
  const calls: { path: string; body: string }[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation((url, init) => {
    const call = { path: (url as string).split('/api/backups')[1]!, body: init?.body as string };
    calls.push(call);
    return Promise.resolve(answer(call.path, call.body));
  });
  return {
    calls,
    api: new VerityClient({ baseUrl: 'https://core.example', fetch, getToken: () => 'token' }),
  };
}
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

// The Server checks the same file, so neither side can change the construction alone.
it('matches the vector shared with the server', () => {
  const key = createRecoveryKeyTransportKey(seeded());
  expect(key.publicKey).toBe(vector.publicKey);
  expect(openRecoveryKey(key, 'offer', vector.id, sealed)).toBe(vector.recoveryKey);
  expect(
    sealRecoveryKey(vector.publicKey, 'offer', vector.id, vector.recoveryKey, seeded()),
  ).toEqual(sealed);
  expect(recoveryKeyProof(vector.id, vector.recoveryKey)).toBe(vector.proof);
  expect(() => openRecoveryKey(key, 'probe', vector.id, sealed)).toThrow();
});

it('sets up and confirms without the key in any request', async () => {
  const { api, calls } = client((path) =>
    reply(
      path.endsWith('/confirm')
        ? { ok: true }
        : { id: vector.id, sealedRecoveryKey: sealed, expiresAt: 1 },
    ),
  );
  const offer = await api.beginBackupSetup(seeded());
  expect(offer).toMatchObject({ recoveryKey: vector.recoveryKey, sealed: true });
  await api.confirmBackupSetup(offer);
  const next = await api.beginBackupKeyReplacement(seeded());
  await api.confirmBackupKeyReplacement(next);
  expect(calls.map(({ path }) => path)).toEqual([
    '/setup',
    '/setup/confirm',
    '/key-replacement',
    '/key-replacement/confirm',
  ]);
  expect(JSON.parse(calls[1]!.body)).toEqual({ id: vector.id, proof: vector.proof });
  for (const { body } of calls) expect(body).not.toContain(vector.recoveryKey);
});

it('seals the saved key for a restore test', async () => {
  const job = {
    id: vector.id,
    status: 'running',
    phase: 'selecting',
    startedAt: 1,
    finishedAt: null,
    snapshot: null,
    error: null,
  };
  const { api, calls } = client((path) =>
    reply(path === '/probes/key' ? { id: vector.id, publicKey: vector.publicKey } : job),
  );
  await api.startBackupProbe(vector.recoveryKey, seeded());
  expect(calls[1]!.body).not.toContain(vector.recoveryKey);
  const body = JSON.parse(calls[1]!.body) as { keyId: string; sealed: typeof sealed };
  const key = createRecoveryKeyTransportKey(seeded());
  expect(openRecoveryKey(key, 'probe', body.keyId, body.sealed)).toBe(vector.recoveryKey);
});

it('still works with a server from before sealed transfers', async () => {
  const plain = { id: vector.id, recoveryKey: vector.recoveryKey, expiresAt: 1 };
  const { api, calls } = client((path, body) => {
    if (path === '/probes/key') return reply({ error: 'not found' }, 404);
    // The old replacement route refuses unknown fields; the old setup route ignores them.
    if (path === '/key-replacement' && body.includes('sealTo'))
      return reply({ error: 'invalid replacement request' }, 400);
    return reply(
      path === '/probes'
        ? {
            ...plain,
            status: 'running',
            phase: 'selecting',
            startedAt: 1,
            finishedAt: null,
            snapshot: null,
            error: null,
          }
        : plain,
    );
  });
  expect(await api.beginBackupSetup(seeded())).toEqual(plain);
  const offer = await api.beginBackupKeyReplacement(seeded());
  expect(offer).toEqual(plain);
  await api.confirmBackupKeyReplacement(offer);
  expect(JSON.parse(calls.at(-1)!.body)).toEqual({
    id: vector.id,
    recoveryKey: vector.recoveryKey,
  });
  await api.startBackupProbe(vector.recoveryKey, seeded());
  expect(JSON.parse(calls.at(-1)!.body)).toEqual({ recoveryKey: vector.recoveryKey });
});
