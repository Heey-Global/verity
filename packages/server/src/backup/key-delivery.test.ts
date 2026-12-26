import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createRecoveryKeyTransportKey,
  openRecoveryKey,
  recoveryKeyProof,
  sealRecoveryKey,
} from '@verity/vault';
import { ProbeTransportKeys, SealedKeyRecord } from './key-delivery.js';
import { BackupSetup } from './setup.js';

const generation = (keyGeneration: number, recipient: string) => ({
  installationId: '1f0e4a0e-2b8f-4a7e-9d3c-5b6a7c8d9e0f',
  keyGeneration,
  host: { recipient },
});

describe('sealed key evidence', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'sealed-key-'));
  });
  afterEach(() => rm(root, { recursive: true, force: true }));

  it('covers exactly the recorded generation until revoked', async () => {
    const record = new SealedKeyRecord(root);
    const current = generation(2, 'age1pq1current');
    expect(await record.covers(current)).toBe(false);
    await record.record(current);
    expect(await record.covers(current)).toBe(true);
    expect(await record.covers(generation(3, 'age1pq1current'))).toBe(false);
    // An abandoned setup may reuse the number, never the recipient.
    expect(await record.covers(generation(2, 'age1pq1other'))).toBe(false);
    await record.record(generation(3, 'age1pq1next'));
    expect(await record.covers(current)).toBe(true);
    await record.settle(current, false);
    expect(await record.covers(current)).toBe(false);
    await writeFile(join(root, 'sealed-key-2'), '{');
    expect(await record.covers(current)).toBe(false);
  });
});

describe('setup offers', () => {
  const setup = () => new BackupSetup(() => Promise.resolve(false));

  it('sends a sealed key only and accepts the proof of its receipt', async () => {
    const offers = setup();
    const app = createRecoveryKeyTransportKey();
    const offer = await offers.begin(app.publicKey);
    expect(offer.recoveryKey).toBeUndefined();
    const recoveryKey = openRecoveryKey(app, 'offer', offer.id, offer.sealedRecoveryKey!);
    expect(JSON.stringify(offer)).not.toContain(recoveryKey);
    const commits: boolean[] = [];
    const commit = (_host: unknown, sealed: () => boolean) => {
      commits.push(sealed());
      return Promise.resolve();
    };
    for (const proof of [recoveryKeyProof(randomUUID(), recoveryKey), '', 'ab'])
      await expect(offers.confirm(offer.id, { proof }, commit)).rejects.toThrow('does not match');
    await offers.confirm(offer.id, { proof: recoveryKeyProof(offer.id, recoveryKey) }, commit);
    expect(commits).toEqual([true]);
  });

  // An older app, or a key sent back in the clear, must never pass for a sealed transfer.
  it('does not count a key that travelled in the clear as sealed', async () => {
    const commits: boolean[] = [];
    const commit = (_host: unknown, sealed: () => boolean) => {
      commits.push(sealed());
      return Promise.resolve();
    };
    const plain = setup();
    const offer = await plain.begin();
    await plain.confirm(offer.id, { proof: recoveryKeyProof(offer.id, offer.recoveryKey) }, commit);
    const returned = setup();
    const app = createRecoveryKeyTransportKey();
    const sealed = await returned.begin(app.publicKey);
    await returned.confirm(
      sealed.id,
      openRecoveryKey(app, 'offer', sealed.id, sealed.sealedRecoveryKey!),
      commit,
    );
    // The key stays exposed when the attempt that sent it in the clear fails.
    const retried = setup();
    const again = await retried.begin(app.publicKey);
    const key = openRecoveryKey(app, 'offer', again.id, again.sealedRecoveryKey!);
    await expect(
      retried.confirm(again.id, key, () => Promise.reject(new Error('disk'))),
    ).rejects.toThrow('disk');
    await retried.confirm(again.id, { proof: recoveryKeyProof(again.id, key) }, commit);
    // Nor does it matter whether the attempt got as far as the confirmation.
    const refused = setup();
    const third = await refused.begin(app.publicKey);
    const sent = openRecoveryKey(app, 'offer', third.id, third.sealedRecoveryKey!);
    refused.expose('another key');
    refused.expose(sent);
    await refused.confirm(third.id, { proof: recoveryKeyProof(third.id, sent) }, commit);
    const during = setup();
    const fourth = await during.begin(app.publicKey);
    const late = openRecoveryKey(app, 'offer', fourth.id, fourth.sealedRecoveryKey!);
    await during.confirm(
      fourth.id,
      { proof: recoveryKeyProof(fourth.id, late) },
      (_host, sealed) => {
        expect(sealed()).toBe(true);
        during.expose(late);
        return commit(_host, sealed);
      },
    );
    expect(commits).toEqual([false, false, false, false, false]);
  });
});

describe('restore test keys', () => {
  it('opens one key once and before it expires', () => {
    let now = 0;
    const keys = new ProbeTransportKeys(() => now);
    const first = keys.create();
    const sealed = sealRecoveryKey(first.publicKey, 'probe', first.id, 'saved');
    expect(keys.open(first.id, sealed)).toBe('saved');
    expect(() => keys.open(first.id, sealed)).toThrow('Unknown restore test key');
    const late = keys.create();
    now = late.expiresAt;
    expect(() =>
      keys.open(late.id, sealRecoveryKey(late.publicKey, 'probe', late.id, 'saved')),
    ).toThrow('Unknown restore test key');
  });

  it('keeps a bounded number of keys', () => {
    const keys = new ProbeTransportKeys();
    const all = Array.from({ length: 9 }, () => keys.create());
    const open = (key: (typeof all)[number]) =>
      keys.open(key.id, sealRecoveryKey(key.publicKey, 'probe', key.id, 'saved'));
    expect(() => open(all[0]!)).toThrow('Unknown restore test key');
    expect(open(all[8]!)).toBe('saved');
  });
});
