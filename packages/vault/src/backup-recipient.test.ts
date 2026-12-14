import {
  generateHybridIdentity,
  generateX25519Identity,
  identityToRecipient,
} from 'age-encryption';
import { expect, it } from 'vitest';
import { isBackupRecipient } from './backup-recipient.js';

it('accepts native recipients and rejects unsupported types and damaged hybrid checksums', async () => {
  expect(isBackupRecipient(await identityToRecipient(await generateX25519Identity()))).toBe(true);
  const hybrid = await identityToRecipient(await generateHybridIdentity());
  expect(isBackupRecipient(hybrid)).toBe(true);
  expect(isBackupRecipient(hybrid.slice(0, -1) + (hybrid.endsWith('q') ? 'p' : 'q'))).toBe(false);
  for (const recipient of [
    'age1tag1example',
    'age1tagpq1example',
    'age1plugin1example',
    'passphrase',
  ]) {
    expect(isBackupRecipient(recipient)).toBe(false);
  }
});
