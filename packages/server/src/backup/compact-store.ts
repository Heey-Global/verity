import { CompactSpace } from './compact-space.js';
import { BackupSpaceError, type BackupDestination } from './destination.js';
import { createHmac } from 'node:crypto';
import { mkdir, opendir, lstat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openBackupDirectory } from './directory.js';
import { readBounded, writeDurable } from './repository.js';
import { withRepositoryLock } from './repository-lock.js';
import { validateRepositoryName } from './format.js';
import { decodeRecoveryKey, openMetadata, sealMetadata, type BackupHostKeys } from './crypto.js';
import {
  blockSize,
  digest,
  pack,
  pageBytes,
  readRoot,
  RecordCheck,
  signRoot,
  type CompactRecord,
  type CompactRoot,
} from './compact-format.js';
import { decodePage, encodePage } from './compact-page.js';
import { GC_GRACE_MS } from './retention.js';

const maxEnvelope = pageBytes + 65600;
const objectName = /^[a-f0-9]{64}$/;

// Parent must be a trusted directory or a pinned capability. Never follow
// destination-controlled components. New directories must survive a crash.
async function directory<T>(
  parent: string,
  name: string,
  create: boolean,
  operation: (path: string) => Promise<T>,
) {
  const path = join(parent, name);
  if (create) {
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const handle = await openBackupDirectory(parent + '/.');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
  const handle = await openBackupDirectory(path);
  try {
    return await operation('/proc/' + process.pid + '/fd/' + handle.fd);
  } finally {
    await handle.close();
  }
}

const SQLITE_FULL = 13;
function outOfSpace(error: unknown) {
  const { code, errcode } = (error ?? {}) as { code?: unknown; errcode?: unknown };
  return (
    error instanceof BackupSpaceError ||
    code === 'ENOSPC' ||
    code === 'EDQUOT' ||
    errcode === SQLITE_FULL
  );
}
/** Whatever cannot be told counts as existing. */
async function exists(path: string) {
  return lstat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => error.code !== 'ENOENT',
  );
}

async function object(
  root: string,
  id: string,
  bytes?: Buffer,
  space?: CompactSpace,
  created?: (id: string) => void,
) {
  if (!objectName.test(id)) throw new Error('Invalid V2 object ID');
  return directory(root, id.slice(0, 2), !!bytes, async (shard) => {
    const path = join(shard, id);
    if (bytes) {
      try {
        await space?.charge(bytes.length + 4096);
        await writeDurable(path, bytes, true);
        created?.(id);
        if (space) space.added += BigInt(bytes.length);
        return bytes;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    const value = await readBounded(path, maxEnvelope);
    if (digest(value) !== id) throw new Error('V2 object mismatch');
    return value;
  });
}

// Reference blocks contain only hashes of encrypted pages. Authentication
// flows from the signed root through each ordered block to every page.
async function* references(root: CompactRoot, load: (id: string) => Promise<Buffer>) {
  let remaining = root.pages;
  for (const id of root.blocks) {
    const block = await load(id);
    if (digest(block) !== id || block.length !== Math.min(blockSize, remaining) * 32)
      throw new Error('Invalid V2 references');
    for (let i = 0; i < block.length; i += 32) {
      yield block.toString('hex', i, i + 32);
      remaining--;
    }
  }
  if (remaining !== 0) throw new Error('Missing V2 references');
}

function location<T>(
  base: string,
  name: string,
  create: boolean,
  fn: (root: string) => Promise<T>,
) {
  validateRepositoryName(name);
  return directory(base, 'compact-v2', create, (parent) => directory(parent, name, create, fn));
}

// Only authenticated partial roots may be skipped. A damaged newer root
// must fail selection rather than silently testing an older backup.
export async function newestCompactSnapshot(
  base: string,
  repository: string,
  key: string,
  signal: AbortSignal,
) {
  const verification = decodeRecoveryKey(key).verificationKey;
  const target = await location(base, repository, false, (root) =>
    findComplete(root, repository, verification, signal),
  );
  if (!target) throw new Error('No complete compact snapshot');
  return target;
}

async function findComplete(
  root: string,
  repository: string,
  verification: string,
  signal: AbortSignal,
) {
  const candidates: number[] = [];
  for await (const entry of await opendir(root + '/.')) {
    signal.throwIfAborted();
    if (!entry.name.startsWith('snapshot-')) continue;
    const number = Number(entry.name.slice('snapshot-'.length));
    if (
      !entry.isFile() ||
      !Number.isSafeInteger(number) ||
      number < 1 ||
      entry.name !== 'snapshot-' + String(number) ||
      candidates.length >= 100000
    )
      throw new Error('Invalid compact snapshot candidate');
    candidates.push(number);
  }
  for (const sequence of candidates.sort((a, b) => b - a)) {
    signal.throwIfAborted();
    const manifest = readRoot(
      verification,
      await readBounded(join(root, 'snapshot-' + String(sequence)), pageBytes),
      repository,
      sequence,
    );
    if (manifest.complete) return { format: 2 as const, repository, sequence, kind: manifest.kind };
  }
  return undefined;
}

export async function readCompact(
  base: string,
  name: string,
  sequence: number,
  key: string,
  consume: (item: CompactRecord, complete: boolean) => Promise<void>,
  signal?: AbortSignal,
  expected?: CompactRoot,
) {
  if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error('Invalid V2 sequence');
  return location(base, name, false, async (root) => {
    const manifest = readRoot(
      decodeRecoveryKey(key).verificationKey,
      await readBounded(join(root, 'snapshot-' + sequence), pageBytes),
      name,
      sequence,
    );
    if (expected && JSON.stringify(expected) !== JSON.stringify(manifest))
      throw new Error('Compact snapshot changed');
    const check = new RecordCheck();
    for await (const id of references(manifest, (id) => object(root, id))) {
      signal?.throwIfAborted();
      const page = await decodePage(await openMetadata(key, await object(root, id), signal));
      if (!page.length || page.length > pageBytes || page.at(-1) !== 10)
        throw new Error('Invalid V2 page');
      let start = 0,
        count = 0;
      while (start < page.length) {
        signal?.throwIfAborted();
        const end = page.indexOf(10, start);
        if (++count > 2048) throw new Error('Oversized V2 page');
        await consume(
          check.accept(
            JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(page.subarray(start, end))),
          ),
          manifest.complete,
        );
        start = end + 1;
      }
    }
    check.finish(manifest.complete);
    return manifest;
  });
}

// Rescue is a verified record export only. Never dispatch installation,
// pointer relocation, checkout commands or a normal restore from this path.
export async function exportPartialCompact(
  source: { base: string; name: string; sequence: number; key: string; signal?: AbortSignal },
  consume: (record: CompactRecord) => Promise<void>,
) {
  const { base, name, sequence, key, signal } = source;
  const manifest = await readCompact(base, name, sequence, key, async () => {}, signal);
  if (manifest.complete) throw new Error('Expected incomplete snapshot for rescue');
  return readCompact(
    base,
    name,
    sequence,
    key,
    async (record) => {
      await consume(record);
    },
    signal,
    manifest,
  );
}

// Cache lives only on trusted local storage. Neither restore nor reachability
// depends on it. Authenticate the mapping as well as checking ciphertext.
export class CompactStore {
  constructor(
    private base: string,
    private state: string,
    private name: string,
    private host: BackupHostKeys,
  ) {
    validateRepositoryName(name);
  }
  spaceGuard(destination: BackupDestination, run: string) {
    return new CompactSpace(destination, run, this.base, join(this.state, 'compact-v2', this.name));
  }
  private async locked<T>(fn: (root: string, db: DatabaseSync) => Promise<T>, create = true) {
    const local = join(this.state, 'compact-v2', this.name);
    await mkdir(local, { recursive: true, mode: 0o700 });
    return location(this.base, this.name, create, (root) =>
      withRepositoryLock(root + '/.', async () => {
        const db = new DatabaseSync(join(local, 'index.sqlite'));
        try {
          db.exec(
            'PRAGMA cache_size=-4096; CREATE TABLE IF NOT EXISTS pages (key TEXT PRIMARY KEY,id TEXT,mac TEXT) WITHOUT ROWID',
          );
          return await fn(root, db);
        } finally {
          db.close();
        }
      }),
    );
  }
  // Host state, separate from the disposable page index. Record intent before
  // publication so a crash cannot turn a missing V2 root into a successful V1 probe.
  private checkpointPath(complete: boolean) {
    return join(this.state, (complete ? 'complete-' : 'partial-') + this.name);
  }

  async expected(complete: boolean) {
    try {
      const value = (await readBounded(this.checkpointPath(complete), 32)).toString();
      if (!/^(0|[1-9][0-9]*)$/.test(value) || !Number.isSafeInteger(Number(value)))
        throw new Error('Invalid V2 checkpoint');
      return Number(value);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
  }

  async partialCatalogExpected() {
    try {
      await lstat(this.checkpointPath(false));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }

  private checkpoint(complete: boolean, sequence: number) {
    return writeDurable(this.checkpointPath(complete), Buffer.from(String(sequence)), false);
  }

  async hasComplete(signal: AbortSignal) {
    const expected = await this.expected(true);
    let entered = false;
    try {
      return await location(this.base, this.name, false, async (root) => {
        entered = true;
        const selected = await findComplete(root, this.name, this.host.verificationKey, signal);
        if ((selected?.sequence ?? 0) < expected)
          throw new Error('Missing latest complete V2 snapshot');
        return !!selected;
      });
    } catch (error) {
      if (!expected && !entered && (error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }

  async catalog() {
    return location(this.base, this.name, false, async (root) => {
      const entries = [];
      for await (const entry of await opendir(root + '/.')) {
        if (!entry.name.startsWith('snapshot-')) continue;
        if (
          !entry.isFile() ||
          !/^snapshot-[1-9][0-9]{0,15}$/.test(entry.name) ||
          entries.length >= 50000
        )
          throw new Error('Invalid V2 catalog');
        const bytes = await readBounded(join(root, entry.name), pageBytes);
        const { sequence, capturedAt, kind, complete } = readRoot(
          this.host.verificationKey,
          bytes,
          this.name,
          Number(entry.name.slice(9)),
        );
        entries.push({
          sequence,
          capturedAt,
          preUpdate: kind === 'pre-update',
          complete,
          hash: digest(bytes),
        });
      }
      return entries;
    });
  }

  // Only signed incomplete roots participate in this independent window.
  // Never rely on file times, names alone, or the disposable host cache.
  private async partialRoots(root: string, signal?: AbortSignal) {
    const partial: { sequence: number; capturedAt: string }[] = [];
    for await (const entry of await opendir(root + '/.')) {
      signal?.throwIfAborted();
      if (!/^snapshot-[1-9][0-9]{0,15}$/.test(entry.name)) continue;
      const snapshot = readRoot(
        this.host.verificationKey,
        await readBounded(join(root, entry.name), pageBytes),
        this.name,
        Number(entry.name.slice(9)),
      );
      if (!snapshot.complete)
        partial.push({ sequence: snapshot.sequence, capturedAt: snapshot.capturedAt });
    }
    return partial.sort((a, b) => b.sequence - a.sequence);
  }
  async listPartial(signal?: AbortSignal) {
    return this.locked((root) => this.partialRoots(root, signal));
  }
  async write(
    info: Pick<CompactRoot, 'sequence' | 'capturedAt' | 'kind'> & { complete?: boolean },
    records: AsyncIterable<CompactRecord>,
    signal?: AbortSignal,
    space?: CompactSpace,
  ) {
    return this.locked(async (root, db) => {
      await space?.check(root);
      const mac = (bytes: Uint8Array | string) =>
        createHmac('sha256', Buffer.from(this.host.fingerprintKey, 'base64url'))
          .update(
            // Also keeps the pages apart that a release without compression cannot read: after
            // a rollback it must not refer to one of these from a new snapshot.
            'compact-v2-zstd:' +
              this.name +
              ':' +
              this.host.recipient +
              ':' +
              this.host.verificationKey +
              ':',
          )
          .update(bytes)
          .digest('hex');
      const lookup = db.prepare('SELECT id,mac FROM pages WHERE key=?');
      const save = db.prepare('INSERT OR REPLACE INTO pages VALUES(?,?,?)');
      db.exec(
        'PRAGMA temp_store=FILE; DROP TABLE IF EXISTS temp.created; CREATE TEMP TABLE created(id TEXT PRIMARY KEY) WITHOUT ROWID',
      );
      const remember = db.prepare('INSERT OR IGNORE INTO created VALUES(?)');
      const created = (id: string) => void remember.run(id);
      const blocks: string[] = [];
      let ids: Buffer[] = [];
      let pages = 0;
      async function flush() {
        const block = Buffer.concat(ids);
        const id = digest(block);
        await object(root, id, block, space, created);
        blocks.push(id);
        ids = [];
      }
      let complete = true;
      async function* tracked() {
        for await (const record of records) {
          if (record.type === 'incomplete') complete = false;
          yield record;
        }
      }
      try {
        for await (const page of pack(tracked(), () => info.complete ?? complete)) {
          signal?.throwIfAborted();
          if (++pages > blockSize * 16384) throw new Error('V2 page limit');
          const key = mac(page);
          const cached = lookup.get(key);
          let id: string | undefined;
          if (
            cached &&
            typeof cached.id === 'string' &&
            cached.mac === mac(key + ':' + cached.id)
          ) {
            try {
              await object(root, cached.id);
              id = cached.id;
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            }
          }
          if (!id) {
            const bytes = await sealMetadata(this.host, await encodePage(page));
            id = digest(bytes);
            await object(root, id, bytes, space, created);
            save.run(key, id, mac(key + ':' + id));
          }
          ids.push(Buffer.from(id, 'hex'));
          if (ids.length === blockSize) await flush();
        }
        if (ids.length) await flush();
        const manifest: CompactRoot = {
          ...info,
          complete,
          format: 2,
          repository: this.name,
          blocks,
          pages,
        };
        const envelope = signRoot(this.host, manifest);
        signal?.throwIfAborted();
        const previous = complete ? [] : await this.partialRoots(root, signal);
        if (previous.some((p) => p.sequence >= manifest.sequence))
          throw new Error('Out of order partial snapshot');
        signal?.throwIfAborted();
        await space?.check(root);
        signal?.throwIfAborted();
        const prior = await this.expected(complete);
        if (manifest.sequence < prior) throw new Error('V2 sequence regression');
        const publication = join(root, 'snapshot-' + manifest.sequence);
        // Partial captures may never recur. Require their directory before
        // linking, but advance the partial sequence only after durable publication.
        if (complete) await this.checkpoint(true, manifest.sequence);
        else if (!prior) await this.checkpoint(false, 0);
        try {
          await writeDurable(publication, envelope, true);
        } catch (error) {
          // A directory sync can fail after publication. Only undo a reservation
          // when this pinned directory proves the root was never linked.
          await lstat(publication).catch(async (failure: NodeJS.ErrnoException) => {
            if (complete && failure.code === 'ENOENT') await this.checkpoint(true, prior);
          });
          throw error;
        }
        if (!complete) await this.checkpoint(false, manifest.sequence);
        if (space) space.added += BigInt(envelope.length);
        // The scheduler skips normal maintenance on failure. Keep the latest
        // three rescue roots here. Shared pages remain subject to normal GC.
        for (const old of previous.slice(2)) {
          const path = join(root, 'snapshot-' + old.sequence);
          const snapshot = readRoot(
            this.host.verificationKey,
            await readBounded(path, pageBytes),
            this.name,
            old.sequence,
          );
          if (snapshot.complete) throw new Error('Changed partial snapshot');
          await unlink(path);
        }
        return manifest;
      } catch (error) {
        // Without a root nothing refers to these, and the next run would find even less room:
        // normal collection leaves them for a day and does not run after a failure.
        if (outOfSpace(error) && !(await exists(join(root, 'snapshot-' + info.sequence))))
          for (const row of db.prepare('SELECT id FROM created').iterate()) {
            const id = String(row.id);
            await directory(root, id.slice(0, 2), false, (shard) => unlink(join(shard, id))).catch(
              () => undefined,
            );
          }
        throw error;
      }
    });
  }

  // Only collect unreferenced objects. Retention of published roots is separate.
  async collect(
    signal?: AbortSignal,
    policy?: {
      roots: Map<number, string>;
      remove: Set<number>;
      allowed: () => Promise<boolean>;
    },
  ) {
    return this.locked(async (root, db) => {
      db.exec(
        'PRAGMA temp_store=FILE; PRAGMA temp.cache_size=-4096; CREATE TEMP TABLE live(id TEXT PRIMARY KEY) WITHOUT ROWID; BEGIN',
      );
      const mark = db.prepare('INSERT OR IGNORE INTO live VALUES(?)');
      const has = db.prepare('SELECT 1 FROM live WHERE id=?');
      const shards: string[] = [];
      const seen = new Set<number>();
      let newestRetained = 0;
      for await (const entry of await opendir(root + '/.')) {
        signal?.throwIfAborted();
        if (/^[a-f0-9]{2}$/.test(entry.name)) {
          shards.push(entry.name);
          continue;
        }
        if (/^\.pending-[0-9a-f]{32}$/.test(entry.name)) continue;
        if (!/^snapshot-[1-9][0-9]{0,15}$/.test(entry.name)) throw new Error('Unknown V2 entry');
        const bytes = await readBounded(join(root, entry.name), pageBytes);
        const manifest = readRoot(
          this.host.verificationKey,
          bytes,
          this.name,
          Number(entry.name.slice(9)),
        );
        if (policy) {
          if (policy.roots.get(manifest.sequence) !== digest(bytes))
            throw new Error('Changed V2 catalog');
          seen.add(manifest.sequence);
          if (policy.remove.has(manifest.sequence)) continue;
          if (manifest.complete) newestRetained = Math.max(newestRetained, manifest.sequence);
        }
        for (const id of manifest.blocks) mark.run(id);
        for await (const id of references(manifest, (id) => object(root, id))) {
          signal?.throwIfAborted();
          if (mark.run(id).changes) await object(root, id);
        }
      }
      db.exec('COMMIT');
      if (policy) {
        if (seen.size !== policy.roots.size) throw new Error('Missing V2 root');
        const handle = await openBackupDirectory(root + '/.');
        try {
          for (const sequence of policy.remove) {
            if (!(await policy.allowed())) return 0;
            const path = join(root, 'snapshot-' + sequence);
            if (digest(await readBounded(path, pageBytes)) !== policy.roots.get(sequence))
              throw new Error('Changed V2 root');
            // Retention is the only operation allowed to retire a complete checkpoint.
            if (sequence === (await this.expected(true)))
              await this.checkpoint(true, newestRetained);
            await unlink(path);
          }
          await handle.sync();
        } finally {
          await handle.close();
        }
      }
      let removed = 0;
      const cutoff = Date.now() - GC_GRACE_MS;
      for (const shard of shards)
        await directory(root, shard, false, async (path) => {
          for await (const entry of await opendir(path + '/.')) {
            signal?.throwIfAborted();
            if (
              !objectName.test(entry.name) ||
              !entry.name.startsWith(shard) ||
              has.get(entry.name)
            )
              continue;
            const file = join(path, entry.name);
            const stat = await lstat(file);
            if (stat.isFile() && stat.mtimeMs < cutoff) {
              if (policy && !(await policy.allowed())) return;
              await unlink(file);
              removed++;
            }
          }
        });
      db.exec('DELETE FROM pages WHERE id NOT IN (SELECT id FROM live); DROP TABLE temp.live');
      return removed;
    }, !policy);
  }
}
