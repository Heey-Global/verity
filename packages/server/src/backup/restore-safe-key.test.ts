import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { SafeKeyEscrowStore } from '@verity/store';
import { recipientFingerprint, safeMasterKeyId } from '@verity/vault';
import { Encrypter } from 'age-encryption';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { generateBackupKeys } from './crypto.js';
import { inspectSafeKeyEscrow, restoreSafeKeyFromEscrow } from './restore-safe-key.js';

let ctx: TestDb;
let directory: string;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  directory = await mkdtemp(join(tmpdir(), 'rsk-'));
});
afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

/** The restored database as the installer's `pg` client sees it. */
const client = {
  query: async <R extends object>(text: string) => ({
    rows: (await sql.raw(text).execute(ctx.db)).rows as R[],
  }),
};
const owner = { uid: process.getuid?.() ?? 0, gid: process.getgid?.() ?? 0 };
const master = new Uint8Array(32).fill(5);

async function escrowFor(recipient: string, key: Uint8Array = master): Promise<void> {
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  await new SafeKeyEscrowStore(ctx.db).record({
    reason: 'initial',
    masterKeyId: safeMasterKeyId(master),
    keyGeneration: 3,
    recipientFingerprint: recipientFingerprint(recipient),
    envelope: Buffer.from(await encrypter.encrypt(key)).toString('base64'),
  });
}

describe('stored secrets on a restored host', () => {
  it('restores the escrowed key for the recovery key that opens the snapshot', async () => {
    const { recoveryKey, host } = await generateBackupKeys();
    await escrowFor(host.recipient);
    expect(await inspectSafeKeyEscrow(client, recoveryKey)).toEqual({
      status: 'restorable',
      secrets: 0,
    });
    const restored = await restoreSafeKeyFromEscrow({
      client,
      recoveryKey,
      recipient: host.recipient,
      keyGeneration: 1,
      directory,
      owner,
    });
    expect(restored.status).toBe('restored');
    expect(await readFile(join(directory, 'safe-master.key'))).toEqual(Buffer.from(master));
    // The new installation's generation, not the snapshot's, is what the Safe pins.
    expect(JSON.parse(await readFile(join(directory, 'safe-escrow.json'), 'utf8'))).toMatchObject({
      recipient: host.recipient,
      keyGeneration: 1,
    });
  });

  it('says beforehand when the snapshot has no escrow or one for another key', async () => {
    const { recoveryKey } = await generateBackupKeys();
    expect(await inspectSafeKeyEscrow(client, recoveryKey)).toEqual({ status: 'none', secrets: 0 });
    const other = await generateBackupKeys();
    await escrowFor(other.host.recipient);
    expect((await inspectSafeKeyEscrow(client, recoveryKey)).status).toBe('other-key');
  });

  it('reports a snapshot from before built-in storage as having nothing to restore', async () => {
    const { recoveryKey } = await generateBackupKeys();
    const older = {
      query: async <R extends object>(text: string) =>
        (text.includes('to_regclass')
          ? { rows: [{ secrets: false, escrow: false }] }
          : { rows: [] }) as { rows: R[] },
    };
    expect(await inspectSafeKeyEscrow(older, recoveryKey)).toEqual({ status: 'none', secrets: 0 });
  });

  // The case the operator must hear about before accepting: these secrets are lost.
  it('counts stored secrets that have no escrow', async () => {
    const { recoveryKey } = await generateBackupKeys();
    const unescrowed = {
      query: async <R extends object>(text: string) =>
        (text.includes('to_regclass')
          ? { rows: [{ secrets: true, escrow: true }] }
          : text.includes('count(*)')
            ? { rows: [{ count: '3' }] }
            : { rows: [] }) as { rows: R[] },
    };
    expect(await inspectSafeKeyEscrow(unescrowed, recoveryKey)).toEqual({
      status: 'missing',
      secrets: 3,
    });
  });

  // A record whose envelope opens to another key would hand the Safe a key that
  // cannot open the stored values, and a fresh Safe would then never create its own.
  it('fails without writing when the escrow does not match its record', async () => {
    const { recoveryKey, host } = await generateBackupKeys();
    await escrowFor(host.recipient, new Uint8Array(32).fill(6));
    const outcome = await restoreSafeKeyFromEscrow({
      client,
      recoveryKey,
      recipient: host.recipient,
      keyGeneration: 1,
      directory,
      owner,
    });
    expect(outcome.status).toBe('failed');
    await expect(readFile(join(directory, 'safe-master.key'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('reports a missing gateway volume instead of writing elsewhere', async () => {
    const { recoveryKey, host } = await generateBackupKeys();
    await escrowFor(host.recipient);
    const outcome = await restoreSafeKeyFromEscrow({
      client,
      recoveryKey,
      recipient: host.recipient,
      keyGeneration: 1,
      directory: join(directory, 'not-mounted'),
      owner,
    });
    expect(outcome.status).toBe('unavailable');
  });

  // A transient write failure must stop acceptance so the installer retries it: a Safe
  // that started without its key would create one of its own.
  it.skipIf(process.getuid?.() === 0)(
    'throws on a write failure and succeeds on retry',
    async () => {
      const { recoveryKey, host } = await generateBackupKeys();
      await escrowFor(host.recipient);
      const attempt = (as: { uid: number; gid: number }) =>
        restoreSafeKeyFromEscrow({
          client,
          recoveryKey,
          recipient: host.recipient,
          keyGeneration: 1,
          directory,
          owner: as,
        });
      // The code differs between kernels (EPERM, or EINVAL under gVisor); it must throw.
      await expect(attempt({ uid: owner.uid + 1, gid: owner.gid })).rejects.toThrow();
      expect((await attempt(owner)).status).toBe('restored');
    },
  );

  it('keeps a different key already on the volume and reports the secrets as lost', async () => {
    const { recoveryKey, host } = await generateBackupKeys();
    await escrowFor(host.recipient);
    await writeFile(join(directory, 'safe-master.key'), Buffer.alloc(32, 7));
    const outcome = await restoreSafeKeyFromEscrow({
      client,
      recoveryKey,
      recipient: host.recipient,
      keyGeneration: 1,
      directory,
      owner,
    });
    expect(outcome.status).toBe('failed');
    expect(await readFile(join(directory, 'safe-master.key'))).toEqual(Buffer.alloc(32, 7));
  });

  // Only host-side causes may block acceptance; a value the Safe refuses never changes.
  it('reports a generation the Safe refuses instead of blocking acceptance', async () => {
    const { recoveryKey, host } = await generateBackupKeys();
    await escrowFor(host.recipient);
    const outcome = await restoreSafeKeyFromEscrow({
      client,
      recoveryKey,
      recipient: host.recipient,
      keyGeneration: 0,
      directory,
      owner,
    });
    expect(outcome.status).toBe('failed');
  });

  // The escrow opens with the recovery key; the Safe pins what the restored backup uses.
  it('decides by the recovery key and pins the restored installation recipient', async () => {
    const { recoveryKey, host } = await generateBackupKeys();
    await escrowFor(host.recipient);
    const restoredRecipient = (await generateBackupKeys()).host.recipient;
    const outcome = await restoreSafeKeyFromEscrow({
      client,
      recoveryKey,
      recipient: restoredRecipient,
      keyGeneration: 2,
      directory,
      owner,
    });
    expect(outcome.status).toBe('restored');
    expect(JSON.parse(await readFile(join(directory, 'safe-escrow.json'), 'utf8'))).toMatchObject({
      recipient: restoredRecipient,
      keyGeneration: 2,
    });
  });
});
