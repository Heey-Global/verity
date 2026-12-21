import { verify } from 'node:crypto';

import { deviceApprovalSigningText, type DeviceSignedApproval } from '@verity/secret-contracts';

/** Whether `approval` is signed by the raw P-256 point `publicKey`, as the Safe checks it. */
export function signedBy(publicKey: string, approval: DeviceSignedApproval): boolean {
  const raw = Buffer.from(publicKey, 'base64url');
  if (raw.length !== 65 || raw[0] !== 4) return false;
  try {
    return verify(
      'sha256',
      Buffer.from(deviceApprovalSigningText(approval.statement)),
      {
        key: {
          kty: 'EC',
          crv: 'P-256',
          x: raw.subarray(1, 33).toString('base64url'),
          y: raw.subarray(33).toString('base64url'),
        },
        format: 'jwk',
        dsaEncoding: 'ieee-p1363',
      },
      Buffer.from(approval.signature, 'base64url'),
    );
  } catch {
    return false;
  }
}
