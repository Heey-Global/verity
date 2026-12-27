import { IncompleteBackupError } from './capture-errors.js';
import { BackupDestination } from './destination.js';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as capture from './capture.js';
import { generateBackupKeys } from './crypto.js';
import { sealCaIdentityReceipt } from './identity-receipt.js';
import * as identityRequest from './identity-request.js';
import { BackupService, type BackupServiceOptions } from './service.js';
import { writeBackupIdentityFixture } from './testing.js';

vi.mock('./capture.js', async (originalImport) => ({
  ...(await originalImport<typeof import('./capture.js')>()),
  captureCompactInstallation: vi.fn(),
}));

const captureCompactInstallation = vi.mocked(capture.captureCompactInstallation);
let root: string;
let service: BackupService | undefined;

/** A service set up with a confirmed key; capture itself is stubbed. */
async function configuredService(): Promise<BackupService> {
  const installationId = randomUUID();
  const { host } = await generateBackupKeys();
  await writeBackupIdentityFixture(root, host, installationId);
  const pairing = join(root, 'pairing');
  const destination = join(root, 'destination');
  const identityRequests = join(root, 'requests');
  for (const path of [pairing, destination, identityRequests]) await mkdir(path);
  await writeFile(join(pairing, 'installation-id'), installationId);
  await writeFile(join(pairing, 'backup-postgres-password'), 'a'.repeat(64));
  await writeFile(join(destination, '.verity-backup-target'), randomUUID());
  vi.spyOn(identityRequest, 'requestBackupIdentity').mockImplementation(async (request) => {
    const path = join(root, `receipt-${randomUUID()}`);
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
  const options: BackupServiceOptions = {
    root,
    pairing,
    destination,
    identityRequests,
    identityRoot: join(root, 'identity'),
    image: `ghcr.io/heey-global/verity/verity-server@sha256:${'a'.repeat(64)}`,
    release: 'test',
    schema: '0164',
    architecture: 'amd64',
    connect: async () => {
      throw new Error('capture is stubbed');
    },
    store: {
      subscribeBackupRevocations: () => () => undefined,
      setBackupJournaling: async () => undefined,
      backupGitRepositoryKey: async () => randomUUID(),
      listBackupRevocations: async () => [],
      acknowledgeBackupRevocation: async () => undefined,
    },
    onError: () => undefined,
  };
  const opened = await BackupService.open(options);
  if (!opened) throw new Error('backup service unavailable');
  service = opened;
  expect(await opened.takesPreUpdateSnapshots()).toBe(false);
  const offer = await opened.beginSetup();
  await opened.confirmSetup(offer.id, offer.recoveryKey);
  return opened;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'backup-pre-update-'));
  captureCompactInstallation.mockReset();
});
afterEach(async () => {
  await service?.close();
  service = undefined;
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

it('captures a pre-update snapshot and counts it as the latest success', async () => {
  const backup = await configuredService();
  captureCompactInstallation.mockResolvedValue(undefined as never);
  expect(await backup.takesPreUpdateSnapshots()).toBe(true);
  const before = Date.now();
  await backup.capturePreUpdate();
  expect(captureCompactInstallation).toHaveBeenCalledOnce();
  // The kind is what retention keeps the last two of; a scheduled kind would be pruned.
  expect(captureCompactInstallation.mock.calls[0]![0].kind).toBe('pre-update');
  expect((await backup.status()).lastSuccess).toBeGreaterThanOrEqual(before);
});

it('waits for a scheduled capture instead of failing beside it', async () => {
  const backup = await configuredService();
  let release!: () => void;
  const order: string[] = [];
  captureCompactInstallation.mockImplementationOnce(async (input) => {
    order.push(`start:${input.kind}`);
    await new Promise<void>((resolve) => (release = resolve));
    await input.onEstimate?.(123n);
    order.push(`end:${input.kind}`);
    return undefined as never;
  });
  captureCompactInstallation.mockImplementation(async (input) => {
    order.push(`start:${input.kind}`);
    return undefined as never;
  });
  const scheduled = backup.tick();
  await vi.waitFor(() => expect(order).toEqual(['start:scheduled']));
  const preUpdate = backup.capturePreUpdate();
  await new Promise((resolve) => setTimeout(resolve, 50));
  // Still only the scheduled run: the pre-update one has not started next to it.
  expect(order).toEqual(['start:scheduled']);
  release();
  await scheduled;
  await preUpdate;
  expect((await backup.status()).manual?.estimate).toMatchObject({ bytes: '123', stale: true });
  expect(captureCompactInstallation.mock.calls.map((call) => call[1].sequence)).toEqual([1, 2]);
  expect(order).toEqual(['start:scheduled', 'end:scheduled', 'start:pre-update']);
});

it('reports a failed capture and takes no snapshot while backups are paused', async () => {
  const backup = await configuredService();
  captureCompactInstallation.mockRejectedValueOnce(new Error('destination is full'));
  await expect(backup.capturePreUpdate()).rejects.toThrow('Pre-update backup failed: unknown');
  expect((await backup.status()).lastSuccess).toBeNull();
  await backup.setPaused(true);
  expect(await backup.takesPreUpdateSnapshots()).toBe(false);
});

it('gives up when the caller aborts the wait', async () => {
  const backup = await configuredService();
  // Hangs until the service shuts down, like a scheduled run stuck on a slow destination.
  captureCompactInstallation.mockImplementation(
    (input) =>
      new Promise((_resolve, reject) =>
        input.signal.addEventListener('abort', () => reject(new Error('aborted'))),
      ),
  );
  void backup.tick();
  await vi.waitFor(() => expect(captureCompactInstallation).toHaveBeenCalledOnce());
  const controller = new AbortController();
  const waiting = backup.capturePreUpdate(controller.signal);
  controller.abort(new Error('upgrade cancelled'));
  await expect(waiting).rejects.toThrow('interrupted');
  expect(captureCompactInstallation).toHaveBeenCalledOnce();
});

it('acknowledges a paused manual run before completion and refuses overlapping work', async () => {
  const backup = await configuredService();
  await backup.setPaused(true);
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  captureCompactInstallation.mockImplementationOnce(async (input) => {
    expect(input.kind).toBe('manual');
    await input.onEstimate?.(12345n);
    await pending;
    return undefined as never;
  });
  const first = backup.startManual();
  expect(await backup.startManual()).toBe('busy');
  const startedAt = await first;
  try {
    expect(typeof startedAt).toBe('number');
    await vi.waitFor(async () =>
      expect((await backup.status()).manual).toMatchObject({
        startedAt,
        nextAttemptAt: null,
        sameDisk: true,
        estimate: { bytes: '12345' },
      }),
    );
    expect(await backup.startManual()).toBe('busy');
  } finally {
    finish();
  }
  await vi.waitFor(async () =>
    expect(await backup.status()).toMatchObject({
      paused: true,
      capturing: false,
      attempt: { startedAt, failure: null },
      lastSuccess: expect.any(Number),
    }),
  );
  expect(captureCompactInstallation).toHaveBeenCalledOnce();
});
it('blocks only known reserve shortfalls before reservation', async () => {
  const backup = await configuredService();
  vi.spyOn(BackupDestination.prototype, 'capacity').mockResolvedValue({
    availableBytes: 1n,
    totalBytes: 100n,
    nearlyFull: true,
  });
  expect((await backup.status()).manual).toMatchObject({
    availableBytes: '1',
    blocked: true,
    insufficient: true,
  });
  expect(await backup.startManual()).toBe('space');
  expect((await backup.status()).attempt).toBeUndefined();
  expect(captureCompactInstallation).not.toHaveBeenCalled();
});

it('keeps status available when destination capacity stalls and coalesces polls', async () => {
  const backup = await configuredService();
  const read = vi
    .spyOn(BackupDestination.prototype, 'capacity')
    .mockImplementation(() => new Promise(() => {}));
  const results = await Promise.all([backup.status(), backup.status()]);
  expect(read).toHaveBeenCalledOnce();
  for (const status of results)
    expect(status.manual).toMatchObject({ availableBytes: null, sameDisk: null, blocked: false });
});
it('counts queue time against the one-hour pre-update deadline', async () => {
  const backup = await configuredService();
  captureCompactInstallation.mockImplementation(
    (input) =>
      new Promise((_resolve, reject) =>
        input.signal.addEventListener('abort', () => reject(new Error('shutdown'))),
      ),
  );
  const tick = backup.tick();
  await vi.waitFor(() => expect(captureCompactInstallation).toHaveBeenCalledOnce());
  const controller = new AbortController();
  const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(controller.signal);
  const waiting = backup.capturePreUpdate();
  expect(timer).toHaveBeenCalledWith(3600000);
  timer.mockRestore();
  controller.abort(new DOMException('timeout', 'TimeoutError'));
  await expect(waiting).rejects.toMatchObject({
    diagnostic: { stage: 'waiting', reason: 'deadline' },
  });
  expect(captureCompactInstallation).toHaveBeenCalledOnce();
  await backup.close();
  service = undefined;
  await tick;
});
it('blocks updates on partial publication and surfaces the separately saved diagnostic', async () => {
  const backup = await configuredService();
  captureCompactInstallation.mockRejectedValueOnce(new IncompleteBackupError(2));
  await expect(backup.capturePreUpdate()).rejects.toThrow('Pre-update backup failed: incomplete');
  const status = await backup.status();
  expect(status.lastSuccess).toBeNull();
  expect(status.attempt?.failure?.reason).toBe('incomplete');
  expect(status.alerts).toContain('incomplete-backup');
  captureCompactInstallation.mockResolvedValue(undefined as never);
  await backup.capturePreUpdate();
  expect((await backup.status()).alerts).not.toContain('incomplete-backup');
});

it('records scoped Git issues without project references in logs or upgrade diagnostics', async () => {
  const backup = await configuredService();
  const projectRef = randomUUID();
  const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  captureCompactInstallation.mockImplementationOnce(async (input) => {
    input.onGitCheck?.(projectRef, 'timeout', true);
    throw new IncompleteBackupError(2);
  });
  await expect(backup.capturePreUpdate()).rejects.toMatchObject({
    diagnostic: { reason: 'incomplete', gitReason: 'timeout' },
  });
  const status = await backup.status();
  expect(status.attempt?.gitChecks).toEqual([
    { projectRef, reason: 'timeout', outputTruncated: true },
  ]);
  expect(status.lastSuccess).toBeNull();
  const logged = JSON.stringify(log.mock.calls);
  expect(logged).toContain('gitOutputTruncated');
  expect(logged).toContain('timeout');
  expect(logged).not.toContain(projectRef);
  captureCompactInstallation.mockImplementationOnce(async (input) => {
    input.onGitCheck?.(projectRef, 'ok', true);
    return undefined as never;
  });
  await backup.capturePreUpdate();
  expect((await backup.status()).attempt).toMatchObject({
    failure: null,
    gitChecks: [{ projectRef, reason: 'ok', outputTruncated: true }],
  });
});
