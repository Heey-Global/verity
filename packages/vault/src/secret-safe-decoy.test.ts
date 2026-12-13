import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SAFE_DECOY_CATALOG } from '@verity/secret-contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createSafeKeyring } from './safe-keyring.js';
import { startSecretHttpServer } from './secret-http-service.js';
import { assertSafeDecoyCapability, createSafeDecoy } from './secret-safe-decoy-client.js';
import { serveDecoy } from './secret-safe-decoy.js';
import { accessSafeEmergency } from './secret-safe-emergency-client.js';
import { answerEmergencyFrame } from './secret-safe-emergency.js';
import { answerSecretProtection, sealedValueFingerprint } from './secret-safe-protection.js';

const keyring = createSafeKeyring(new Uint8Array(32).fill(7));
let root: string;
let context: { approvalStatePath: string; keyring: typeof keyring; placeholders: undefined };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vsd-'));
  context = { approvalStatePath: join(root, 'approvals.json'), keyring, placeholders: undefined };
});
afterEach(() => rm(root, { recursive: true, force: true }));

const decoy = (secretId: string, name: (typeof SAFE_DECOY_CATALOG)[number]['name']) =>
  serveDecoy({ type: 'decoy', version: 1, projectId: 'shop', secretId, name }, keyring, context);

const protectionOf = (projectId: string, secretId: string) =>
  answerSecretProtection({ type: 'secret-protection', projectId, secretId }, context);

const status = (projectId: string) =>
  answerEmergencyFrame(
    { type: 'emergency-stop', request: { action: 'status', projectId } },
    context,
  );

const attempt = (projectId: string, secrets: { id: string; projectId: string }[]) =>
  answerEmergencyFrame(
    { type: 'emergency-stop', request: { action: 'attempt', projectId, secrets } },
    context,
  );

it('creates a canary without a device, pinned to the value only the Safe holds', async () => {
  const answer = await decoy('trap', 'STRIPE_BACKUP_KEY');
  const sealed = { keyId: answer.keyId, nonce: answer.nonce, ciphertext: answer.ciphertext };
  expect(await protectionOf('shop', 'trap')).toMatchObject({
    protection: 'canary',
    version: 1,
    valueSha256: sealedValueFingerprint(sealed),
  });
  // Sealed like any stored secret of the project, so the Server keeps it like one.
  const value = keyring.openValue(
    {
      id: 'trap',
      projectId: 'shop',
      name: 'STRIPE_BACKUP_KEY',
      owner: { kind: 'project', projectId: 'shop' },
      version: 1,
      ...sealed,
    },
    answer.ownerKey,
  );
  expect(Buffer.from(value).toString('utf8')).toMatch(/^sk_live_[A-Za-z0-9]{99}$/u);
});

it('never turns an existing secret into a canary or replaces its protection unsigned', async () => {
  await decoy('trap', 'STRIPE_BACKUP_KEY');
  const before = await protectionOf('shop', 'trap');
  // Unsigned, a second decoy over the same id would reset the canary's revision, the one
  // thing that keeps a signed "turn off" from being replayed.
  await expect(decoy('trap', 'GITHUB_ADMIN_TOKEN')).rejects.toMatchObject({
    reason: 'approval-required',
  });
  expect(await protectionOf('shop', 'trap')).toEqual(before);
});

it('trips a canary on the attempt, before anyone approves, and stops both projects', async () => {
  await decoy('trap', 'STRIPE_BACKUP_KEY');
  expect(
    await attempt('app', [
      { id: 'real', projectId: 'app' },
      { id: 'trap', projectId: 'shop' },
    ]),
  ).toEqual({ type: 'emergency-stop', triggered: true });
  for (const projectId of ['app', 'shop']) {
    expect((await status(projectId))?.state).toMatchObject({
      stopped: true,
      cause: { kind: 'canary', secretId: 'trap' },
    });
  }
});

it('changes nothing for an attempt without a canary, even in a stopped project', async () => {
  await answerEmergencyFrame(
    {
      type: 'emergency-stop',
      request: { action: 'stop', projectId: 'shop', personId: 'manager' },
    },
    context,
  );
  const before = await status('shop');
  // A stopped project refuses the use later, when it is approved; the attempt itself must
  // neither throw nor touch the stop, or every request in a stopped project would fail
  // with a misleading answer.
  expect(await attempt('shop', [{ id: 'real', projectId: 'shop' }])).toEqual({
    type: 'emergency-stop',
    triggered: false,
  });
  expect(await status('shop')).toEqual(before);
});

it('offers decoys and attempts over the socket', async () => {
  const socketPath = join(root, 's.sock');
  const server = await startSecretHttpServer({
    socketPath,
    keyring,
    approvalStatePath: context.approvalStatePath,
    resolveSecret: vi.fn(),
  });
  try {
    await assertSafeDecoyCapability(socketPath);
    const created = await createSafeDecoy({
      socketPath,
      projectId: 'shop',
      secretId: 'trap',
      name: 'DATABASE_ADMIN_PASSWORD',
    });
    expect(created.sealed.keyId).toBe(created.ownerKey.keyId);
    const again = await createSafeDecoy({
      socketPath,
      projectId: 'shop',
      secretId: 'trap-2',
      name: 'GITHUB_ADMIN_TOKEN',
      ownerKey: created.ownerKey,
    });
    expect(again.ownerKey).toBe(created.ownerKey);
    expect(
      await accessSafeEmergency(socketPath, {
        action: 'attempt',
        projectId: 'shop',
        secrets: [{ id: 'trap-2', projectId: 'shop' }],
      }),
    ).toMatchObject({ triggered: true });
  } finally {
    await server.close();
  }
});
