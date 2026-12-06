import { mkdtemp, readFile, rm } from 'node:fs/promises';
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
});
