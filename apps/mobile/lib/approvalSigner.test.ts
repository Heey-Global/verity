import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';

import {
  approvalSignatureFromDer,
  approvalSignerAvailability,
  createApprovalSigningKey,
  signApprovalText,
} from './approvalSigner';

const mockAvailability = jest.fn();
const mockCreateKey = jest.fn();
const mockSign = jest.fn();
const mockDigest = jest.fn();
const mockDeleteKey = jest.fn();
jest.mock('expo-modules-core', () => ({
  requireOptionalNativeModule: () => ({
    availability: mockAvailability,
    createKey: mockCreateKey,
    sign: mockSign,
    deleteKey: mockDeleteKey,
  }),
}));
jest.mock('expo-crypto', () => ({
  CryptoDigestAlgorithm: { SHA256: 'SHA-256' },
  digest: (...args: unknown[]) => mockDigest(...args),
}));

it('passes the canonical text to the native signer and returns the Safe signature format', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const text = 'verity-device-approval-v1\n{"message":"Zürich"}';
  const payload = Buffer.from(text, 'utf8');
  mockSign.mockResolvedValue(sign('sha256', payload, privateKey).toString('base64'));
  const raw = Buffer.from(await signApprovalText('key-handle', text), 'base64url');

  expect(mockSign).toHaveBeenCalledWith('key-handle', text);
  expect(raw).toHaveLength(64);
  expect(verify('sha256', payload, { key: publicKey, dsaEncoding: 'ieee-p1363' }, raw)).toBe(true);
});

it('identifies the native public key by hashing the uncompressed point', async () => {
  const { publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const point = Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x!, 'base64url'),
    Buffer.from(jwk.y!, 'base64url'),
  ]);
  const hash = createHash('sha256').update(point).digest();
  mockDigest.mockResolvedValue(Uint8Array.from(hash).buffer);
  mockCreateKey.mockResolvedValue({ handle: 'key-handle', publicKey: point.toString('base64') });
  await expect(createApprovalSigningKey()).resolves.toEqual({
    handle: 'key-handle',
    keyId: hash.toString('hex'),
    publicKey: point.toString('base64url'),
  });
  expect(mockDigest).toHaveBeenCalledWith('SHA-256', Uint8Array.from(point));
});

it('removes a newly created key when its returned public key is invalid', async () => {
  mockCreateKey.mockResolvedValue({ handle: 'invalid-key-handle', publicKey: 'BA==' });
  mockDeleteKey.mockResolvedValue(undefined);
  await expect(createApprovalSigningKey()).rejects.toThrow('Invalid P-256 public key');
  expect(mockDeleteKey).toHaveBeenCalledWith('invalid-key-handle');
});

it('left-pads short integers and strips the DER sign byte', () => {
  const der = Uint8Array.from([0x30, 7, 2, 1, 1, 2, 2, 0, 0x80]);
  const raw = Buffer.from(approvalSignatureFromDer(der), 'base64url');
  const expected = Buffer.alloc(64);
  expected[31] = 1;
  expected[63] = 0x80;
  expect(raw).toEqual(expected);
});

it.each([
  [0x30, 6, 2, 1, 0x80, 2, 1, 1],
  [0x30, 7, 2, 2, 0, 1, 2, 1, 1],
  [0x30, 6, 2, 1, 0, 2, 1, 1],
  [0x30, 7, 2, 1, 1, 2, 1, 1, 0],
])('rejects malformed DER (%j)', (...bytes) => {
  expect(() => approvalSignatureFromDer(Uint8Array.from(bytes))).toThrow('Invalid P-256 signature');
});

it('explains why the device cannot sign', async () => {
  mockAvailability.mockResolvedValue('biometrics_not_enrolled');
  await expect(approvalSignerAvailability()).resolves.toEqual({
    available: false,
    message: 'Set up biometrics on this device to sign approvals.',
  });
});
