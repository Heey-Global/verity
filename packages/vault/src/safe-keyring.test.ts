import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SafeImportBinding, SafeImportEnvelope } from '@verity/secret-contracts';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  SafeKeyringError,
  createSafeKeyring,
  loadSafeKeyring,
  safeMasterKeyOpensOwnerKey,
  type SafeValueIdentity,
} from './safe-keyring.js';
import { sealForSafe, sealForSafeHybrid } from './safe-import-test-seal.js';

const master = new Uint8Array(32).fill(1);
const projectOwner = { kind: 'project', projectId: 'shop' } as const;
const identity: SafeValueIdentity = {
  id: 'sec_1',
  projectId: 'shop',
  name: 'API_KEY',
  owner: projectOwner,
  version: 1,
};
const text = (value: Uint8Array) => Buffer.from(value).toString('utf8');

describe('master key file', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'safe-keyring-'));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('is created once, private to the Safe, and kept across starts', async () => {
    const path = join(dir, 'safe-master.key');
    const first = await loadSafeKeyring(path);
    expect(first.created).toBe(true);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    expect((await readFile(path)).length).toBe(32);
    const second = await loadSafeKeyring(path);
    expect(second.created).toBe(false);
    expect(second.keyring.masterKeyId).toBe(first.keyring.masterKeyId);
    expect(second.keyring.importKey).toEqual(first.keyring.importKey);
  });

  // Without its volume the Safe must not keep a key on the container's file system:
  // values imported under it would be lost with the next restart.
  it('does not create a missing state directory', async () => {
    await expect(loadSafeKeyring(join(dir, 'missing', 'safe-master.key'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  // The image ships the directory empty, so it exists even without the volume; the
  // deployed gateway must still refuse to put a fresh key into the container layer.
  it('creates no key in a directory that is not its own mount when asked not to', async () => {
    const path = join(dir, 'safe-master.key');
    await expect(loadSafeKeyring(path, { requireMountedState: true })).rejects.toMatchObject({
      code: 'state volume not mounted',
    });
    await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    // A key already there is used: refusing it would not bring its values back.
    const created = await loadSafeKeyring(path);
    const again = await loadSafeKeyring(path, { requireMountedState: true });
    expect(again.keyring.masterKeyId).toBe(created.keyring.masterKeyId);
  });

  // Two gateway starts racing for the first key must not each keep a different one:
  // values sealed under the loser's key would be unreadable after the next restart.
  it('settles a race between first starts on one key', async () => {
    const path = join(dir, 'safe-master.key');
    const loads = await Promise.all(Array.from({ length: 4 }, () => loadSafeKeyring(path)));
    expect(new Set(loads.map((load) => load.keyring.masterKeyId)).size).toBe(1);
    expect(loads.filter((load) => load.created)).toHaveLength(1);
  });

  // Replacing a damaged key would make every built-in secret unreadable without a word.
  it('refuses a damaged key instead of replacing it', async () => {
    const path = join(dir, 'safe-master.key');
    await writeFile(path, Buffer.alloc(31, 7));
    await expect(loadSafeKeyring(path)).rejects.toBeInstanceOf(SafeKeyringError);
    expect((await readFile(path)).length).toBe(31);
  });
});

describe('import key', () => {
  // Apps pin this key per instance. A change in its derivation would make every app
  // report a changed key after an update, the warning reserved for tampering.
  it('keeps its derivation from the master key', () => {
    const keyring = createSafeKeyring(master);
    expect(keyring.masterKeyId).toBe('msk_7790500203aa99e9');
    expect(keyring.importKey).toEqual({
      keyId: 'imp_8d745821792d6ca2',
      publicKey: 'nFrrThfee8BYSRTQRh6RLZcMo12eDwlN1ldMLt0ITDI=',
    });
  });
});

describe('stored values', () => {
  const keyring = createSafeKeyring(master);
  const ownerKey = keyring.createOwnerKey(projectOwner);
  const sealed = keyring.sealValue(Buffer.from('sk_live_1'), identity, ownerKey);

  it('opens what it sealed', () => {
    expect(text(keyring.openValue({ ...identity, ...sealed }, ownerKey))).toBe('sk_live_1');
  });

  const moved: Record<string, Partial<SafeValueIdentity>> = {
    'another secret': { id: 'sec_2' },
    'another project': { projectId: 'website' },
    'another name': { name: 'OTHER_KEY' },
    'another version': { version: 2 },
  };
  // The Server sends the record's key ID with the value; a relabelled ID must not open it.
  it('refuses a value relabelled with another data key ID', () => {
    expect(() =>
      keyring.openValue(
        { ...identity, ...sealed, keyId: 'dek_other' },
        { ...ownerKey, keyId: 'dek_other' },
      ),
    ).toThrow(SafeKeyringError);
  });

  it("refuses another project's data key in place of this project's", () => {
    const otherKey = keyring.createOwnerKey({ kind: 'project', projectId: 'website' });
    expect(() =>
      keyring.openValue({ ...identity, ...sealed }, { ...otherKey, keyId: sealed.keyId }),
    ).toThrow(SafeKeyringError);
  });

  it.each(Object.entries(moved))('refuses ciphertext moved to %s', (_label, change) => {
    expect(() => keyring.openValue({ ...identity, ...sealed, ...change }, ownerKey)).toThrow(
      SafeKeyringError,
    );
  });

  it("refuses another owner's key, even with this record's key ID", () => {
    const person = { kind: 'person', personId: 'anna' } as const;
    const personKey = keyring.createOwnerKey(person);
    expect(() =>
      keyring.openValue({ ...identity, ...sealed }, { ...personKey, keyId: sealed.keyId }),
    ).toThrow(SafeKeyringError);
    // The owner key itself is bound to its owner: relabelling the record does not help.
    expect(() => keyring.openValue({ ...identity, ...sealed, owner: person }, ownerKey)).toThrow(
      SafeKeyringError,
    );
  });

  it('refuses an owner key wrapped by another master key', () => {
    const other = createSafeKeyring(new Uint8Array(32).fill(2));
    expect(() => other.openValue({ ...identity, ...sealed }, ownerKey)).toThrow(SafeKeyringError);
  });

  it('refuses an empty or oversized value', () => {
    expect(() => keyring.sealValue(new Uint8Array(0), identity, ownerKey)).toThrow(
      SafeKeyringError,
    );
    expect(() => keyring.sealValue(new Uint8Array(64 * 1024 + 1), identity, ownerKey)).toThrow(
      SafeKeyringError,
    );
  });
});

describe('imports', () => {
  const keyring = createSafeKeyring(master);
  const binding: SafeImportBinding = {
    projectId: 'shop',
    secretId: 'sec_1',
    name: 'API_KEY',
    owner: projectOwner,
    version: 1,
    importKeyId: keyring.importKey.keyId,
  };

  it('opens a value the app sealed for the import key', () => {
    const envelope = sealForSafe(keyring.importKey.publicKey, binding, Buffer.from('sk_live_2'));
    expect(text(keyring.openImport(binding, envelope))).toBe('sk_live_2');
  });

  // The Server forwards the binding; one it changed must not decrypt.
  it.each([
    ['secret', { secretId: 'sec_2' }],
    ['project', { projectId: 'website', owner: { kind: 'project', projectId: 'website' } }],
    ['name', { name: 'OTHER_KEY' }],
    ['version', { version: 2 }],
    ['owner', { owner: { kind: 'person', personId: 'anna' } }],
  ] as const)('refuses an import redirected to another %s', (_label, change) => {
    const envelope = sealForSafe(keyring.importKey.publicKey, binding, Buffer.from('v'));
    expect(() => keyring.openImport({ ...binding, ...change }, envelope)).toThrow(SafeKeyringError);
  });

  it('refuses an import for another import key', () => {
    const envelope = sealForSafe(keyring.importKey.publicKey, binding, Buffer.from('v'));
    expect(() => keyring.openImport({ ...binding, importKeyId: 'imp_other' }, envelope)).toThrow(
      SafeKeyringError,
    );
  });

  // A low-order point gives an all-zero shared secret that anyone can compute.
  it('refuses a low-order ephemeral key', () => {
    const envelope = sealForSafe(keyring.importKey.publicKey, binding, Buffer.from('v'));
    expect(() =>
      keyring.openImport(binding, { ...envelope, enc: Buffer.alloc(32).toString('base64') }),
    ).toThrow(SafeKeyringError);
  });

  it('refuses an empty value', () => {
    const envelope = sealForSafe(keyring.importKey.publicKey, binding, new Uint8Array(0));
    expect(() => keyring.openImport(binding, envelope)).toThrow(SafeKeyringError);
  });
});

/** Shared with the app's tests, so the two implementations cannot drift apart unnoticed. */
const vector = JSON.parse(
  readFileSync(
    new URL('../../secret-contracts/test-vectors/safe-import-v2.json', import.meta.url),
    'utf8',
  ),
) as {
  masterKey: string;
  classicKey: unknown;
  hybridKey: { keyId: string; publicKey: string };
  binding: SafeImportBinding;
  value: string;
  envelope: SafeImportEnvelope;
  challenge: string;
  proof: string;
};

describe('hybrid imports (ADR 0037)', () => {
  const keyring = createSafeKeyring(master);
  const binding: SafeImportBinding = {
    projectId: 'shop',
    secretId: 'sec_1',
    name: 'API_KEY',
    owner: projectOwner,
    version: 1,
    importKeyId: keyring.hybridImportKey.keyId,
  };

  // As for the X25519 key: a changed derivation would look like tampering on every device.
  it('derives both import keys from the master key, as in the shared vector', () => {
    expect(Buffer.from(master).toString('hex')).toBe(vector.masterKey);
    expect(keyring.importKey).toEqual(vector.classicKey);
    expect(keyring.hybridImportKey).toEqual(vector.hybridKey);
    expect(text(keyring.openImport(vector.binding, vector.envelope))).toBe(vector.value);
    expect(keyring.proveHybridImportKey(vector.challenge)).toBe(vector.proof);
  });

  it('opens a value sealed for the hybrid key from the ADR alone', () => {
    const envelope = sealForSafeHybrid(
      keyring.hybridImportKey.publicKey,
      binding,
      Buffer.from('sk_live_3'),
    );
    expect(text(keyring.openImport(binding, envelope))).toBe('sk_live_3');
    for (const change of [
      { secretId: 'sec_2' },
      { version: 2 },
      { owner: { kind: 'person', personId: 'anna' } } as const,
    ])
      expect(() => keyring.openImport({ ...binding, ...change }, envelope)).toThrow(
        SafeKeyringError,
      );
  });

  // The envelope version decides the key; another key ID or a forged capsule opens nothing.
  it('refuses a mixed-up key ID or a changed capsule', () => {
    const envelope = sealForSafeHybrid(
      keyring.hybridImportKey.publicKey,
      binding,
      Buffer.from('v'),
    );
    expect(() =>
      keyring.openImport({ ...binding, importKeyId: keyring.importKey.keyId }, envelope),
    ).toThrow(SafeKeyringError);
    const classic = sealForSafe(keyring.importKey.publicKey, binding, Buffer.from('v'));
    expect(() => keyring.openImport(binding, classic)).toThrow(SafeKeyringError);
    const enc = Buffer.from(envelope.enc, 'base64');
    for (const index of [0, enc.length - 1]) {
      const changed = Buffer.from(enc);
      changed[index] = changed[index]! ^ 1;
      expect(() =>
        keyring.openImport(binding, { ...envelope, enc: changed.toString('base64') }),
      ).toThrow(SafeKeyringError);
    }
    // Both malformed lengths and a low-order X25519 component must fail through the Safe API.
    const lowOrder = Buffer.from(enc);
    lowOrder.fill(0, lowOrder.length - 32);
    for (const malformed of [enc.subarray(1), Buffer.concat([enc, Buffer.alloc(1)]), lowOrder])
      expect(() =>
        keyring.openImport(binding, { ...envelope, enc: malformed.toString('base64') }),
      ).toThrow(SafeKeyringError);
  });

  it('proves the X25519 key per challenge and refuses a low-order one', () => {
    const other = Buffer.from(vector.challenge, 'base64');
    other[0] = other[0]! ^ 2;
    expect(keyring.proveHybridImportKey(other.toString('base64'))).not.toBe(vector.proof);
    expect(
      createSafeKeyring(new Uint8Array(32).fill(2)).proveHybridImportKey(vector.challenge),
    ).not.toBe(vector.proof);
    expect(() => keyring.proveHybridImportKey(Buffer.alloc(32).toString('base64'))).toThrow(
      SafeKeyringError,
    );
    expect(() => keyring.proveHybridImportKey('AAAA')).toThrow(SafeKeyringError);
  });
});

describe('safeMasterKeyOpensOwnerKey', () => {
  const master = new Uint8Array(32).fill(1);
  const project = { kind: 'project' as const, projectId: 'p1' };

  it('opens a data key only for the key and owner that wrapped it', () => {
    const wrapped = createSafeKeyring(master).createOwnerKey(project);
    expect(safeMasterKeyOpensOwnerKey(master, wrapped, project)).toBe(true);
    expect(safeMasterKeyOpensOwnerKey(new Uint8Array(32).fill(2), wrapped, project)).toBe(false);
    expect(safeMasterKeyOpensOwnerKey(master, wrapped, { kind: 'person', personId: 'p1' })).toBe(
      false,
    );
    expect(safeMasterKeyOpensOwnerKey(master, { ...wrapped, keyId: 'dek_other' }, project)).toBe(
      false,
    );
  });

  it('answers false for malformed input instead of throwing', () => {
    const wrapped = createSafeKeyring(master).createOwnerKey(project);
    expect(safeMasterKeyOpensOwnerKey(master, { ...wrapped, wrapped: 'AA==' }, project)).toBe(
      false,
    );
    expect(safeMasterKeyOpensOwnerKey(new Uint8Array(16), wrapped, project)).toBe(false);
  });
});
