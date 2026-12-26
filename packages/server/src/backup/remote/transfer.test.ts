import { randomBytes } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateBackupKeys, type BackupHostKeys } from '../crypto.js';
import { BackupDestination } from '../destination.js';
import { BackupRevocationJournal, readRevocations } from '../revocations.js';
import { RemoteBackupClient } from './client.js';
import { downloadSnapshot } from './download.js';
import { UnsealedUploadError } from './envelope.js';
import {
  SECRET,
  cert,
  cleanup,
  contents,
  fixture,
  restoreDirectory,
  signal,
} from './fixture.testing.js';
import { SnapshotGoneError } from './source.js';
import { uploadFiles, uploadSnapshot, type UploadProgress } from './upload.js';

describe('remote backup transfer', () => {
  it('restores from the service alone and never shows it anything readable', async () => {
    const f = await fixture();
    await f.revoke(1, 'removed-phone');
    await f.capture(41, 'private content');
    const result = await f.upload();
    const destination = await restoreDirectory();
    const restored = await downloadSnapshot({
      ...{ client: f.client, entry: result.entry, recoveryKey: f.recoveryKey },
      ...{ destination, signal },
    });
    expect(restored).toEqual({ repository: f.name, sequence: 41 });
    expect(await contents(destination, f.name, 41, f.recoveryKey)).toEqual(
      await contents(f.root, f.name, 41, f.recoveryKey),
    );
    for (const path of [`repositories/${f.name}/keys`, `revocations/${f.installation}-k1/1`])
      expect(await readFile(join(destination, path))).toEqual(await readFile(join(f.root, path)));

    const seen = Buffer.concat(f.server.received);
    for (const secret of [
      ...['private content', SECRET, 'removed-phone', f.installation, f.name, f.recoveryKey],
      ...['"sequence"', '"manual"', 'capturedAt', f.host.recipient, f.host.verificationKey],
    ]) {
      expect(seen.includes(secret), secret).toBe(false);
      expect(seen.includes(Buffer.from(secret).toString('base64').slice(0, -4)), secret).toBe(
        false,
      );
    }
  });

  it('uploads only what is new, and the newest complete snapshot only', async () => {
    const f = await fixture();
    await f.capture(1, 'first');
    await f.upload();
    const before = f.server.requests.length;
    await f.capture(2, 'second');
    await f.capture(3, 'third', false);
    expect((await f.source.newest(signal))!.root.sequence).toBe(2);
    await f.upload();
    const puts = f.server.requests.slice(before).filter((line) => line.includes('PUT /'));
    // One changed page, one resealed block, header and keys.
    expect(puts.filter((line) => line.includes('/objects/'))).toHaveLength(4);
    expect((await f.client.repository(signal)).entries).toHaveLength(2);
    const partial = { root: { ...(await f.source.newest(signal))!.root, complete: false } };
    await expect(
      uploadSnapshot(
        { ...partial, envelope: Buffer.of() },
        { client: f.client, source: f.source, host: f.host, signal },
      ),
    ).rejects.toThrow('Only complete snapshots');
  });

  // The interruption moves through every request of an upload, so no order of requests
  // can leave a visible entry that does not restore.
  it('shows no incomplete entry wherever the upload stops, and continues afterwards', async () => {
    const f = await fixture();
    await f.capture(1, 'content');
    for (let stop = 1; ; stop++) {
      f.server.repositories.clear();
      let count = 0;
      const start = f.server.requests.length;
      f.server.intercept(() => (++count >= stop ? 'drop-before' : undefined));
      const failed = await f.upload().then(
        () => false,
        () => true,
      );
      f.server.intercept(undefined);
      if (!failed) {
        expect(stop).toBeGreaterThan(f.server.requests.length - start - 1);
        break;
      }
      expect((await f.client.repository(signal)).entries).toEqual([]);
      await f.upload();
      expect((await f.client.repository(signal)).entries).toHaveLength(1);
    }
  });

  it('survives single lost connections anywhere in an upload', async () => {
    const f = await fixture();
    await f.capture(1, 'content');
    // Every request fails once before it arrives and once after it took effect.
    const seen = new Map<string, number>();
    f.server.intercept((line) => {
      const count = (seen.get(line) ?? 0) + 1;
      seen.set(line, count);
      return count === 1 ? 'drop-before' : count === 2 ? 'drop-after' : undefined;
    });
    const { entry } = await f.upload();
    expect((await f.client.repository(signal)).entries.map(({ id }) => id)).toEqual([entry]);
  });

  it('reports an exact total at the end and sends nothing after a failure', async () => {
    const f = await fixture();
    await f.capture(1, 'content');
    const seen: UploadProgress[] = [];
    const options = {
      ...{ client: f.client, source: f.source, host: f.host, signal },
      onProgress: (progress: UploadProgress) => seen.push(progress),
    };
    const snapshot = (await f.source.newest(signal))!;
    // The block goes first, then the pages.
    let objects = 0;
    f.server.intercept((line) =>
      line.includes('PUT ') && line.includes('/objects/') && ++objects >= 2
        ? 'drop-before'
        : undefined,
    );
    await expect(uploadSnapshot(snapshot, options)).rejects.toMatchObject({ code: 'unreachable' });
    const after = [f.server.requests.length, seen.length];
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect([f.server.requests.length, seen.length]).toEqual(after);
    f.server.intercept(undefined);
    await uploadSnapshot(snapshot, options);
    const last = seen.at(-1)!;
    expect(last.uploadedBytes).toBe(last.totalBytes);
  });

  it('repeats a commit whose answer was lost without a second entry', async () => {
    const f = await fixture();
    await f.capture(1, 'content');
    let dropped = false;
    f.server.intercept((line) =>
      line.endsWith('/commit') && !dropped ? ((dropped = true), 'drop-after') : undefined,
    );
    const { entry } = await f.upload();
    expect(dropped).toBe(true);
    expect((await f.client.repository(signal)).entries.map(({ id }) => id)).toEqual([entry]);
  });

  it('renews an expired token once and reports a refused one', async () => {
    const f = await fixture();
    await f.client.repository(signal);
    f.server.rotateToken();
    await expect(f.client.repository(signal)).resolves.toBeDefined();
    const refused = new RemoteBackupClient({
      repositoryId: randomBytes(16).toString('hex'),
      ca: cert,
      grant: () =>
        Promise.resolve({ origin: f.server.origin, token: 'wrong', expiresAt: Date.now() + 1e6 }),
    });
    cleanup.push(() => Promise.resolve(refused.close()));
    await expect(refused.repository(signal)).rejects.toMatchObject({ code: 'unauthorized' });
  });

  it('carries later device revocations in an update of their own', async () => {
    const f = await fixture();
    await f.capture(1, 'content');
    const snapshot = await f.upload();
    await f.revoke(1, 'removed-later');
    const options = { client: f.client, source: f.source, host: f.host, signal };
    const update = await uploadFiles(options);
    expect(update.filesDigest).not.toBe(snapshot.filesDigest);
    const destination = await restoreDirectory();
    await downloadSnapshot({
      ...{ client: f.client, entry: snapshot.entry, updates: [update.entry] },
      ...{ recoveryKey: f.recoveryKey, destination, signal },
    });
    await expect(
      readFile(join(destination, `revocations/${f.installation}-k1/1`)),
    ).resolves.toBeDefined();
  });

  it('restores a revocation journal without a false warning', async () => {
    const f = await fixture();
    await f.capture(1, 'content');
    const target = '6a5c3a52-36f1-4c39-9c51-2a1e2b0d6b7e';
    await writeFile(join(f.root, '.verity-backup-target'), target);
    const destination = await BackupDestination.open(f.root, target);
    cleanup.push(() => destination.close());
    const state = join(f.root, 'state', 'key-1');
    const journal = new BackupRevocationJournal(destination, state, f.installation, 1, f.host);
    expect(await journal.queue('removed-phone')).toBe(true);
    const { entry } = await f.upload();
    const restored = await restoreDirectory();
    await downloadSnapshot({
      ...{ client: f.client, entry, recoveryKey: f.recoveryKey },
      ...{ destination: restored, signal },
    });
    expect(await readRevocations(restored, f.recoveryKey)).toEqual({
      revokedIds: new Set(['removed-phone']),
      findings: [],
    });
  });

  it('refuses an altered object and an unusable recovery key on download', async () => {
    const f = await fixture();
    await f.capture(1, 'content');
    const { entry } = await f.upload();
    const download = async (recoveryKey: string) =>
      downloadSnapshot({
        ...{ client: f.client, entry, recoveryKey, signal },
        destination: await restoreDirectory(),
      });
    await expect(download((await generateBackupKeys(true)).recoveryKey)).rejects.toThrow(
      'signature mismatch',
    );
    const objects = [...f.server.repositories.values()][0]!.objects;
    for (const [id, bytes] of objects) {
      const altered = Buffer.from(bytes);
      altered[altered.length - 1]! ^= 1;
      objects.set(id, altered);
      await expect(download(f.recoveryKey)).rejects.toMatchObject({ code: 'invalid_answer' });
      objects.set(id, bytes);
    }
    await expect(download(f.recoveryKey)).resolves.toBeDefined();
  });

  it('restarts when retention removed the snapshot during the upload', async () => {
    const f = await fixture();
    await f.capture(1, 'content');
    const snapshot = (await f.source.newest(signal))!;
    await rm(join(f.root, 'compact-v2', f.name), { recursive: true });
    await expect(
      uploadSnapshot(snapshot, { client: f.client, source: f.source, host: f.host, signal }),
    ).rejects.toBeInstanceOf(SnapshotGoneError);
  });
});

describe('post-quantum requirement', () => {
  it('sends nothing of a backup made for an X25519 recipient', async () => {
    const f = await fixture({ hybrid: false });
    await f.capture(1, 'content');
    await expect(f.upload()).rejects.toBeInstanceOf(UnsealedUploadError);
    // Not even when the host state claims a hybrid recipient.
    const claimed: BackupHostKeys = { ...f.host, recipient: `age1pq1${f.host.recipient}` };
    await expect(
      uploadFiles({ client: f.client, source: f.source, host: claimed, signal }),
    ).rejects.toBeInstanceOf(UnsealedUploadError);
    expect(f.server.received).toEqual([]);
  });

  // The service could be reachable and healthy otherwise; only the key exchange differs.
  it('does not connect to a service without the hybrid key exchange', async () => {
    const f = await fixture({ ecdhCurve: 'X25519' });
    await expect(f.client.repository(signal)).rejects.toMatchObject({
      code: 'insecure_transport',
    });
    expect(f.server.received).toEqual([]);
  });
});
