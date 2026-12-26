import { opendir } from 'node:fs/promises';
import { join } from 'node:path';
import type { BackupHostKeys } from '../crypto.js';
import { blockSize, digest, pageBytes, readRoot, type CompactRoot } from '../compact-format.js';
import { openBackupDirectory } from '../directory.js';
import { validateRepositoryName } from '../format.js';
import { readBounded } from '../repository.js';
import { MAX_REMOTE_OBJECT_BYTES } from './contract.js';

/** Retention removed the snapshot meanwhile; the upload starts over with a newer one. */
export class SnapshotGoneError extends Error {
  constructor() {
    super('Backup snapshot was removed during its upload');
    this.name = 'SnapshotGoneError';
  }
}

export interface LocalSnapshot {
  root: CompactRoot;
  envelope: Buffer;
}

async function within<T>(path: string, action: (pinned: string) => Promise<T>): Promise<T> {
  const directory = await openBackupDirectory(path);
  try {
    return await action(`/proc/${process.pid}/fd/${directory.fd}`);
  } finally {
    await directory.close();
  }
}

/**
 * Reads the published V2 repository without its lock, so an upload that takes hours never
 * holds up a capture. That is safe because published objects are immutable, every read is
 * checked against its digest, and retention keeps each snapshot for at least 48 hours and
 * the newest one always; an object that is gone restarts the upload.
 */
export class RemoteSource {
  constructor(
    private readonly base: string,
    readonly name: string,
    private readonly host: BackupHostKeys,
  ) {
    validateRepositoryName(name);
  }

  /** The newest complete snapshot; rescue snapshots of a partial run never leave the host. */
  async newest(signal: AbortSignal): Promise<LocalSnapshot | undefined> {
    const search = this.repository(async (root) => {
      const sequences: number[] = [];
      for await (const entry of await opendir(root + '/.'))
        if (/^snapshot-[1-9][0-9]{0,15}$/.test(entry.name))
          sequences.push(Number(entry.name.slice('snapshot-'.length)));
      for (const sequence of sequences.sort((a, b) => b - a)) {
        signal.throwIfAborted();
        const envelope = await readBounded(join(root, `snapshot-${String(sequence)}`), pageBytes);
        const manifest = readRoot(this.host.verificationKey, envelope, this.name, sequence);
        if (manifest.complete) return { root: manifest, envelope };
      }
      return undefined;
    });
    // Before the first V2 capture there is no repository to look in.
    return search.catch((error: unknown) => {
      if (error instanceof SnapshotGoneError) return undefined;
      throw error;
    });
  }

  /** The plain reference blocks of a root, in order: 32 raw bytes per page. */
  async *blocks(root: CompactRoot): AsyncGenerator<Buffer> {
    let remaining = root.pages;
    for (const id of root.blocks) {
      const block = await this.object(id);
      if (block.length !== Math.min(blockSize, remaining) * 32)
        throw new Error('Invalid V2 references');
      remaining -= block.length / 32;
      yield block;
    }
    if (remaining !== 0) throw new Error('Missing V2 references');
  }

  async object(id: string): Promise<Buffer> {
    const bytes = await this.repository((root) =>
      within(join(root, id.slice(0, 2)), (shard) =>
        readBounded(join(shard, id), MAX_REMOTE_OBJECT_BYTES),
      ),
    );
    if (digest(bytes) !== id) throw new Error('V2 object mismatch');
    return bytes;
  }

  /** The sealed files a restore needs beside the snapshot, for this key generation only. */
  async files(): Promise<{ path: string; bytes: Buffer }[]> {
    const installation = this.name.slice(0, 36);
    const generation = this.name.slice(this.name.lastIndexOf('-r') + 2);
    const files: { path: string; bytes: Buffer }[] = [];
    const legacy = `repositories/${this.name}`;
    await within(join(this.base, 'repositories'), (parent) =>
      within(join(parent, this.name), async (root) => {
        for (const name of ['header', 'keys'])
          files.push({
            path: `${legacy}/${name}`,
            bytes: await readBounded(join(root, name), 65536),
          });
      }),
    );
    const journal = `${installation}-k${generation}`;
    try {
      await within(join(this.base, 'revocations'), (parent) =>
        within(join(parent, journal), async (root) => {
          for await (const { name } of await opendir(root + '/.'))
            if (name === 'checkpoint' || /^[1-9][0-9]{0,15}$/.test(name))
              files.push({
                path: `revocations/${journal}/${name}`,
                bytes: await readBounded(join(root, name), 65536),
              });
        }),
      );
    } catch (error) {
      // No device was ever removed.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return files.sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /** The highest reserved revocation number; a restore warns when entries are missing. */
  async revocationCounter(): Promise<number | undefined> {
    const journal = `${this.name.slice(0, 36)}-k${this.name.slice(this.name.lastIndexOf('-r') + 2)}`;
    try {
      const value = await within(join(this.base, 'revocations'), (parent) =>
        within(join(parent, journal), (root) => readBounded(join(root, 'sequence'), 32)),
      );
      const text = value.toString();
      return /^(0|[1-9][0-9]{0,15})$/.test(text) ? Number(text) : undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  private async repository<T>(action: (root: string) => Promise<T>): Promise<T> {
    try {
      return await within(join(this.base, 'compact-v2'), (parent) =>
        within(join(parent, this.name), action),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new SnapshotGoneError();
      throw error;
    }
  }
}
