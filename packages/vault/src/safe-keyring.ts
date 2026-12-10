import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
  type KeyObject,
} from 'node:crypto';
import { link, open, readFile, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { XWing } from '@noble/post-quantum/hybrid.js';
import { Encrypter } from 'age-encryption';
import {
  SAFE_SECRET_VALUE_MAX_BYTES,
  canonicalJson,
  SAFE_IMPORT_UPGRADE_LABEL,
  safeImportBindingText,
  safeImportKdfInfo,
  safeImportUpgradeProofText,
  safeSecretAad,
  type SafeHybridImportKey,
  type SafeImportBinding,
  type SafeImportEnvelope,
  type SafeImportKey,
  type SafeKeyOwner,
} from '@verity/secret-contracts';
import { isBackupRecipient } from './backup-recipient.js';
import { SafeStateNotMountedError, isMountPoint } from './safe-state-mount.js';

/**
 * The Safe's keys for built-in storage (ADR 0035). The master key never leaves this
 * process: owner keys leave it only wrapped, values only encrypted, and the import key
 * only as its public half.
 */

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** The import key's generation (ADR 0035): it changes only with a new master key. */
const IMPORT_KEY_GENERATION = 1;
const PKCS8_X25519 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const SPKI_X25519 = Buffer.from('302a300506032b656e032100', 'hex');

/** A data key as the Server stores it: wrapped by the master key, bound to its owner. */
export interface WrappedOwnerKey {
  keyId: string;
  wrapped: string;
}

/** A stored value's identity: the fields `safeSecretAad` binds, without the data key. */
export interface SafeValueIdentity {
  id: string;
  projectId: string;
  name: string;
  owner: SafeKeyOwner;
  version: number;
}

export interface SealedValue {
  keyId: string;
  nonce: string;
  ciphertext: string;
}

export interface SafeKeyring {
  /** Non-secret identity of the master key, bound into every wrapped owner key. */
  readonly masterKeyId: string;
  readonly importKey: SafeImportKey;
  /** The hybrid X-Wing import key of ADR 0037, derived from the same master key. */
  readonly hybridImportKey: SafeHybridImportKey;
  /**
   * Proves to an app that pinned {@link importKey} that this Safe holds its private half,
   * bound to {@link hybridImportKey}: base64 HMAC-SHA256 keyed from X25519 with the
   * app's fresh `challenge` (raw public key, base64). See `safeHybridImportKeyAnswerSchema`.
   */
  proveHybridImportKey(challenge: string): string;
  createOwnerKey(owner: SafeKeyOwner): WrappedOwnerKey;
  sealValue(
    value: Uint8Array,
    identity: SafeValueIdentity,
    ownerKey: WrappedOwnerKey,
    /** Only for reproducing the ciphertext of an identical committed import. */
    persistedNonce?: string,
  ): SealedValue;
  /** The caller owns and wipes the returned buffer. */
  openValue(record: SafeValueIdentity & SealedValue, ownerKey: WrappedOwnerKey): Uint8Array;
  /** Decrypts a value the app sealed for the import key; the caller wipes it. */
  openImport(binding: SafeImportBinding, envelope: SafeImportEnvelope): Uint8Array;
  /**
   * The master key encrypted for a native `age` recipient: the backup recovery key's
   * public half (ADR 0035). Whom to encrypt for is the escrow module's decision.
   */
  sealMasterKeyFor(recipient: string): Promise<Uint8Array>;
}

/** A refused key operation; it never says which check failed or carries key material. */
export class SafeKeyringError extends Error {
  constructor() {
    super('The Safe could not use this key or value.');
    this.name = 'SafeKeyringError';
  }
}

/**
 * Reads the master key at `path`, creating it on first start. A new key is written to a
 * temporary file and linked into place, so a crash never leaves a short key behind and
 * two starts racing for the first key end up sharing one. `created` tells the caller to
 * say so: a key created on a volume that already held built-in secrets cannot open them.
 *
 * The directory must exist. Creating it here would put the key on the container's own
 * file system when the state volume is missing, and lose it with the next restart.
 */
export async function loadSafeKeyring(
  path: string,
  options: {
    /** Create a key only in a directory that is its own mount, as the gateway's volume is. */
    requireMountedState?: boolean;
  } = {},
): Promise<{ keyring: SafeKeyring; created: boolean }> {
  const { key, created } = await loadOrCreateMasterKey(path, options.requireMountedState === true);
  try {
    return { keyring: createSafeKeyring(key), created };
  } finally {
    key.fill(0);
  }
}

async function loadOrCreateMasterKey(
  path: string,
  requireMountedState: boolean,
): Promise<{ key: Buffer; created: boolean }> {
  const existing = await readMasterKey(path);
  if (existing !== undefined) return { key: existing, created: false };
  // An existing key is used wherever it lies: refusing it would not bring its values back.
  if (requireMountedState && !(await isMountPoint(dirname(path))))
    throw new SafeStateNotMountedError();
  const temporary = join(dirname(path), `.safe-master-${randomBytes(8).toString('hex')}`);
  const key = randomBytes(KEY_BYTES);
  let kept = false;
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(key);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(temporary, path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const winner = await readMasterKey(path);
      if (winner === undefined) throw new SafeKeyringError();
      return { key: winner, created: false };
    }
    kept = true;
    // Without this a crash could drop the new entry after values were already sealed
    // under the key, and the next start would create another one. Some volume drivers
    // refuse to sync a directory; the key is in place by now, so that is no reason to
    // turn built-in storage off, and the caller still reports the key as created.
    await syncDirectory(dirname(path)).catch(() => undefined);
    return { key, created: true };
  } finally {
    if (!kept) key.fill(0);
    await unlink(temporary).catch(() => undefined);
  }
}

async function syncDirectory(path: string): Promise<void> {
  const directory = await open(path, 'r');
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

async function readMasterKey(path: string): Promise<Buffer | undefined> {
  let raw: Buffer;
  try {
    raw = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
  // A key of any other length is damaged; refusing keeps built-in secrets unreadable
  // instead of silently replacing the key that encrypted them.
  if (raw.length !== KEY_BYTES) {
    raw.fill(0);
    throw new SafeKeyringError();
  }
  return raw;
}

function derive(master: Uint8Array, info: string, bytes: number): Buffer {
  return Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), info, bytes));
}

/**
 * The non-secret identity of a master key. Restore compares it with the escrow record
 * before it hands a recovered key to the Safe.
 */
export function safeMasterKeyId(master: Uint8Array): string {
  if (master.length !== KEY_BYTES) throw new SafeKeyringError();
  const copy = Buffer.from(master);
  try {
    return `msk_${derive(copy, 'verity-safe-master-id/v1', 8).toString('hex')}`;
  } finally {
    copy.fill(0);
  }
}

function deriveClassicImportKey(master: Uint8Array): KeyObject {
  if (master.length !== KEY_BYTES) throw new SafeKeyringError();
  const importSecret = derive(
    master,
    `verity-safe-import-key/v1\ngeneration=${String(IMPORT_KEY_GENERATION)}`,
    KEY_BYTES,
  );
  // The DER copy holds the private seed too; both are wiped once OpenSSL has its own.
  const importDer = Buffer.concat([PKCS8_X25519, importSecret]);
  try {
    return createPrivateKey({ key: importDer, format: 'der', type: 'pkcs8' });
  } finally {
    importDer.fill(0);
    importSecret.fill(0);
  }
}

/** Public import identity for validating a protection-state restore. */
export function safeImportPublicKey(master: Uint8Array): string {
  return rawPublicKey(createPublicKey(deriveClassicImportKey(master))).toString('base64');
}

/** Exported for tests and restore: a keyring over a given 32-byte master key. */
export function createSafeKeyring(master: Uint8Array): SafeKeyring {
  if (master.length !== KEY_BYTES) throw new SafeKeyringError();
  const masterKey = Buffer.from(master);
  const masterKeyId = safeMasterKeyId(masterKey);
  const importPrivate = deriveClassicImportKey(masterKey);
  const importPublic = rawPublicKey(createPublicKey(importPrivate));
  const importKey: SafeImportKey = {
    keyId: `imp_${createHash('sha256').update(importPublic).digest('hex').slice(0, 16)}`,
    publicKey: importPublic.toString('base64'),
  };
  // X-Wing's secret key is its 32-byte seed; it lives as long as the master key copy.
  const hybridSecret = derive(
    masterKey,
    `verity-safe-import-key/v2\ngeneration=${String(IMPORT_KEY_GENERATION)}`,
    KEY_BYTES,
  );
  const hybridPublic = Buffer.from(XWing.keygen(hybridSecret).publicKey);
  const hybridImportKey: SafeHybridImportKey = {
    keyId: `imp_${createHash('sha256').update(hybridPublic).digest('hex').slice(0, 16)}`,
    publicKey: hybridPublic.toString('base64'),
  };

  /** X25519 with the import key; refuses malformed and low-order peers alike. */
  const agree = (peer: Buffer): Buffer => {
    // OpenSSL itself refuses some malformed or low-order keys; every refusal is the
    // same generic error, so the Server learns nothing about which check failed.
    let shared: Buffer;
    try {
      shared = diffieHellman({
        privateKey: importPrivate,
        publicKey: createPublicKey({
          key: Buffer.concat([SPKI_X25519, peer]),
          format: 'der',
          type: 'spki',
        }),
      });
    } catch {
      throw new SafeKeyringError();
    }
    // A low-order peer key yields an all-zero secret every party can compute.
    if (timingSafeEqual(shared, Buffer.alloc(shared.length))) {
      shared.fill(0);
      throw new SafeKeyringError();
    }
    return shared;
  };

  /** The shared secret of an envelope and the public key it was sealed for. */
  const decapsulate = (envelope: SafeImportEnvelope): { shared: Buffer; recipient: Buffer } => {
    const enc = Buffer.from(envelope.enc, 'base64');
    if (envelope.version === 1) return { shared: agree(enc), recipient: importPublic };
    let secret: Uint8Array;
    try {
      // ML-KEM rejects a forged ciphertext implicitly: the secret then opens nothing.
      secret = XWing.decapsulate(enc, hybridSecret);
    } catch {
      throw new SafeKeyringError();
    }
    const shared = Buffer.from(secret);
    secret.fill(0);
    return { shared, recipient: hybridPublic };
  };

  const unwrap = (ownerKey: WrappedOwnerKey, owner: SafeKeyOwner): Buffer =>
    unwrapOwnerKey(masterKey, masterKeyId, ownerKey, owner);

  return {
    masterKeyId,
    importKey,
    hybridImportKey,
    proveHybridImportKey(challenge) {
      const peer = Buffer.from(challenge, 'base64');
      if (peer.length !== KEY_BYTES) throw new SafeKeyringError();
      const shared = agree(peer);
      try {
        const macKey = Buffer.from(
          hkdfSync(
            'sha256',
            shared,
            Buffer.concat([peer, importPublic]),
            SAFE_IMPORT_UPGRADE_LABEL,
            KEY_BYTES,
          ),
        );
        try {
          return createHmac('sha256', macKey)
            .update(safeImportUpgradeProofText(hybridImportKey), 'utf8')
            .digest('base64');
        } finally {
          macKey.fill(0);
        }
      } finally {
        shared.fill(0);
      }
    },
    createOwnerKey(owner) {
      const keyId = `dek_${randomBytes(12).toString('hex')}`;
      const key = randomBytes(KEY_BYTES);
      try {
        return {
          keyId,
          wrapped: seal(masterKey, key, ownerKeyAad(masterKeyId, keyId, owner)).toString('base64'),
        };
      } finally {
        key.fill(0);
      }
    },
    sealValue(value, identity, ownerKey, persistedNonce) {
      if (value.length === 0 || value.length > SAFE_SECRET_VALUE_MAX_BYTES) {
        throw new SafeKeyringError();
      }
      const key = unwrap(ownerKey, identity.owner);
      try {
        const iv = persistedNonce === undefined ? undefined : Buffer.from(persistedNonce, 'base64');
        if (iv !== undefined && iv.length !== IV_BYTES) throw new SafeKeyringError();
        const sealed = seal(key, value, valueAad(identity, ownerKey.keyId), iv);
        return {
          keyId: ownerKey.keyId,
          nonce: sealed.subarray(0, IV_BYTES).toString('base64'),
          ciphertext: sealed.subarray(IV_BYTES).toString('base64'),
        };
      } finally {
        key.fill(0);
      }
    },
    openValue(record, ownerKey) {
      if (record.keyId !== ownerKey.keyId) throw new SafeKeyringError();
      const key = unwrap(ownerKey, record.owner);
      try {
        return openSealed(
          key,
          Buffer.concat([
            Buffer.from(record.nonce, 'base64'),
            Buffer.from(record.ciphertext, 'base64'),
          ]),
          valueAad(record, record.keyId),
        );
      } finally {
        key.fill(0);
      }
    },
    async sealMasterKeyFor(recipient) {
      if (!isBackupRecipient(recipient)) throw new SafeKeyringError();
      const encrypter = new Encrypter();
      encrypter.addRecipient(recipient);
      // age copies the plaintext into its own buffers; this copy is wiped either way.
      const copy = Uint8Array.from(masterKey);
      try {
        return await encrypter.encrypt(copy);
      } finally {
        copy.fill(0);
      }
    },
    openImport(binding, envelope) {
      const expected = envelope.version === 1 ? importKey.keyId : hybridImportKey.keyId;
      if (binding.importKeyId !== expected) throw new SafeKeyringError();
      const { shared, recipient } = decapsulate(envelope);
      try {
        const okm = Buffer.from(
          hkdfSync(
            'sha256',
            shared,
            Buffer.concat([Buffer.from(envelope.enc, 'base64'), recipient]),
            Buffer.from(safeImportKdfInfo(binding, envelope.version), 'utf8'),
            KEY_BYTES + IV_BYTES,
          ),
        );
        try {
          const value = gcmOpen(
            okm.subarray(0, KEY_BYTES),
            okm.subarray(KEY_BYTES),
            Buffer.from(envelope.ciphertext, 'base64'),
            Buffer.from(safeImportBindingText(binding), 'utf8'),
          );
          if (value.length === 0 || value.length > SAFE_SECRET_VALUE_MAX_BYTES) {
            value.fill(0);
            throw new SafeKeyringError();
          }
          return value;
        } finally {
          okm.fill(0);
        }
      } finally {
        shared.fill(0);
      }
    },
  };
}

/**
 * Whether `master` is the key that wrapped `ownerKey` for `owner`. Restore asks this of
 * the snapshot's own data keys before it hands an escrowed key to the Safe: the escrow
 * row's key ID is recorded by the Server beside the envelope, so only the data keys
 * show which key actually sealed the snapshot's values. The unwrapped key is wiped.
 */
export function safeMasterKeyOpensOwnerKey(
  master: Uint8Array,
  ownerKey: WrappedOwnerKey,
  owner: SafeKeyOwner,
): boolean {
  if (master.length !== KEY_BYTES) return false;
  try {
    unwrapOwnerKey(master, safeMasterKeyId(master), ownerKey, owner).fill(0);
    return true;
  } catch {
    return false;
  }
}

function ownerKeyAad(masterKeyId: string, keyId: string, owner: SafeKeyOwner): Buffer {
  return Buffer.from(
    `verity-safe-owner-key/v1\n${canonicalJson({ keyId, masterKeyId, owner: ownerFields(owner) })}`,
    'utf8',
  );
}

/** The caller owns and wipes the returned data key. */
function unwrapOwnerKey(
  master: Uint8Array,
  masterKeyId: string,
  ownerKey: WrappedOwnerKey,
  owner: SafeKeyOwner,
): Buffer {
  const key = openSealed(
    master,
    Buffer.from(ownerKey.wrapped, 'base64'),
    ownerKeyAad(masterKeyId, ownerKey.keyId, owner),
  );
  if (key.length !== KEY_BYTES) {
    key.fill(0);
    throw new SafeKeyringError();
  }
  return key;
}

function valueAad(identity: SafeValueIdentity, keyId: string): Buffer {
  return Buffer.from(
    safeSecretAad({
      id: identity.id,
      projectId: identity.projectId,
      name: identity.name,
      owner: identity.owner,
      version: identity.version,
      keyId,
    }),
    'utf8',
  );
}

function ownerFields(owner: SafeKeyOwner): SafeKeyOwner {
  return owner.kind === 'project'
    ? { kind: 'project', projectId: owner.projectId }
    : { kind: 'person', personId: owner.personId };
}

function rawPublicKey(key: KeyObject): Buffer {
  const spki = key.export({ format: 'der', type: 'spki' });
  return Buffer.from(spki.subarray(spki.length - KEY_BYTES));
}

/** `iv(12) || ciphertext || tag(16)`, AES-256-GCM with a random IV. */
function seal(
  key: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array,
  iv = randomBytes(IV_BYTES),
): Buffer {
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  return Buffer.concat([iv, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}

function openSealed(key: Uint8Array, sealed: Uint8Array, aad: Uint8Array): Buffer {
  if (sealed.length < IV_BYTES + TAG_BYTES) throw new SafeKeyringError();
  return gcmOpen(key, sealed.subarray(0, IV_BYTES), sealed.subarray(IV_BYTES), aad);
}

/** `ciphertext || tag(16)` under `key` and `iv`; any mismatch is one generic error. */
function gcmOpen(key: Uint8Array, iv: Uint8Array, sealed: Uint8Array, aad: Uint8Array): Buffer {
  if (sealed.length < TAG_BYTES) throw new SafeKeyringError();
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
    const head = decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES));
    try {
      return Buffer.concat([head, decipher.final()]);
    } finally {
      head.fill(0);
    }
  } catch {
    throw new SafeKeyringError();
  }
}
