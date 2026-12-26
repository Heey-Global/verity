import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { decodeRecoveryKey, openMetadata, verifyMetadata } from '../crypto.js';
import { blockSize, digest, readRoot } from '../compact-format.js';
import { writeDurable } from '../repository.js';
import { openCatalog, type RemoteCatalog } from './catalog.js';
import type { RemoteBackupClient } from './client.js';

/**
 * Rebuilds the local V2 backup directory from a remote entry, so the installer's recovery
 * reads it like a copied one. Signatures and digests decide what is written: the service
 * can withhold entries, but not alter or invent one.
 */
export async function downloadSnapshot(options: {
  client: RemoteBackupClient;
  entry: string;
  /** Newer `update` entries, whose device revocations also apply. */
  updates?: string[];
  recoveryKey: string;
  /** An empty directory of the caller. */
  destination: string;
  signal: AbortSignal;
}): Promise<{ repository: string; sequence: number }> {
  const { client, recoveryKey, destination, signal } = options;
  const { verificationKey } = decodeRecoveryKey(recoveryKey);
  const written = new Set<string>();
  const write = async (path: string, bytes: Buffer): Promise<void> => {
    if (written.has(path)) return;
    const target = join(destination, path);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await writeDurable(target, bytes, true);
    written.add(path);
  };
  const open = async (entry: string) =>
    openCatalog(recoveryKey, await client.getCatalog(entry, signal), signal);
  const files = async (catalog: RemoteCatalog): Promise<void> => {
    for (const { path, object } of catalog.files) {
      if (written.has(path)) continue;
      const bytes = await client.getObject(object, signal);
      verifyMetadata(verificationKey, bytes);
      await write(path, bytes);
    }
    if (catalog.revocations !== undefined) {
      const at = catalog.repository.lastIndexOf('-r');
      const journal = `${catalog.repository.slice(0, at)}-k${catalog.repository.slice(at + 2)}`;
      const counter = Buffer.from(String(catalog.revocations));
      await write(`revocations/${journal}/sequence`, counter);
    }
  };

  const catalog = await open(options.entry);
  const snapshot = catalog.snapshot;
  if (!snapshot) throw new Error('Remote entry holds no snapshot');
  // Newest first: a later checkpoint of the revocation journal replaces an older one.
  for (const update of options.updates ?? []) {
    const newer = await open(update);
    if (newer.repository !== catalog.repository) throw new Error('Remote repository mismatch');
    await files(newer);
  }
  await files(catalog);

  const envelope = Buffer.from(snapshot.root, 'base64');
  const root = readRoot(verificationKey, envelope, catalog.repository, snapshot.sequence);
  if (!root.complete || root.blocks.length !== snapshot.blocks.length)
    throw new Error('Remote snapshot does not match its root');
  const repository = join('compact-v2', catalog.repository);
  const store = (id: string, bytes: Buffer) => write(join(repository, id.slice(0, 2), id), bytes);
  let remaining = root.pages;
  for (const [index, id] of root.blocks.entries()) {
    signal.throwIfAborted();
    const sealed = await client.getObject(snapshot.blocks[index]!, signal);
    const block = await openMetadata(recoveryKey, sealed, signal);
    if (digest(block) !== id || block.length !== Math.min(blockSize, remaining) * 32)
      throw new Error('Remote snapshot does not match its root');
    remaining -= block.length / 32;
    for (let at = 0; at < block.length; at += 32) {
      const page = block.toString('hex', at, at + 32);
      if (written.has(join(repository, page.slice(0, 2), page))) continue;
      await store(page, await client.getObject(page, signal));
    }
    await store(id, block);
  }
  if (remaining !== 0) throw new Error('Remote snapshot does not match its root');
  // The root goes last, as in a local publication.
  await write(join(repository, `snapshot-${String(snapshot.sequence)}`), envelope);
  return { repository: catalog.repository, sequence: snapshot.sequence };
}
