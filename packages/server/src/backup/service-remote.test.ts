import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRecoveryKeyTransportKey, openRecoveryKey, recoveryKeyProof } from '@verity/vault';
import { expect, it, vi } from 'vitest';
import * as capture from './capture.js';
import { CompactStore } from './compact-store.js';
import { generateBackupKeys } from './crypto.js';
import { sealCaIdentityReceipt } from './identity-receipt.js';
import * as identityRequest from './identity-request.js';
import {
  cert,
  cleanup,
  contents,
  key,
  records,
  restoreDirectory,
  signal,
} from './remote/fixture.testing.js';
import { RemoteBackupClient } from './remote/client.js';
import { downloadSnapshot } from './remote/download.js';
import { startReferenceServer } from './remote/reference-server.testing.js';
import { BackupService } from './service.js';
import { writeBackupIdentityFixture } from './testing.js';

vi.mock('./capture.js', async (originalImport) => ({
  ...(await originalImport<typeof import('./capture.js')>()),
  captureCompactInstallation: vi.fn(),
}));

/** Real files and TLS: the default second is too short on a busy machine. */
const eventually = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 15_000 });

/** A real service and store; only the collection of files and the host helper are stubbed. */
async function open() {
  const root = await mkdtemp(join(tmpdir(), 'service-remote-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const installationId = randomUUID();
  await writeBackupIdentityFixture(root, (await generateBackupKeys(true)).host, installationId);
  const paths = {
    pairing: join(root, 'pairing'),
    destination: join(root, 'destination'),
    identityRequests: join(root, 'requests'),
  };
  for (const path of Object.values(paths)) await mkdir(path);
  await writeFile(join(paths.pairing, 'installation-id'), installationId);
  await writeFile(join(paths.pairing, 'backup-postgres-password'), 'a'.repeat(64));
  await writeFile(join(paths.destination, '.verity-backup-target'), randomUUID());
  await symlink('supported', join(paths.identityRequests, 'hybrid-age-v1'));
  vi.spyOn(identityRequest, 'requestBackupIdentity').mockImplementation(async (request) => {
    const path = join(root, `receipt-${randomUUID()}`);
    const { recipient, keyGeneration } = request;
    await writeFile(
      path,
      await sealCaIdentityReceipt(
        { recipient, installationId, keyGeneration },
        await readFile(join(root, 'ca.pem')),
        request.certificate,
      ),
    );
    return path;
  });
  vi.mocked(capture.captureCompactInstallation).mockImplementation(async (options, output) =>
    output.store.write(
      { sequence: output.sequence, capturedAt: new Date().toISOString(), kind: options.kind },
      records(`content ${String(output.sequence)}`, randomBytes(1024), true),
    ),
  );
  const server = await startReferenceServer({ key, cert });
  cleanup.push(() => server.close());
  const world = { online: true };
  const service = (await BackupService.open({
    ...{ root, ...paths, identityRoot: join(root, 'identity'), architecture: 'amd64' },
    image: `ghcr.io/heey-global/verity/verity-server@sha256:${'a'.repeat(64)}`,
    ...{ release: 'test', schema: '0164' },
    connect: () => Promise.reject(new Error('capture is stubbed')),
    store: {
      subscribeBackupRevocations: () => () => undefined,
      setBackupJournaling: () => Promise.resolve(),
      backupGitRepositoryKey: () => Promise.resolve(randomUUID()),
      listBackupRevocations: () => Promise.resolve([]),
      acknowledgeBackupRevocation: () => Promise.resolve(),
    },
    onError: () => undefined,
    uplink: {
      ca: cert,
      granted: () => true,
      check: () => Promise.resolve(),
      token: () =>
        world.online
          ? Promise.resolve({
              origin: server.origin,
              token: server.token(),
              expiresAt: Date.now() + 600_000,
            })
          : Promise.reject(new Error('Uplink offline')),
    },
  }))!;
  cleanup.push(() => service.close());
  return { service, server, world, destination: paths.destination };
}

it('copies each backup from sealed setup to a restorable remote entry', async () => {
  const { service, server, world, destination } = await open();
  // Before setup the location is offered, and the key made next will do.
  expect((await service.status()).remote).toMatchObject({ enabled: false, blocked: null });
  const app = createRecoveryKeyTransportKey();
  const offer = await service.beginSetup(app.publicKey);
  const recoveryKey = openRecoveryKey(app, 'offer', offer.id, offer.sealedRecoveryKey!);
  await service.confirmSetup(offer.id, { proof: recoveryKeyProof(offer.id, recoveryKey) });
  await service.setRemoteEnabled(true);

  // An update must not wait for Uplink or fail with it.
  world.online = false;
  await service.capturePreUpdate();
  await eventually(async () =>
    expect((await service.status()).remote!.failure?.code).toBe('unreachable'),
  );
  expect((await service.status()).attempt!.failure).toBeNull();
  world.online = true;
  service.retryRemote();
  await eventually(async () => expect((await service.status()).remote!.lastCopy).not.toBeNull());

  const [repositoryId, repository] = [...server.repositories][0]!;
  const entry = [...repository.entries.keys()][0]!;
  const client = new RemoteBackupClient({
    ...{ repositoryId, ca: cert },
    grant: () =>
      Promise.resolve({
        ...{ origin: server.origin, token: server.token() },
        expiresAt: Date.now() + 600_000,
      }),
  });
  cleanup.push(() => Promise.resolve(client.close()));
  const restored = await restoreDirectory();
  const { repository: name, sequence } = await downloadSnapshot({
    ...{ client, entry, recoveryKey, destination: restored, signal },
  });
  expect(await contents(restored, name, sequence, recoveryKey)).toEqual(
    await contents(destination, name, sequence, recoveryKey),
  );
});

it('refuses remote copies for a key that an older app set up', async () => {
  const { service, server } = await open();
  const offer = await service.beginSetup();
  await service.confirmSetup(offer.id, offer.recoveryKey);
  expect((await service.status()).remote).toMatchObject({ blocked: 'new-key-required' });
  await expect(service.setRemoteEnabled(true)).rejects.toMatchObject({ code: 'new-key-required' });
  await service.capturePreUpdate();
  expect(server.received).toEqual([]);
});

it('copies the first backup of a new key without waiting out the old failure', async () => {
  const { service, server } = await open();
  const app = createRecoveryKeyTransportKey();
  const confirmation = (offer: Awaited<ReturnType<typeof service.beginSetup>>) => {
    const recoveryKey = openRecoveryKey(app, 'offer', offer.id, offer.sealedRecoveryKey!);
    return { recoveryKey, proof: { proof: recoveryKeyProof(offer.id, recoveryKey) } };
  };
  const offer = await service.beginSetup(app.publicKey);
  const first = confirmation(offer);
  await service.confirmSetup(offer.id, first.proof);
  await service.setRemoteEnabled(true);
  // The restore test is not available here, but the key was sent all the same.
  await expect(service.startProbe(first.recoveryKey)).rejects.toThrow('unavailable');
  await service.capturePreUpdate();
  await eventually(async () =>
    expect((await service.status()).remote!.failure?.code).toBe('new-key-required'),
  );
  expect(server.received).toEqual([]);
  const next = await service.beginKeyReplacement('lost', app.publicKey);
  await service.confirmKeyReplacement(next.id, confirmation(next).proof);
  await eventually(async () =>
    expect((await service.status()).remote).toMatchObject({ blocked: null, failure: null }),
  );
  await service.capturePreUpdate();
  await eventually(async () => expect((await service.status()).remote!.lastCopy).not.toBeNull());
});

it('completes no upload with a key reported as exposed', async () => {
  const { service, server } = await open();
  const app = createRecoveryKeyTransportKey();
  const proof = (offer: Awaited<ReturnType<typeof service.beginSetup>>) => ({
    proof: recoveryKeyProof(
      offer.id,
      openRecoveryKey(app, 'offer', offer.id, offer.sealedRecoveryKey!),
    ),
  });
  const offer = await service.beginSetup(app.publicKey);
  await service.confirmSetup(offer.id, proof(offer));
  await service.setRemoteEnabled(true);
  const next = await service.beginKeyReplacement('exposed', app.publicKey);
  // The upload is about to commit while the replacement is confirmed.
  let replaced: Promise<void> | undefined;
  let done = false;
  const retire = vi.spyOn(identityRequest, 'retireBackupIdentity').mockResolvedValue();
  server.intercept((line) => {
    if (!line.endsWith('/catalog') || done) return undefined;
    // The capture may still hold the operation lock for a moment.
    replaced ??= eventually(() => service.confirmKeyReplacement(next.id, proof(next))).then(() => {
      done = true;
    });
    return 'drop-before';
  });
  await service.capturePreUpdate();
  await eventually(() => expect(replaced).toBeDefined());
  await replaced;
  expect(retire).toHaveBeenCalled();
  await eventually(async () => expect((await service.status()).remote!.uploading).toBeNull());
  const committed = [...server.repositories.values()].flatMap(({ entries }) =>
    [...entries.values()].filter((entry) => entry.committed),
  );
  expect(committed).toEqual([]);
});

it('keeps the newest backup, those that undo an update and whatever has no newer remote copy', async () => {
  const { service, world, destination } = await open();
  const app = createRecoveryKeyTransportKey();
  const offer = await service.beginSetup(app.publicKey);
  const recoveryKey = openRecoveryKey(app, 'offer', offer.id, offer.sealedRecoveryKey!);
  await service.confirmSetup(offer.id, { proof: recoveryKeyProof(offer.id, recoveryKey) });
  const [name] = await readdir(join(destination, 'repositories'));
  const local = async () =>
    (await readdir(join(destination, 'compact-v2', name!)))
      .filter((entry) => entry.startsWith('snapshot-'))
      .map((entry) => Number(entry.slice(9)))
      .sort((a, b) => a - b);
  const uploaded = async () => {
    const at = (await service.status()).remote!.lastCopy?.at;
    return at ?? 0;
  };
  const capture = async () => {
    await eventually(async () => expect(await service.startManual()).toBeTypeOf('number'));
    await eventually(async () => expect((await service.status()).capturing).toBe(false));
  };
  await capture();
  await service.capturePreUpdate();
  await capture();
  await service.setRemoteEnabled(true);
  await service.setLocalHistory(false);
  await eventually(async () => expect(await uploaded()).toBeGreaterThan(0));
  // Offline: nothing without a newer remote copy may go.
  world.online = false;
  await capture();
  await capture();
  await eventually(async () => expect(await local()).toEqual([2, 3, 4, 5]));
  world.online = true;
  const before = await uploaded();
  service.retryRemote();
  await eventually(async () => expect(await uploaded()).toBeGreaterThan(before));
  await capture();
  // The second one was taken before a server update, which only it can undo. The fifth goes
  // as soon as the sixth is uploaded, which may or may not have happened by now.
  await eventually(async () =>
    expect((await local()).filter((sequence) => sequence !== 5)).toEqual([2, 6]),
  );
  // What is left still restores.
  expect((await contents(destination, name!, 2, recoveryKey)).length).toBeGreaterThan(0);
});

it('deletes nothing more once the history is wanted again', async () => {
  const { service, destination } = await open();
  const app = createRecoveryKeyTransportKey();
  const offer = await service.beginSetup(app.publicKey);
  const recoveryKey = openRecoveryKey(app, 'offer', offer.id, offer.sealedRecoveryKey!);
  await service.confirmSetup(offer.id, { proof: recoveryKeyProof(offer.id, recoveryKey) });
  const [name] = await readdir(join(destination, 'repositories'));
  const capture = async () => {
    await eventually(async () => expect(await service.startManual()).toBeTypeOf('number'));
    await eventually(async () => expect((await service.status()).capturing).toBe(false));
  };
  await capture();
  await capture();
  await service.setRemoteEnabled(true);
  await service.setLocalHistory(false);
  await eventually(async () => expect((await service.status()).remote!.lastCopy).not.toBeNull());
  // The switch goes back while maintenance is about to delete.
  // eslint-disable-next-line @typescript-eslint/unbound-method -- applied to its own instance below
  const collect = CompactStore.prototype.collect;
  let maintained = false;
  vi.spyOn(CompactStore.prototype, 'collect').mockImplementationOnce(async function (
    this: CompactStore,
    ...args
  ) {
    expect(args[1]!.remove.size).toBeGreaterThan(0);
    await service.setLocalHistory(true);
    const result = await collect.apply(this, args);
    maintained = true;
    return result;
  });
  await capture();
  await eventually(() => expect(maintained).toBe(true));
  expect(await readdir(join(destination, 'compact-v2', name!))).toEqual(
    expect.arrayContaining(['snapshot-1', 'snapshot-2', 'snapshot-3']),
  );
});
