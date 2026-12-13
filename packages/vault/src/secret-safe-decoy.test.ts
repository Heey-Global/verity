import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SAFE_DECOY_CATALOG } from '@verity/secret-contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createSafeKeyring } from './safe-keyring.js';
import { startSecretHttpServer } from './secret-http-service.js';
import { assertSafeDecoyCapability, createSafeDecoy } from './secret-safe-decoy-client.js';
import { decoyFrameSchema, serveDecoy } from './secret-safe-decoy.js';
import { accessSafeEmergency } from './secret-safe-emergency-client.js';
import { answerEmergencyFrame, approvalTransaction } from './secret-safe-emergency.js';
import { answerSecretProtection, sealedValueFingerprint } from './secret-safe-protection.js';

const keyring = createSafeKeyring(new Uint8Array(32).fill(7));
let root: string;
let context: { approvalStatePath: string; keyring: typeof keyring; placeholders: undefined };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vsd-'));
  context = { approvalStatePath: join(root, 'approvals.json'), keyring, placeholders: undefined };
});
afterEach(() => rm(root, { recursive: true, force: true }));

const decoy = (name: (typeof SAFE_DECOY_CATALOG)[number]['name']) =>
  serveDecoy({ type: 'decoy', version: 1, projectId: 'shop', name }, keyring, context);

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
  const answer = await decoy('STRIPE_BACKUP_KEY');
  const sealed = { keyId: answer.keyId, nonce: answer.nonce, ciphertext: answer.ciphertext };
  expect(await protectionOf('shop', answer.secretId)).toMatchObject({
    protection: 'canary',
    version: 1,
    valueSha256: sealedValueFingerprint(sealed),
  });
  // Sealed like any stored secret of the project, so the Server keeps it like one.
  const value = keyring.openValue(
    {
      id: answer.secretId,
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
  // The frame cannot name a secret: the Safe picks a fresh one for every decoy.
  expect(
    decoyFrameSchema.safeParse({
      type: 'decoy',
      version: 1,
      projectId: 'shop',
      secretId: 'real',
      name: 'STRIPE_BACKUP_KEY',
    }).success,
  ).toBe(false);
  const { secretId } = await decoy('STRIPE_BACKUP_KEY');
  const before = await protectionOf('shop', secretId);
  // Unsigned, a canary over an existing entry would reset its revision, the one thing
  // that keeps a signed "turn off" from being replayed; any other unsigned change
  // would take protection away.
  // Nor may any other caller store a new canary unsigned, even for a secret without one.
  await expect(
    approvalTransaction(context, () => ({
      result: undefined,
      protection: {
        projectId: 'shop',
        secretId: 'real',
        protection: 'canary',
        version: 1,
        valueSha256: 'a'.repeat(64),
        revision: 'A'.repeat(22),
      },
    })),
  ).rejects.toMatchObject({ reason: 'approval-required' });
  for (const protection of ['canary', 'none', 'device'] as const)
    await expect(
      approvalTransaction(context, () => ({
        result: undefined,
        unsignedDecoy: true as const,
        protection: {
          projectId: 'shop',
          secretId,
          protection,
          version: 1,
          valueSha256: 'a'.repeat(64),
          revision: 'A'.repeat(22),
        },
      })),
    ).rejects.toMatchObject({ reason: 'approval-required' });
  expect(await protectionOf('shop', secretId)).toEqual(before);
});

it('trips a canary on the attempt, before anyone approves, and stops both projects', async () => {
  const { secretId } = await decoy('STRIPE_BACKUP_KEY');
  expect(
    await attempt('app', [
      { id: 'real', projectId: 'app' },
      { id: secretId, projectId: 'shop' },
    ]),
  ).toEqual({ type: 'emergency-stop', triggered: true });
  for (const projectId of ['app', 'shop']) {
    expect((await status(projectId))?.state).toMatchObject({
      stopped: true,
      cause: { kind: 'canary', secretId },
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
      name: 'DATABASE_ADMIN_PASSWORD',
    });
    expect(created.sealed.keyId).toBe(created.ownerKey.keyId);
    const again = await createSafeDecoy({
      socketPath,
      projectId: 'shop',
      name: 'GITHUB_ADMIN_TOKEN',
      ownerKey: created.ownerKey,
    });
    expect(again.ownerKey).toBe(created.ownerKey);
    expect(again.secretId).not.toBe(created.secretId);
    expect(
      await accessSafeEmergency(socketPath, {
        action: 'attempt',
        projectId: 'shop',
        secrets: [{ id: again.secretId, projectId: 'shop' }],
      }),
    ).toMatchObject({ triggered: true });
  } finally {
    await server.close();
  }
});
