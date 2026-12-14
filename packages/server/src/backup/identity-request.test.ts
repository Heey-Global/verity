import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { confirmRecoveryKey, generateBackupKeys } from './crypto.js';
import { BackupDestination } from './destination.js';
import { backupHelperSupportsHybrid, requestBackupIdentity } from './identity-request.js';
import { BackupSetup } from './setup.js';
import { writeBackupIdentityFixture } from './testing.js';

it('rejects a previous recipient receipt, publishes only public input and aborts waiting', async () => {
  const root = await mkdtemp(join(tmpdir(), 'backup-request-'));
  let destination: BackupDestination | undefined;
  try {
    const installationId = randomUUID();
    const { host } = await generateBackupKeys();
    await writeBackupIdentityFixture(root, host, installationId);
    const target = join(root, 'target');
    const requests = join(root, 'requests');
    await mkdir(join(target, 'identity'), { recursive: true });
    await mkdir(requests);
    const targetId = randomUUID();
    await writeFile(join(target, '.verity-backup-target'), targetId);
    destination = await BackupDestination.open(target, targetId);
    const receiptPath = join(target, 'identity', `${installationId}-ca-key-k1`);
    await writeFile(receiptPath, await readFile(join(root, 'ca.age')));
    const options = {
      requestRoot: requests,
      destination,
      installationId,
      keyGeneration: 1,
      recipient: host.recipient,
      certificate: await readFile(join(root, 'identity/tls-ca-cert.pem')),
      signal: AbortSignal.timeout(5000),
    };
    expect(await requestBackupIdentity(options)).toContain(`${installationId}-ca-key-k1`);
    const { host: other } = await generateBackupKeys();
    await expect(
      requestBackupIdentity({
        ...options,
        recipient: other.recipient,
        signal: AbortSignal.timeout(150),
      }),
    ).rejects.toThrow();
    expect(JSON.parse(await readFile(join(requests, 'recipient.json'), 'utf8'))).toEqual({
      recipient: other.recipient,
      keyGeneration: 1,
    });
    // A cancelled wait releases the process lock for a subsequent valid request.
    await expect(requestBackupIdentity(options)).resolves.toContain(`${installationId}-ca-key-k1`);
  } finally {
    await destination?.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('chooses a hybrid recovery key only when the installed helper advertises support', async () => {
  const root = await mkdtemp(join(tmpdir(), 'backup-capability-'));
  try {
    const setup = new BackupSetup(
      async () => false,
      Date.now,
      false,
      () => backupHelperSupportsHybrid(root),
    );
    const legacy = await setup.begin();
    await setup.confirm(legacy.id, legacy.recoveryKey, async (host) => {
      expect(host.recipient).toHaveLength(62);
      await confirmRecoveryKey(legacy.recoveryKey, host);
    });
    await symlink('supported', join(root, 'hybrid-age-v1'));
    const hybrid = await setup.begin();
    await setup.confirm(hybrid.id, hybrid.recoveryKey, async (host) => {
      expect(host.recipient).toMatch(/^age1pq1/);
      expect(host.recipient).toHaveLength(1959);
      await confirmRecoveryKey(hybrid.recoveryKey, host);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
