import { describe, expect, it } from 'vitest';
import {
  BROKERED_SECRET_REFERENCE,
  SAFE_IMPORT_LABEL,
  SAFE_SECRET_VALUE_MAX_BYTES,
  safeImportBindingText,
  safeImportKdfInfo,
  safeImportBindingSchema,
  safeImportEnvelopeSchema,
  safeSecretAad,
  safeSecretNameSchema,
  safeSecretRecordSchema,
  type SafeImportBinding,
  type SafeSecretBinding,
} from './index.js';

/** Valid standard base64 of `bytes` zero bytes. */
const base64 = (bytes: number) =>
  'A'.repeat(Math.floor(bytes / 3) * 4) + ['', 'AA==', 'AAA='][bytes % 3];

const record = {
  id: 'sec_1',
  projectId: 'shop',
  name: 'STRIPE_SECRET_KEY',
  usage: 'code',
  owner: { kind: 'project', projectId: 'shop' },
  createdBy: 'anna',
  sharedWith: ['website'],
  version: 1,
  keyId: 'dek_shop_1',
  nonce: base64(12),
  ciphertext: base64(48),
  createdAt: '2026-12-05T10:00:00.000Z',
  updatedAt: '2026-12-05T10:00:00.000Z',
  updatedBy: 'anna',
};

describe('safeSecretRecordSchema', () => {
  it('accepts a project secret and an owner secret encrypted for the person who chose it', () => {
    expect(safeSecretRecordSchema.safeParse(record).success).toBe(true);
    // Max, not the creator Anna, switched it to "Only me"; the history stays Anna's.
    expect(
      safeSecretRecordSchema.safeParse({
        ...record,
        usage: 'owner',
        owner: { kind: 'person', personId: 'max' },
        updatedBy: 'max',
      }).success,
    ).toBe(true);
  });

  // A record whose key owner does not follow its rule means a rule change skipped the
  // re-encryption: an "Only me" value would still open with the project's key.
  it.each([
    ['owner rule under the project key', { usage: 'owner' }],
    ['project rule under a person key', { owner: { kind: 'person', personId: 'anna' } }],
    ['another project key', { owner: { kind: 'project', projectId: 'website' } }],
  ])('rejects %s', (_label, change) => {
    expect(safeSecretRecordSchema.safeParse({ ...record, ...change }).success).toBe(false);
  });

  it('rejects sharing with the own project or twice with one project', () => {
    expect(safeSecretRecordSchema.safeParse({ ...record, sharedWith: ['shop'] }).success).toBe(
      false,
    );
    expect(
      safeSecretRecordSchema.safeParse({ ...record, sharedWith: ['website', 'website'] }).success,
    ).toBe(false);
  });

  // The minimum counts bytes from the padded length; unpadded input would miscount it.
  it('accepts only padded ciphertext', () => {
    expect(
      safeSecretRecordSchema.safeParse({ ...record, ciphertext: base64(20).replace(/=+$/, '') })
        .success,
    ).toBe(false);
  });

  it('rejects ciphertext shorter than one byte and its tag', () => {
    expect(safeSecretRecordSchema.safeParse({ ...record, ciphertext: base64(16) }).success).toBe(
      false,
    );
    expect(safeSecretRecordSchema.safeParse({ ...record, ciphertext: base64(17) }).success).toBe(
      true,
    );
  });

  it('has no field that could hold a plaintext value', () => {
    expect(safeSecretRecordSchema.safeParse({ ...record, value: 'sk_live' }).success).toBe(false);
  });
});

describe('safeSecretNameSchema', () => {
  // Agents reach a built-in secret by the plain `NAME` reference of ADR 0031. A name the
  // store accepts but the reference grammar reads differently could never be used.
  it.each(['A', 'API_KEY', 'X9_Y', 'A'.repeat(128)])('%s is a plain reference', (name) => {
    expect(safeSecretNameSchema.safeParse(name).success).toBe(true);
    const match = BROKERED_SECRET_REFERENCE.exec(name);
    expect(match?.slice(1)).toEqual([undefined, undefined, name]);
  });

  it.each(['', 'api_key', '1KEY', 'shop/prd/KEY', 'A-B', 'A'.repeat(129)])('rejects %j', (name) => {
    expect(safeSecretNameSchema.safeParse(name).success).toBe(false);
  });
});

describe('safeSecretAad', () => {
  const binding: SafeSecretBinding = {
    id: 'sec_1',
    projectId: 'shop',
    name: 'API_KEY',
    owner: { kind: 'person', personId: 'anna' },
    version: 2,
    keyId: 'dek_1',
  };
  const changes: Record<keyof SafeSecretBinding, Partial<SafeSecretBinding>> = {
    id: { id: 'sec_2' },
    projectId: { projectId: 'website' },
    name: { name: 'OTHER_KEY' },
    owner: { owner: { kind: 'person', personId: 'max' } },
    version: { version: 3 },
    keyId: { keyId: 'dek_2' },
  };

  // Each bound field must change the bytes; a field left out lets ciphertext move there.
  it.each(Object.keys(changes) as (keyof SafeSecretBinding)[])('binds %s', (field) => {
    expect(safeSecretAad({ ...binding, ...changes[field] })).not.toEqual(safeSecretAad(binding));
  });

  // The Safe writes values with these bytes; a change makes every stored value unreadable.
  it('keeps its fixed encoding, without extra owner properties', () => {
    const owner = { kind: 'person' as const, personId: 'anna', note: 'from a row' };
    expect(safeSecretAad({ ...binding, owner })).toBe(
      'verity-safe-secret/v1\n{"id":"sec_1","keyId":"dek_1","name":"API_KEY","owner":{"kind":"person","personId":"anna"},"projectId":"shop","version":2}',
    );
  });

  it('does not depend on property order', () => {
    const reordered = Object.fromEntries(Object.entries(binding).reverse()) as SafeSecretBinding;
    expect(safeSecretAad(reordered)).toEqual(safeSecretAad(binding));
  });
});

describe('safe import', () => {
  const binding: SafeImportBinding = {
    projectId: 'shop',
    secretId: 'sec_1',
    name: 'API_KEY',
    owner: { kind: 'project', projectId: 'shop' },
    version: 1,
    importKeyId: 'imp_1',
  };

  it('accepts the requesting person as owner of an Only me import', () => {
    expect(
      safeImportBindingSchema.safeParse({ ...binding, owner: { kind: 'person', personId: 'anna' } })
        .success,
    ).toBe(true);
  });

  // Otherwise the Safe would encrypt an import under another project's data key.
  it("rejects another project's key owner", () => {
    expect(
      safeImportBindingSchema.safeParse({
        ...binding,
        owner: { kind: 'project', projectId: 'website' },
      }).success,
    ).toBe(false);
  });

  it('binds every field the app and the Safe agree on', () => {
    expect(safeImportBindingSchema.safeParse(binding).success).toBe(true);
    for (const field of Object.keys(safeImportBindingSchema.shape)) {
      const changed = {
        ...binding,
        [field]:
          field === 'owner'
            ? { kind: 'person', personId: 'anna' }
            : field === 'version'
              ? 2
              : field === 'name'
                ? 'OTHER'
                : 'other',
      };
      expect(safeImportBindingText(changed), field).not.toEqual(safeImportBindingText(binding));
    }
  });

  // The app and the Safe land separately; both derive the key from this exact text.
  it('derives the HKDF info from the label and the binding text', () => {
    expect(safeImportKdfInfo(binding)).toBe(
      `${SAFE_IMPORT_LABEL}\n${safeImportBindingText(binding)}`,
    );
    expect(safeImportKdfInfo(binding)).toBe(
      'verity-safe-import/v1\n{"importKeyId":"imp_1","name":"API_KEY","owner":{"kind":"project","projectId":"shop"},"projectId":"shop","secretId":"sec_1","version":1}',
    );
  });

  // Version 2 uses its own label, so its keys never coincide with version 1's.
  it('separates the hybrid import by its label', () => {
    expect(safeImportKdfInfo(binding, 2)).toBe(
      `verity-safe-import/v2\n${safeImportBindingText(binding)}`,
    );
  });

  it('ties each envelope version to its suite and capsule size', () => {
    const hybrid = {
      version: 2,
      suite: 'XWING-HKDF-SHA256-AES256GCM',
      enc: base64(1120),
      ciphertext: base64(40),
    };
    expect(safeImportEnvelopeSchema.safeParse(hybrid).success).toBe(true);
    for (const change of [
      { enc: base64(32) },
      { enc: base64(1119) },
      { suite: 'X25519-HKDF-SHA256-AES256GCM' },
      { version: 1 },
    ])
      expect(safeImportEnvelopeSchema.safeParse({ ...hybrid, ...change }).success).toBe(false);
  });

  it('accepts only a 32-byte ephemeral key and bounded ciphertext', () => {
    // Same length as 32 bytes, but the last character leaves padding bits set: not a
    // canonical encoding, which a plain length check would admit.
    expect(
      safeImportEnvelopeSchema.safeParse({
        version: 1,
        suite: 'X25519-HKDF-SHA256-AES256GCM',
        enc: `${'A'.repeat(42)}B=`,
        ciphertext: base64(40),
      }).success,
    ).toBe(false);
    for (const bytes of [31, 33]) {
      expect(
        safeImportEnvelopeSchema.safeParse({
          version: 1,
          suite: 'X25519-HKDF-SHA256-AES256GCM',
          enc: base64(bytes),
          ciphertext: base64(40),
        }).success,
        `${bytes} bytes`,
      ).toBe(false);
    }
    const envelope = {
      version: 1,
      suite: 'X25519-HKDF-SHA256-AES256GCM',
      enc: base64(32),
      ciphertext: base64(40),
    };
    expect(safeImportEnvelopeSchema.safeParse(envelope).success).toBe(true);
    // Base64 counts in 3-byte blocks; the Safe checks the exact size after decrypting.
    const largest = SAFE_SECRET_VALUE_MAX_BYTES + 16;
    expect(
      safeImportEnvelopeSchema.safeParse({ ...envelope, ciphertext: base64(largest) }).success,
    ).toBe(true);
    expect(
      safeImportEnvelopeSchema.safeParse({ ...envelope, ciphertext: base64(largest + 3) }).success,
    ).toBe(false);
    expect(safeImportEnvelopeSchema.safeParse({ ...envelope, suite: 'P256' }).success).toBe(false);
  });
});
