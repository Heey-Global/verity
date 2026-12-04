import { describe, expect, it } from 'vitest';

import { createSpillCipher } from './spill-cipher.js';

// Envelopes written by `@verity/store`'s `createSecretCipher` before the gateway
// moved into this package. Existing deployments hold spill files in exactly this
// form; if the format drifts, an upgraded gateway cannot read its recovery cache
// and silently starts without the credential it was holding.
// Fixed, public test key material: the same 32 bytes in both accepted encodings.
const KEY_BYTES = Buffer.from(Array.from({ length: 32 }, (_, index) => (index % 16) * 0x11));
const HEX_KEY = KEY_BYTES.toString('hex');
const BASE64_KEY = KEY_BYTES.toString('base64');
const CLAUDE_SPILL =
  'enc:v1:r7uMzwwCKcKTy5o9UK34fBMmUZaMpezerClKcNsg+Oi6wSttVPafS/BdU3SAXYF4ZDIa4w1PSOILS96Q2FCDZBiR7WhyzmyxSQVEoGzQ';
const CODEX_SPILL =
  'enc:v1:AOgrYeayEDWsRmAlIboYQxFO84YVDkniKDhOOadUkW63RGqqwkztIo63Td205DiCEjcBaRVDBEibQaUABOsPE5/o1rR+EMZPiMySInaoOUksZLJQNWDtgRogIyRqIhj20dk=';

describe('spill cipher', () => {
  it('reads envelopes the store cipher wrote, with hex and base64 keys', () => {
    expect(JSON.parse(createSpillCipher(HEX_KEY).decrypt(CLAUDE_SPILL))).toEqual({
      version: 1,
      accessToken: 'fixture-claude-token',
    });
    expect(JSON.parse(createSpillCipher(BASE64_KEY).decrypt(CODEX_SPILL))).toEqual({
      version: 2,
      sourceRevision: 'rev-1',
      authJson: '{"fixture":true}',
    });
  });

  it('round-trips under a fresh IV and rejects a tampered envelope', () => {
    const cipher = createSpillCipher(HEX_KEY);
    const first = cipher.encrypt('payload');
    expect(first).toMatch(/^enc:v1:/);
    expect(cipher.encrypt('payload')).not.toBe(first);
    expect(cipher.decrypt(first)).toBe('payload');
    const raw = Buffer.from(first.slice('enc:v1:'.length), 'base64');
    raw[raw.length - 1] = (raw[raw.length - 1] ?? 0) ^ 1;
    expect(() => cipher.decrypt(`enc:v1:${raw.toString('base64')}`)).toThrow();
    expect(() => createSpillCipher('ff'.repeat(32)).decrypt(first)).toThrow();
  });

  it('rejects key material that is not 32 bytes', () => {
    expect(() => createSpillCipher('00'.repeat(31))).toThrow(/32 bytes/);
    expect(() => createSpillCipher(Buffer.alloc(16).toString('base64'))).toThrow(/32 bytes/);
  });
});
