import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SafeKeyEscrowEvent, SafeKeyEscrowRecord } from '@verity/store';
import { generateHybridIdentity, generateIdentity, identityToRecipient } from 'age-encryption';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  safeKeyEscrowPinPath,
  secretHttpSocketPath,
  startSecretHttpServer,
  type SecretHttpServer,
} from '@verity/vault';
import { createSafeKeyring } from '@verity/vault/testing';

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
    discardUnless: (fingerprint) => {
      if (current === undefined || current.recipientFingerprint === fingerprint)
        return Promise.resolve(false);
      current = undefined;
      return Promise.resolve(true);
    },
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
  // Backup setup asks this before it creates a hybrid recovery key: a Safe that predates
  // ADR 0037 would refuse to escrow for it, leaving the secrets out of every backup.
  it('reports hybrid support only for a Safe that offers it, and escrows for it', async () => {
    const records = memoryRecords();
    const missing = createSafeKeyEscrowSync({
      socketPath: secretHttpSocketPath(join(root, 'absent.sock')),
      records,
      log: () => undefined,
    });
    expect(await missing.acceptsHybrid()).toBe(false);
    const without = createSafeKeyEscrowSync({
      socketPath: await startSafe(false),
      records,
      log: () => undefined,
    });
    expect(await without.acceptsHybrid()).toBe(false);
    await server?.close();
    const sync = createSafeKeyEscrowSync({
      socketPath: await startSafe(true),
      records,
      log: () => undefined,
    });
    expect(await sync.acceptsHybrid()).toBe(true);
    const hybrid = await identityToRecipient(await generateHybridIdentity());
    await sync.sync(hybrid, 1);
    expect(await sync.status(hybrid, 1)).toMatchObject({ current: true, refused: false });
  });

  it('stores the escrow once and reports it current for the recovery key', async () => {
    const socketPath = await startSafe(true);
    const records = memoryRecords();
    const log: string[] = [];
    const sync = createSafeKeyEscrowSync({ socketPath, records, log: (line) => log.push(line) });
    const first = await recipient();
    await sync.sync(first, 1);
    await sync.sync(first, 1);
    expect(records.events_.map((event) => event.reason)).toEqual(['initial']);
    expect(await sync.status(first, 1)).toMatchObject({ current: true, replacedAt: null });
    // Another generation or recipient means the recovery key changed without an escrow.
    expect(await sync.status(first, 2)).toMatchObject({ current: false });
    expect(await sync.status(await recipient(), 1)).toMatchObject({ current: false });
    expect(log).toEqual([]);
  });

  it('shows a replacement and keeps refusing a lower generation', async () => {
    const socketPath = await startSafe(true);
    const records = memoryRecords();
    const log: string[] = [];
    const sync = createSafeKeyEscrowSync({ socketPath, records, log: (line) => log.push(line) });
    await sync.sync(await recipient(), 1);
    const second = await recipient();
    await sync.sync(second, 2);
    const status = await sync.status(second, 2);
    expect(status).toMatchObject({ current: true });
    expect(status?.replacedAt).toEqual(expect.any(Number));
    expect(log).toEqual([expect.stringContaining('replaced recovery key')]);

    const refused = await recipient();
    await sync.sync(refused, 2);
    expect(await sync.status(refused, 2)).toMatchObject({ current: false, refused: true });
    expect(log.at(-1)).toContain('refused');
    expect(records.events_).toHaveLength(2);
    // The refused request named another recipient, so the stored escrow goes with it.
    expect(await records.current()).toBeUndefined();
  });

  // The Safe pins the new recipient before its answer reaches the Server. If that
  // answer is lost, the retry reads `unchanged`; the notice must survive anyway.
  it('records a replacement whose first answer was lost', async () => {
    const socketPath = await startSafe(true);
    const records = memoryRecords();
    const sync = createSafeKeyEscrowSync({ socketPath, records, log: () => undefined });
    await sync.sync(await recipient(), 1);
    const record = records.record.bind(records);
    records.record = () => Promise.reject(new Error('database unavailable'));
    const second = await recipient();
    await sync.sync(second, 2);
    expect(await sync.status(second, 2)).toMatchObject({ current: false, refused: false });
    records.record = record;
    await sync.sync(second, 2);
    expect(records.events_.map((event) => event.reason)).toEqual(['replacement', 'initial']);
    expect((await sync.status(second, 2))?.replacedAt).toEqual(expect.any(Number));
  });

  it('reports a Safe that stores secrets but cannot escrow them', async () => {
    const socketPath = secretHttpSocketPath(join(root, 'control.sock'));
    server = await startSecretHttpServer({
      socketPath,
      keyring: createSafeKeyring(new Uint8Array(32).fill(3)),
      resolveSecret: () => Promise.reject(new Error('unused')),
    });
    const sync = createSafeKeyEscrowSync({
      socketPath,
      records: memoryRecords(),
      log: () => undefined,
    });
    const only = await recipient();
    await sync.sync(only, 1);
    expect(await sync.status(only, 1)).toMatchObject({ current: false, refused: false });
  });

  // After a restore the Safe is pinned to the recovery key and answers `unchanged`, but
  // the database still holds the snapshot's escrow under the old installation's key
  // generation: the next snapshot must carry one for the restored installation.
  it('records the restored generation although the Safe reports it unchanged', async () => {
    const socketPath = await startSafe(true);
    const records = memoryRecords();
    const sync = createSafeKeyEscrowSync({ socketPath, records, log: () => undefined });
    const restored = await recipient();
    await sync.sync(restored, 3);
    await sync.sync(restored, 1);
    expect((await records.current())?.keyGeneration).toBe(1);
    expect(records.events_.map((event) => event.reason)).toEqual(['unchanged', 'initial']);
    expect(await sync.status(restored, 1)).toMatchObject({ current: true, replacedAt: null });
  });

  it('reports nothing for a Safe without built-in storage', async () => {
    const socketPath = await startSafe(false);
    const records = memoryRecords();
    const sync = createSafeKeyEscrowSync({ socketPath, records, log: () => undefined });
    // An escrow left from a replaced recovery key must leave the next snapshot even
    // when the Safe has nothing to escrow now.
    await records.record({
      reason: 'initial',
      masterKeyId: 'msk_0000000000000000',
      keyGeneration: 1,
      recipientFingerprint: '0'.repeat(64),
      envelope: 'eA==',
    });
    const only = await recipient();
    await sync.sync(only, 2);
    expect(await sync.status(only, 2)).toBeUndefined();
    expect(await records.current()).toBeUndefined();
  });

  it('reports unreadable records as a missing escrow only where one is expected', async () => {
    const records = memoryRecords();
    records.current = () => Promise.reject(new Error('database unavailable'));
    const quiet = createSafeKeyEscrowSync({
      socketPath: join(root, 'missing.sock'),
      records,
      log: () => undefined,
    });
    const first = await recipient();
    expect(await quiet.status(first, 1)).toBeUndefined();
    await quiet.sync(first, 1);
    expect(await quiet.status(first, 1)).toMatchObject({ current: false });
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
    const replaced = await recipient();
    await sync.sync(replaced, 2);
    expect(await sync.status(replaced, 2)).toMatchObject({ current: false, escrowedAt: null });
    expect(log).toEqual([expect.stringContaining('could not be escrowed')]);
    // The escrow for the earlier recovery key must not ride along into the next snapshot.
    expect(await records.current()).toBeUndefined();
  });

  // An upgraded installation whose gateway never comes up has nothing stored yet; the
  // status must still say that stored secrets are missing from the backup.
  it('reports a missing escrow when the Safe was never reached', async () => {
    const sync = createSafeKeyEscrowSync({
      socketPath: join(root, 'missing.sock'),
      records: memoryRecords(),
      log: () => undefined,
    });
    const first = await recipient();
    expect(await sync.status(first, 1)).toBeUndefined();
    await sync.sync(first, 1);
    expect(await sync.status(first, 1)).toEqual({
      escrowedAt: null,
      current: false,
      replacedAt: null,
      refused: false,
    });
  });
});
