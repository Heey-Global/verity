// Secrets stored in Verity across a restore (ADR 0035): the source snapshot carries the
// Safe master key escrowed for the recovery key, and the accepted host's new gateway
// volume must hold exactly that key before the Safe first starts.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { recipientFingerprint, safeMasterKeyId } from '/app/packages/vault/dist/index.js';
import { Encrypter } from '/app/node_modules/age-encryption/dist/index.js';

/** Escrows a new master key for the recipient, as a running Server keeps it; returns its digest. */
export async function seedSafeKeyEscrow(pool, recipient) {
  const key = randomBytes(32);
  const encrypter = new Encrypter();
  encrypter.addRecipient(recipient);
  await pool.query(
    'INSERT INTO safe_key_escrow(id,master_key_id,key_generation,recipient_fingerprint,envelope) VALUES (1,$1,1,$2,$3)',
    [
      safeMasterKeyId(key),
      recipientFingerprint(recipient),
      Buffer.from(await encrypter.encrypt(key)).toString('base64'),
    ],
  );
  const digest = createHash('sha256').update(key).digest('hex');
  key.fill(0);
  return digest;
}

/** The restore reported the key as restored, and the gateway volume holds that very key. */
export async function assertRestoredSafeKey({ exec, stateRoot, job, project, input }) {
  assert.deepEqual(JSON.parse(await readFile(join(stateRoot, job.id, 'safe-key'), 'utf8')), {
    status: 'restored',
    secrets: 0,
    protectionPending: true,
  });
  const { stdout } = await exec('docker', [
    'run',
    '--rm',
    '--network',
    'none',
    '--user',
    '1000:1000',
    '--mount',
    `type=volume,src=${project}_verity-agent-gateway-state,dst=/state,readonly`,
    '--entrypoint',
    'sha256sum',
    job.verified.image,
    '/state/safe-master.key',
  ]);
  assert.equal(stdout.split(' ')[0], input.safeMasterKeySha256);
}
