import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  deviceApprovalRequestPreimage,
  deviceApprovalSigningText,
  devicePublicKeySchema,
  deviceSignatureSchema,
  type BrokeredHttpRequest,
  type TrustedCliRequest,
  type DeviceApprovalStatement,
} from '@verity/secret-contracts';

/**
 * The device approval vector of ADR 0038, checked with the crypto the Safe will use. The
 * app signs in secure hardware and cannot run this test; it shares the vector instead, so
 * a change of the encoding on either side shows up here before an approval is refused.
 */
const vector = JSON.parse(
  readFileSync(
    new URL('../../secret-contracts/test-vectors/device-approval-v1.json', import.meta.url),
    'utf8',
  ),
) as {
  publicKey: string;
  keyId: string;
  statement: DeviceApprovalStatement;
  signingText: string;
  signature: string;
  request: { kind: 'http'; value: BrokeredHttpRequest; preimage: string; sha256: string };
  cliRequest: { kind: 'cli'; value: TrustedCliRequest; preimage: string; sha256: string };
};

const sha256 = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

/** The raw uncompressed point as a key, and `r || s` signatures, as the Safe will verify. */
function verifies(publicKey: string, text: string, signature: string): boolean {
  const raw = Buffer.from(publicKey, 'base64url');
  // The point alone would accept the key under any first byte, each with its own key ID.
  if (raw.length !== 65 || raw[0] !== 4) return false;
  const key = createPublicKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: raw.subarray(1, 33).toString('base64url'),
      y: raw.subarray(33).toString('base64url'),
    },
  });
  return verify(
    'sha256',
    Buffer.from(text, 'utf8'),
    { key, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url'),
  );
}

describe('device approval vector (ADR 0038)', () => {
  it('encodes the statement to the recorded text, which the recorded signature covers', () => {
    expect(deviceApprovalSigningText(vector.statement)).toBe(vector.signingText);
    expect(verifies(vector.publicKey, vector.signingText, vector.signature)).toBe(true);
  });

  it('refuses the same point under another first byte', () => {
    const raw = Buffer.from(vector.publicKey, 'base64url');
    raw[0] = 5;
    const respelled = raw.toString('base64url');
    expect(devicePublicKeySchema.safeParse(respelled).success).toBe(false);
    expect(verifies(respelled, vector.signingText, vector.signature)).toBe(false);
  });

  it('derives the key ID from the raw point, not from a DER or base64 form', () => {
    expect(sha256(Buffer.from(vector.publicKey, 'base64url'))).toBe(vector.keyId);
    expect(vector.statement.deviceKeyId).toBe(vector.keyId);
  });

  it('fails the signature for every changed field', () => {
    // A change that still verified would let the Server swap what the person approved.
    const changes: Record<string, unknown>[] = [
      { host: 'evil.example.com' },
      {
        secrets: [
          {
            alias: vector.request.value.secretAlias,
            ownerProjectId: 'shop',
            valueSha256: 'c'.repeat(64),
            secretId: 'sec_1',
            version: 1,
          },
        ],
      },
      {
        secrets: [
          {
            alias: vector.request.value.secretAlias,
            ownerProjectId: 'shop',
            valueSha256: 'c'.repeat(64),
            secretId: 'sec_2',
            version: 2,
          },
        ],
      },
      { requestSha256: 'c'.repeat(64) },
      { projectId: 'other' },
      { safe: 'd'.repeat(64) },
      { approvalId: 'AAECAwQFBgcICQoLDA0OEA' },
      { expiresAt: '2026-12-09T14:34:59Z' },
    ];
    for (const change of changes) {
      const text = deviceApprovalSigningText({ ...vector.statement, ...change });
      expect(verifies(vector.publicKey, text, vector.signature), JSON.stringify(change)).toBe(
        false,
      );
    }
  });

  it('hashes the request preimage to the recorded digest', () => {
    const preimage = deviceApprovalRequestPreimage(vector.request.kind, vector.request.value);
    expect(preimage).toBe(vector.request.preimage);
    expect(sha256(preimage)).toBe(vector.request.sha256);
    expect(vector.statement).toMatchObject({ requestSha256: vector.request.sha256 });
  });

  it('hashes the UTF-8 bytes of a non-ASCII command', () => {
    // An app that hashed another encoding of the same text would get a different digest
    // only when a request leaves ASCII, so the vector carries such a request.
    const preimage = deviceApprovalRequestPreimage(vector.cliRequest.kind, vector.cliRequest.value);
    expect(preimage).toBe(vector.cliRequest.preimage);
    expect(sha256(Buffer.from(preimage, 'utf8'))).toBe(vector.cliRequest.sha256);
  });

  it('accepts what a fresh P-256 key exports and signs', () => {
    // The schemas' exact base64url lengths must fit what real keys produce.
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = privateKey.export({ format: 'jwk' });
    const raw = Buffer.concat([
      Buffer.from([4]),
      Buffer.from(jwk.x ?? '', 'base64url'),
      Buffer.from(jwk.y ?? '', 'base64url'),
    ]);
    const publicKey = raw.toString('base64url');
    expect(devicePublicKeySchema.parse(publicKey)).toBe(publicKey);
    const statement = { ...vector.statement, deviceKeyId: sha256(raw) };
    const text = deviceApprovalSigningText(statement);
    const signature = sign('sha256', Buffer.from(text, 'utf8'), {
      key: privateKey,
      dsaEncoding: 'ieee-p1363',
    }).toString('base64url');
    expect(deviceSignatureSchema.parse(signature)).toBe(signature);
    expect(verifies(publicKey, text, signature)).toBe(true);
  });
});
