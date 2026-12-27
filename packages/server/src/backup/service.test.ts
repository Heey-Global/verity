import { BackupDestination } from './destination.js';
import type { DockerClient } from '../docker.js';
import * as snapshotProbe from './probe.js';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  createRecoveryKeyTransportKey,
  openRecoveryKey,
  recoveryKeyProof,
  sealRecoveryKey,
} from '@verity/vault';
import { BackupService, type BackupServiceOptions } from './service.js';
import { BackupSetupExpiredError } from './setup.js';
import * as identityRequest from './identity-request.js';
import { generateBackupKeys } from './crypto.js';
import { sealCaIdentityReceipt } from './identity-receipt.js';
import { readRevocations } from './revocations.js';
import { writeBackupIdentityFixture } from './testing.js';

vi.mock('node:fs/promises', async (originalImport) => {
  const original = await originalImport<typeof import('node:fs/promises')>();
  return {
    ...original,
    statfs: async (...args: Parameters<typeof original.statfs>) => {
      const result = await original.statfs(...args);
      // Alert transitions use explicit capacity fixtures, independent of host disk usage.
      return {
        ...result,
        blocks: typeof result.bavail === 'bigint' ? result.bavail * 2n : result.bavail * 2,
      };
    },
  };
});

/** A finished probe releases the operation lock a moment after its status changes. */
async function retryBusy<T>(action: () => Promise<T>): Promise<T> {
  return vi.waitFor(action, { timeout: 10000 });
}

it('commits only after identity confirmation, skips abandoned repositories and syncs revocations while paused', async () => {
  const root = await mkdtemp(join(tmpdir(), 'backup-service-'));
  let service: BackupService | undefined;
  const helper = vi.spyOn(identityRequest, 'requestBackupIdentity');
  const probe = vi.spyOn(snapshotProbe, 'probeSnapshot');
  try {
    const installationId = randomUUID();
    const targetId = randomUUID();
    const { host } = await generateBackupKeys();
    await writeBackupIdentityFixture(root, host, installationId);
    const pairing = join(root, 'pairing');
    const destination = join(root, 'destination');
    const identityRequests = join(root, 'requests');
    for (const path of [pairing, destination, identityRequests]) await mkdir(path);
    await writeFile(join(pairing, 'installation-id'), installationId);
    await writeFile(join(pairing, 'backup-postgres-password'), 'a'.repeat(64));
    await writeFile(join(destination, '.verity-backup-target'), targetId);
    let notify: (() => Promise<void>) | undefined;
    const unsubscribe = vi.fn();
    const store = {
      subscribeBackupRevocations: vi.fn((listener: () => Promise<void>) => {
        notify = listener;
        return unsubscribe;
      }),
      setBackupJournaling: vi.fn(async () => undefined),
      backupGitRepositoryKey: vi.fn(async () => randomUUID()),
      listBackupRevocations: vi.fn(
        async () => [] as { id: string; deviceId: string; revokedAt: string }[],
      ),
      acknowledgeBackupRevocation: vi.fn(async () => undefined),
    };
    const connect = vi.fn<BackupServiceOptions['connect']>(async () => {
      throw new Error('Paused capture must not connect');
    });
    const safeKeyEscrow = {
      sync: vi.fn(async () => undefined),
      acceptsHybrid: vi.fn(async () => true),
      status: vi.fn<NonNullable<BackupServiceOptions['safeKeyEscrow']>['status']>(async () => ({
        escrowedAt: null,
        current: false,
        replacedAt: null,
        refused: false,
      })),
    };
    const options: BackupServiceOptions = {
      root,
      probe: {
        docker: { removeContainer: vi.fn(async () => undefined) } as unknown as DockerClient,
        network: 'verity-net',
        tufCachePath: join(root, 'tuf'),
      },
      pairing,
      destination,
      identityRequests,
      identityRoot: join(root, 'identity'),
      image: `ghcr.io/heey-global/verity/verity-server@sha256:${'a'.repeat(64)}`,
      release: 'test',
      schema: '0164',
      architecture: 'amd64',
      connect,
      store,
      onError: vi.fn(),
      safeKeyEscrow,
    };
    service = await BackupService.open(options);
    expect(service).toBeDefined();
    expect(safeKeyEscrow.sync).not.toHaveBeenCalled();
    // Every provisioned installation runs the service; before setup it stays quiet.
    const idle = vi.fn(async () => true);
    service!.setAlertNotifier(idle);
    await expect(service!.tick()).resolves.toBeUndefined();
    expect(idle).not.toHaveBeenCalled();
    expect(await service!.status()).toEqual({ configured: false, alerts: [] });
    // A stale offer reaches the routes as the distinct expiry error, not a wrapped one.
    const stale = await service!.beginSetup();
    await expect(service!.confirmSetup(randomUUID(), stale.recoveryKey)).rejects.toBeInstanceOf(
      BackupSetupExpiredError,
    );
    const candidate = await service!.beginSetup();
    helper.mockRejectedValueOnce(new Error('Helper unavailable'));
    await expect(service!.confirmSetup(candidate.id, candidate.recoveryKey)).rejects.toThrow(
      'Helper unavailable',
    );
    expect(await service!.status()).toEqual({ configured: false, alerts: [] });
    expect(store.setBackupJournaling).not.toHaveBeenCalled();
    helper.mockImplementation(async (request) => {
      const path = join(root, 'confirmed-receipt');
      await writeFile(
        path,
        await sealCaIdentityReceipt(
          {
            recipient: request.recipient,
            installationId: request.installationId,
            keyGeneration: request.keyGeneration,
          },
          await readFile(join(root, 'ca.pem')),
          request.certificate,
        ),
      );
      return path;
    });
    await service!.confirmSetup(candidate.id, candidate.recoveryKey);
    const state = JSON.parse(await readFile(join(root, 'backup-state/state'), 'utf8')) as {
      repositoryNumber: number;
      keyGeneration: number;
    };
    expect(state.repositoryNumber).toBe(2);
    expect(state.keyGeneration).toBe(2);
    expect(JSON.stringify(state)).not.toContain(candidate.recoveryKey);
    // Setup ends with the Safe key escrowed for the recovery key the user just saved.
    const confirmed = JSON.parse(await readFile(join(root, 'backup-state/state'), 'utf8')) as {
      host: { recipient: string };
    };
    await vi.waitFor(() =>
      expect(safeKeyEscrow.sync).toHaveBeenCalledWith(confirmed.host.recipient, 2),
    );
    const status = await service!.status();
    expect(status.secretsKey).toMatchObject({ current: false });
    expect(status.alerts).toContain('secrets-key-not-escrowed');
    // A missing escrow is retried from the status, at most once a minute: paused
    // backups run no capture that would retry it.
    await vi.waitFor(() => expect(safeKeyEscrow.sync).toHaveBeenCalledTimes(2));
    safeKeyEscrow.status.mockResolvedValueOnce({
      escrowedAt: null,
      current: false,
      replacedAt: null,
      refused: true,
    });
    // A refusal needs a host-side decision, so it must not read like a gateway outage.
    expect((await service!.status()).alerts).toEqual(
      expect.arrayContaining(['secrets-key-escrow-refused']),
    );
    expect((await service!.status()).alerts).not.toContain('secrets-key-escrow-refused');
    // Within the minute, further status reads do not ask the Safe again.
    expect(safeKeyEscrow.sync).toHaveBeenCalledTimes(2);
    // A failing escrow status must not take the backup status down with it.
    safeKeyEscrow.status.mockRejectedValueOnce(new Error('database unavailable'));
    const degraded = await service!.status();
    expect(degraded).toMatchObject({ configured: true });
    expect(degraded.secretsKey).toBeUndefined();
    safeKeyEscrow.status.mockResolvedValue({
      escrowedAt: 1,
      current: true,
      replacedAt: null,
      refused: false,
    });
    await service!.setPolicy({ intervalMs: 3600000 });
    await service!.setPaused(true);
    await expect(service!.setPolicy({ intervalMs: 1 })).rejects.toThrow();
    await service!.tick();
    expect(store.listBackupRevocations).toHaveBeenCalledOnce();
    expect(connect).not.toHaveBeenCalled();
    const event = {
      id: randomUUID(),
      deviceId: 'immediately-revoked',
      revokedAt: new Date().toISOString(),
    };
    store.listBackupRevocations.mockResolvedValueOnce([event]);
    await writeFile(
      join(root, 'backup-state/generations', '.pending-' + 'f'.repeat(32)),
      'partial crash write',
    );
    await notify!();
    expect(store.acknowledgeBackupRevocation).toHaveBeenCalledWith(event.id);
    expect(
      (await readRevocations(destination, candidate.recoveryKey)).revokedIds.has(event.deviceId),
    ).toBe(true);
    const repositoryName = installationId + '-r' + state.repositoryNumber;
    await writeFile(
      join(destination, 'repositories', repositoryName, 'snapshots', '1-scheduled'),
      'mocked-authenticated-snapshot',
    );
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let finish!: () => void;
    const blocked = new Promise<void>((resolve) => {
      finish = resolve;
    });
    probe.mockImplementationOnce(async (request) => {
      expect(request.recoveryKey).toBe(candidate.recoveryKey);
      entered();
      await blocked;
      return {
        format: request.format ?? 1,
        repository: request.repository,
        sequence: request.sequence,
        finishedAt: new Date().toISOString(),
        deploymentId: 'test',
        files: 1,
        plaintextBytes: '1',
        warnings: [],
        revocationFindings: [],
      };
    });
    const job = await service!.startProbe(candidate.recoveryKey);
    await started;
    await expect(service!.startProbe(candidate.recoveryKey)).rejects.toThrow();
    await expect(service!.tick()).rejects.toThrow('already in progress');
    try {
      await service!.setPolicy({ paused: true });
      expect((await service!.status()).paused).toBe(true);
    } finally {
      finish();
    }
    await expect
      .poll(() => service!.probeStatus(job.id)?.status, { timeout: 10000 })
      .toBe('succeeded');
    await expect
      .poll(
        async () => {
          try {
            await service!.tick();
            return true;
          } catch {
            return false;
          }
        },
        { timeout: 10000 },
      )
      .toBe(true);
    const alert = vi.fn(async () => true);
    service!.setAlertNotifier(alert);
    await rename(join(destination, '.verity-backup-target'), join(destination, 'missing-marker'));
    await expect(service!.tick()).resolves.toBeUndefined();
    expect((await service!.status()).alerts).toContain('destination-unavailable');
    await rename(join(destination, 'missing-marker'), join(destination, '.verity-backup-target'));
    await service!.tick();
    expect((await service!.status()).alerts).not.toContain('destination-unavailable');
    const capacity = vi
      .spyOn(BackupDestination.prototype, 'assertWritable')
      .mockResolvedValue({ availableBytes: 0n, totalBytes: 1n, nearlyFull: true });
    try {
      await service!.tick();
      expect((await service!.status()).alerts).toContain('insufficient-space');
    } finally {
      capacity.mockRestore();
    }
    await service!.tick();
    expect((await service!.status()).alerts).not.toContain('insufficient-space');
    const tlsKey = join(root, 'identity', 'tls-key.pem');
    await rename(tlsKey, tlsKey + '.offline');
    try {
      await service!.tick();
      expect((await service!.status()).alerts).toContain('identity-unreadable');
      expect(alert).toHaveBeenCalledWith('identity-unreadable', expect.any(Object));
    } finally {
      await rename(tlsKey + '.offline', tlsKey);
    }
    await service!.tick();
    expect((await service!.status()).alerts).not.toContain('identity-unreadable');

    const proof = (await service!.status()).lastProbe;
    expect(proof).toMatchObject({ repository: repositoryName, sequence: 1 });
    probe.mockRejectedValueOnce(new Error('private-recovery-key'));
    const failed = await service!.startProbe(candidate.recoveryKey);
    await expect
      .poll(() => service!.probeStatus(failed.id)?.status, { timeout: 10000 })
      .toBe('failed');
    expect((await service!.status()).lastProbe).toEqual(proof);
    expect(await readFile(join(root, 'backup-state', 'probe-job'), 'utf8')).not.toContain(
      candidate.recoveryKey,
    );
    await expect
      .poll(
        async () => {
          try {
            await service!.tick();
            return true;
          } catch {
            return false;
          }
        },
        { timeout: 10000 },
      )
      .toBe(true);
    const beforeReplacement = await readFile(join(root, 'backup-state/state'), 'utf8');
    const abandoned = await service!.beginKeyReplacement('lost');
    await service!.cancelKeyReplacement();
    await expect(
      service!.confirmKeyReplacement(abandoned.id, abandoned.recoveryKey),
    ).rejects.toThrow('expired');
    expect(await readFile(join(root, 'backup-state/state'), 'utf8')).toBe(beforeReplacement);
    expect((await service!.status()).sealedKey).toBe(false);
    const app = createRecoveryKeyTransportKey();
    const sealedOffer = await service!.beginKeyReplacement('lost', app.publicKey);
    const replacement = {
      id: sealedOffer.id,
      recoveryKey: openRecoveryKey(app, 'offer', sealedOffer.id, sealedOffer.sealedRecoveryKey!),
    };
    helper.mockRejectedValueOnce(new Error('temporary publication failure'));
    await expect(
      service!.confirmKeyReplacement(replacement.id, {
        proof: recoveryKeyProof(replacement.id, replacement.recoveryKey),
      }),
    ).rejects.toThrow('temporary publication failure');
    expect(await readFile(join(root, 'backup-state/state'), 'utf8')).toBe(beforeReplacement);
    expect(await readFile(join(root, 'backup-state/key-replacement'), 'utf8')).not.toContain(
      replacement.recoveryKey,
    );
    await expect(service!.cancelKeyReplacement()).rejects.toThrow('cannot be cancelled');
    const evidence = join(root, 'backup-state/sealed-key-3');
    const sealedEvidence = await readFile(evidence);
    // Retrying the pending replacement with the key itself exposes it.
    helper.mockRejectedValueOnce(new Error('temporary publication failure'));
    await expect(
      service!.confirmKeyReplacement(replacement.id, replacement.recoveryKey),
    ).rejects.toThrow('temporary publication failure');
    await expect(readFile(evidence)).rejects.toThrow('ENOENT');
    await writeFile(evidence, sealedEvidence);
    // Also when the service is busy and refuses the retry itself.
    let release!: () => void;
    helper.mockImplementationOnce(
      () => new Promise((_, reject) => (release = () => reject(new Error('stopped')))),
    );
    const busy = expect(
      service!.confirmKeyReplacement(replacement.id, { proof: 'unused' }),
    ).rejects.toThrow('stopped');
    await vi.waitFor(() => expect(release).toBeDefined());
    await expect(
      service!.confirmKeyReplacement(replacement.id, replacement.recoveryKey),
    ).rejects.toThrow('already in progress');
    await expect(readFile(evidence)).rejects.toThrow('ENOENT');
    release();
    await busy;
    await writeFile(evidence, sealedEvidence);
    await service!.setPolicy({ paused: true, intervalMs: 7200000 });
    await service!.close();
    expect(unsubscribe).toHaveBeenCalledOnce();
    await expect(service!.beginSetup()).rejects.toThrow('closed');
    service = await BackupService.open(options);
    expect(JSON.parse(await readFile(join(root, 'backup-state/state'), 'utf8'))).toMatchObject({
      keyGeneration: 3,
      repositoryNumber: 3,
    });
    // The evidence outlives the interrupted publication and a sealed restore test, but not
    // an older app that sends the key in the clear.
    expect((await service!.status()).sealedKey).toBe(true);
    const settled = (id: string) =>
      expect.poll(() => service!.probeStatus(id)?.status, { timeout: 10000 }).not.toBe('running');
    const probeKey = service!.createProbeKey();
    const sealedProbe = await service!.startSealedProbe(
      probeKey.id,
      sealRecoveryKey(probeKey.publicKey, 'probe', probeKey.id, replacement.recoveryKey),
    );
    await settled(sealedProbe.id);
    expect((await service!.status()).sealedKey).toBe(true);
    await settled((await retryBusy(() => service!.startProbe(candidate.recoveryKey))).id);
    expect((await service!.status()).sealedKey).toBe(true);
    await settled((await retryBusy(() => service!.startProbe(replacement.recoveryKey))).id);
    expect((await service!.status()).sealedKey).toBe(false);
    const laterEvent = {
      id: randomUUID(),
      deviceId: 'revoked-after-replacement',
      revokedAt: new Date().toISOString(),
    };
    store.listBackupRevocations.mockResolvedValueOnce([laterEvent]);
    await notify!();
    for (const key of [candidate.recoveryKey, replacement.recoveryKey])
      expect((await readRevocations(destination, key)).revokedIds.has(laterEvent.deviceId)).toBe(
        true,
      );
    const exposed = await service!.beginKeyReplacement('exposed');
    const retire = vi.spyOn(identityRequest, 'retireBackupIdentity').mockResolvedValueOnce();
    try {
      await service!.confirmKeyReplacement(exposed.id, exposed.recoveryKey);
      expect(retire).toHaveBeenCalledWith(
        expect.objectContaining({ retiredGeneration: 3, keyGeneration: 4 }),
      );
      const replacementState = await readFile(join(root, 'backup-state/state'), 'utf8');
      expect(JSON.parse(replacementState)).toMatchObject({ keyGeneration: 4, repositoryNumber: 4 });
      expect(replacementState).not.toContain(exposed.recoveryKey);
      // The replacement is what lets the Safe move its escrow to the new recovery key.
      await vi.waitFor(() =>
        expect(safeKeyEscrow.sync).toHaveBeenLastCalledWith(
          (JSON.parse(replacementState) as { host: { recipient: string } }).host.recipient,
          4,
        ),
      );
    } finally {
      retire.mockRestore();
    }
    expect(await service!.status()).toMatchObject({
      configured: true,
      paused: true,
      intervalMs: 7200000,
      alerts: [],
    });
  } finally {
    helper.mockRestore();
    probe.mockRestore();
    await service?.close();
    await rm(root, { recursive: true, force: true });
  }
});
