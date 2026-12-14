import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { SafeKeyEscrowStore } from '@verity/store';
import {
  recipientFingerprint,
  releaseSecretValue,
  safeMasterKeyId,
  startSecretHttpServer,
} from '@verity/vault';
import { createSafeKeyring } from '@verity/vault/testing';
import { sql } from 'kysely';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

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

async function escrowFor(
  recipient: string,
  key: Uint8Array = master,
  recordedKeyId: string = safeMasterKeyId(master),
): Promise<void> {
  const keyring = createSafeKeyring(key);
  await new SafeKeyEscrowStore(ctx.db).record({
    reason: 'initial',
    masterKeyId: recordedKeyId,
    keyGeneration: 3,
    recipientFingerprint: recipientFingerprint(recipient),
    envelope: Buffer.from(await keyring.sealMasterKeyFor(recipient)).toString('base64'),
  });
}

describe('stored secrets on a restored host', () => {
  it.each([false, true])(
    'restores the escrowed key for the recovery key that opens the snapshot (hybrid: %s)',
    async (hybrid) => {
      const { recoveryKey, host } = await generateBackupKeys(hybrid);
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
      expect(restored).toMatchObject({ status: 'restored', protectionPending: true });
      expect(await readFile(join(directory, 'safe-master.key'))).toEqual(Buffer.from(master));
      // The new installation's generation, not the snapshot's, is what the Safe pins.
      expect(JSON.parse(await readFile(join(directory, 'safe-escrow.json'), 'utf8'))).toMatchObject(
        {
          recipient: host.recipient,
          keyGeneration: 1,
        },
      );
    },
  );

  it('holds Safe Doppler delivery after restoring a backup with no built-in secrets or escrow', async () => {
    const { recoveryKey, host } = await generateBackupKeys();
    expect(
      await restoreSafeKeyFromEscrow({
        client,
        recoveryKey,
        recipient: host.recipient,
        keyGeneration: 1,
        directory,
        owner,
      }),
    ).toEqual({ status: 'none', secrets: 0, protectionPending: true });
    const socketPath = join(directory, 'http.sock');
    const resolveSecret = vi.fn(async () => Buffer.from('doppler-fixture'));
    const server = await startSecretHttpServer({
      socketPath,
      keyring: createSafeKeyring(master),
      approvalStatePath: join(directory, 'safe-approvals.json'),
      resolveSecret,
    });
    try {
      await expect(
        releaseSecretValue({
          socketPath,
          projectId: 'stopped-project',
          source: {
            dopplerProject: 'doppler',
            dopplerConfig: 'production',
            secretName: 'TOKEN',
            token: 'test-token',
          },
        }),
      ).rejects.toMatchObject({ reason: 'damaged' });
      expect(resolveSecret).not.toHaveBeenCalled();
    } finally {
      await server.close();
    }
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

  /**
   * ADR 0035 security review: the escrow row's key ID is the Server's own record, so a
   * Server compromised before the backup can escrow a key it knows under a matching ID.
   * Only the snapshot's data keys show which key really sealed its values.
   */
  describe('checks the escrowed key against the snapshot data keys', () => {
    async function seedDataKeys(...keys: { master: Uint8Array; owner: 'p1' | 'lena' }[]) {
      await ctx.db
        .insertInto('users')
        .values({ id: 'lena', role: 'member', status: 'active' })
        .execute();
      await ctx.store.upsertProject({
        id: 'p1',
        owner: 'acme',
        repo: 'p1',
        containerName: 'dev-acme-p1',
        state: 'active',
      });
      for (const entry of keys) {
        const keyOwner =
          entry.owner === 'p1'
            ? { kind: 'project' as const, projectId: 'p1' }
            : { kind: 'person' as const, personId: 'lena' };
        const wrapped = createSafeKeyring(entry.master).createOwnerKey(keyOwner);
        await ctx.db
          .insertInto('safe_owner_keys')
          .values({
            key_id: wrapped.keyId,
            project_id: keyOwner.kind === 'project' ? keyOwner.projectId : null,
            person_id: keyOwner.kind === 'person' ? keyOwner.personId : null,
            wrapped: wrapped.wrapped,
          })
          .execute();
      }
    }
    const restore = async (recoveryKey: string, recipient: string) =>
      restoreSafeKeyFromEscrow({
        client,
        recoveryKey,
        recipient,
        keyGeneration: 1,
        directory,
        owner,
      });

    it('restores the key that opens the snapshot project and personal data keys', async () => {
      const { recoveryKey, host } = await generateBackupKeys();
      await seedDataKeys({ master, owner: 'p1' }, { master, owner: 'lena' });
      await escrowFor(host.recipient);
      expect((await restore(recoveryKey, host.recipient)).status).toBe('restored');
    });

    it('refuses a forged escrow whose record matches its own key', async () => {
      const { recoveryKey, host } = await generateBackupKeys();
      await seedDataKeys({ master, owner: 'p1' });
      const forged = new Uint8Array(32).fill(9);
      // Envelope and recorded ID agree, so the record check alone would pass this.
      await escrowFor(host.recipient, forged, safeMasterKeyId(forged));
      expect((await restore(recoveryKey, host.recipient)).status).toBe('failed');
      await expect(readFile(join(directory, 'safe-master.key'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
    });

    // A Safe that lost its volume and created a new key leaves data keys of the lost
    // one in the database; the current key must still come back with its own values.
    it('restores the current key beside data keys of a key that was lost', async () => {
      const { recoveryKey, host } = await generateBackupKeys();
      const lost = new Uint8Array(32).fill(9);
      await seedDataKeys({ master: lost, owner: 'p1' }, { master, owner: 'lena' });
      await escrowFor(host.recipient);
      expect((await restore(recoveryKey, host.recipient)).status).toBe('restored');
    });

    // The operator must hear it while they can still decline the snapshot.
    it('reports a forged escrow already in the trial', async () => {
      const { recoveryKey, host } = await generateBackupKeys();
      await seedDataKeys({ master, owner: 'p1' });
      const forged = new Uint8Array(32).fill(9);
      await escrowFor(host.recipient, forged, safeMasterKeyId(forged));
      expect(await inspectSafeKeyEscrow(client, recoveryKey)).toEqual({
        status: 'failed',
        secrets: 0,
      });
      await escrowFor(host.recipient);
      expect((await inspectSafeKeyEscrow(client, recoveryKey)).status).toBe('restorable');
    });

    // The residual ADR 0035 states: with no data key there is nothing to tell the
    // real key from another, and no stored value is lost by accepting either.
    it('accepts any self-consistent escrow when the snapshot holds no data key', async () => {
      const { recoveryKey, host } = await generateBackupKeys();
      const other = new Uint8Array(32).fill(9);
      await escrowFor(host.recipient, other, safeMasterKeyId(other));
      expect((await restore(recoveryKey, host.recipient)).status).toBe('restored');
    });

    // A read that fails must stop acceptance for a retry, not pass as a refused key.
    it('throws when the data keys cannot be read', async () => {
      const { recoveryKey, host } = await generateBackupKeys();
      await seedDataKeys({ master, owner: 'p1' });
      await escrowFor(host.recipient);
      const failing = {
        query: async <R extends object>(text: string) => {
          if (text.includes('FROM safe_owner_keys')) throw new Error('connection lost');
          return client.query<R>(text);
        },
      };
      await expect(inspectSafeKeyEscrow(failing, recoveryKey)).rejects.toThrow('connection lost');
      await expect(
        restoreSafeKeyFromEscrow({
          client: failing,
          recoveryKey,
          recipient: host.recipient,
          keyGeneration: 1,
          directory,
          owner,
        }),
      ).rejects.toThrow('connection lost');
    });
  });
});
