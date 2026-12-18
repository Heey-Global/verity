import { describe, expect, it } from 'vitest';
import {
  base64Url,
  bindingProofMessage,
  enrollmentProofMessage,
  installationProof,
} from './installation-proof.js';

// The same vector is pinned in packages/server/src/installation-proof.test.ts and
// was produced with Node's own Ed25519. If either side changes the message by a
// byte, the server refuses every proof and re-paired devices quietly stay
// duplicated again — nothing else would fail.
const VECTOR = {
  input: { serverId: 'srv_vector', enrollmentId: 'e'.repeat(32), code: 'c'.repeat(43) },
  message:
    'verity-installation-proof-v1\nenroll-app\nsrv_vector\neeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee\nDEnYkjBpb_PAMcpaEopOEh41ib-HLBf6BEh-0MwkXSE',
  secret: new Uint8Array(32).fill(7),
  publicKey: '6kpsY-KcUgq-9VB7Ey7F-ZVHdq6-vnuSQh7qaRRG0iw',
  signature:
    'GWnGHCEGxMEplL9UaqLJcFBrRcX5E-LTxYJTDzCwa8GSvW4nkrs0GvFOnjF1KfLKvvI3IwPy7X8gd9LJZkRDBQ',
};

describe('installation proof', () => {
  it('produces exactly the message and signature the server verifies', () => {
    const message = enrollmentProofMessage({ ...VECTOR.input, browser: false });
    expect(message).toBe(VECTOR.message);
    expect(installationProof(VECTOR.secret, message)).toEqual({
      publicKey: VECTOR.publicKey,
      signature: VECTOR.signature,
    });
  });

  it('keeps browser, app and binding proofs apart', () => {
    const app = enrollmentProofMessage({ ...VECTOR.input, browser: false });
    const browser = enrollmentProofMessage({ ...VECTOR.input, browser: true });
    expect(browser).not.toBe(app);
    expect(bindingProofMessage({ serverId: 'srv_vector', deviceId: 'device' })).toBe(
      'verity-installation-proof-v1\nbind\nsrv_vector\ndevice',
    );
  });

  it('encodes base64url without padding', () => {
    for (const length of [0, 1, 2, 3, 31, 32, 64]) {
      const bytes = Uint8Array.from({ length }, (_, i) => (i * 37 + 250) % 256);
      expect(base64Url(bytes)).toBe(Buffer.from(bytes).toString('base64url'));
    }
  });

  it('refuses a secret of the wrong size', () => {
    expect(() => installationProof(new Uint8Array(16), 'x')).toThrow();
  });
});
