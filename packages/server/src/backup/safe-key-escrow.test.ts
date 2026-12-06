import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SafeKeyEscrowEvent, SafeKeyEscrowRecord } from '@verity/store';
import { generateIdentity, identityToRecipient } from 'age-encryption';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createSafeKeyring,
  safeKeyEscrowPinPath,
  secretHttpSocketPath,
  startSecretHttpServer,
  type SecretHttpServer,
} from '@verity/vault';

import { createSafeKeyEscrowSync, type SafeKeyEscrowRecords } from './safe-key-escrow.js';

/** The store's contract in memory: one current escrow, events without envelopes. */
function memoryRecords(): SafeKeyEscrowRecords & { events_: SafeKeyEscrowEvent[] } {
  let current: SafeKeyEscrowRecord | undefined;
  const events: SafeKeyEscrowEvent[] = [];
  return {
    events_: events,
    current: () => Promise.resolve(current),
    record: ({ reason, ...input }) => {
      if (
        current?.masterKeyId === input.masterKeyId &&
        current.keyGeneration === input.keyGeneration &&
        current.recipientFingerprint === input.recipientFingerprint
      )
        return Promise.resolve(false);
      current = { ...input, escrowedAt: new Date() };
      events.unshift({
        reason,
        masterKeyId: input.masterKeyId,
        keyGeneration: input.keyGeneration,
        recipientFingerprint: input.recipientFingerprint,
        recordedAt: new Date(),
      });
      return Promise.resolve(true);
    },
    events: () => Promise.resolve([...events]),
  };
}

let root: string;
let server: SecretHttpServer | undefined;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ske-'));
});
afterEach(async () => {
  await server?.close();
  server = undefined;
  await rm(root, { recursive: true, force: true });
});

async function startSafe(withKey: boolean): Promise<string> {
  const socketPath = secretHttpSocketPath(join(root, 'control.sock'));
  server = await startSecretHttpServer({
    socketPath,
    keyring: withKey ? createSafeKeyring(new Uint8Array(32).fill(3)) : undefined,
    escrowPinPath: withKey ? safeKeyEscrowPinPath(join(root, 'safe-master.key')) : undefined,
    resolveSecret: () => Promise.reject(new Error('unused')),
  });
  return socketPath;
}

const recipient = async () => identityToRecipient(await generateIdentity());

describe('Safe key escrow for backups', () => {
  it('stores the escrow once and reports it current for the recovery key', async () => {
    const socketPath = await startSafe(true);
    const records = memoryRecords();
    const log: string[] = [];
    const sync = createSafeKeyEscrowSync({ socketPath, records, log: (line) => log.push(line) });
    const first = await recipient();
    await sync.sync(first, 1);
    await sync.sync(first, 1);
    expect(records.events_.map((event) => event.reason)).toEqual(['initial']);
    expect(await sync.status(1)).toMatchObject({ current: true, replacedAt: null });
    // A status for another generation means the recovery key changed without an escrow.
    expect(await sync.status(2)).toMatchObject({ current: false });
    expect(log).toEqual([]);
  });

  it('shows a replacement and keeps refusing a lower generation', async () => {
    const socketPath = await startSafe(true);
    const records = memoryRecords();
    const log: string[] = [];
    const sync = createSafeKeyEscrowSync({ socketPath, records, log: (line) => log.push(line) });
    await sync.sync(await recipient(), 1);
    await sync.sync(await recipient(), 2);
    const status = await sync.status(2);
    expect(status).toMatchObject({ current: true });
    expect(status?.replacedAt).toEqual(expect.any(Number));
    expect(log).toEqual([expect.stringContaining('replaced recovery key')]);

    await sync.sync(await recipient(), 2);
    expect(await sync.status(2)).toMatchObject({ current: false });
    expect(log.at(-1)).toContain('refused');
    expect(records.events_).toHaveLength(2);
  });

  it('reports nothing for a Safe without built-in storage', async () => {
    const socketPath = await startSafe(false);
    const records = memoryRecords();
    const sync = createSafeKeyEscrowSync({ socketPath, records, log: () => undefined });
    await sync.sync(await recipient(), 1);
    expect(await sync.status(1)).toBeUndefined();
  });

  it('reports an escrow as not current while the Safe cannot be reached', async () => {
    const records = memoryRecords();
    const log: string[] = [];
    const sync = createSafeKeyEscrowSync({
      socketPath: join(root, 'missing.sock'),
      records,
      log: (line) => log.push(line),
    });
    await records.record({
      reason: 'initial',
      masterKeyId: 'msk_0000000000000000',
      keyGeneration: 1,
      recipientFingerprint: '0'.repeat(64),
      envelope: 'eA==',
    });
    await sync.sync(await recipient(), 1);
    expect(await sync.status(1)).toMatchObject({ current: false });
    expect(log).toEqual([expect.stringContaining('could not be escrowed')]);
  });
});
