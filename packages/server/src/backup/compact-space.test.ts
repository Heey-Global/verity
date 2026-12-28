import { it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  checkVolumes,
  volumeBudgets,
  CompactEstimate,
  serverReserve,
  StagingSpaceError,
} from './compact-space.js';
import { BACKUP_RESERVE, BackupDestination, BackupSpaceError } from './destination.js';
import { diagnose } from './diagnostics.js';
import { generateBackupKeys } from './crypto.js';
import { CompactStore } from './compact-store.js';
import { digest, type CompactRecord } from './compact-format.js';

const demand = {
  target: { bytes: 100n, nodes: 3n },
  stage: { bytes: 200n, nodes: 4n },
  cache: { bytes: 10n, nodes: 1n },
};
const disk = { available: BACKUP_RESERVE + 310n, dev: 1n, freeNodes: 72n };
it('adds concurrent requirements by device, including cache and reserve once', () => {
  const volumes = { target: disk, stage: disk, cache: disk };
  expect(checkVolumes(volumes, demand)).toBe(310n);
  expect(() =>
    checkVolumes({ ...volumes, stage: { ...disk, available: disk.available - 1n } }, demand),
  ).toThrow(BackupSpaceError);
  expect(() => checkVolumes({ ...volumes, target: { ...disk, freeNodes: 71n } }, demand)).toThrow(
    'inodes',
  );
});
it('checks separate volumes independently and identifies staging shortage', () => {
  const volumes = {
    target: { ...disk, available: BACKUP_RESERVE + 100n },
    stage: { ...disk, dev: 2n },
    cache: { ...disk, dev: 2n },
  };
  expect(checkVolumes(volumes, demand)).toBe(100n);
  volumes.stage.available = BACKUP_RESERVE + 209n;
  expect(() => checkVolumes(volumes, demand)).toThrow(StagingSpaceError);
  expect(diagnose(new StagingSpaceError(), 'files').reason).toBe('staging-space');
});
const gib = 1024n ** 3n;
const file = (path: string, sizeBytes: bigint) => ({
  path,
  mode: 0o600,
  sizeBytes,
  source: async function* () {},
});
it('budgets packs in full, content at half and the export stream uncompressed', () => {
  const size = new CompactEstimate();
  size.add(file('workspaces/a/.git/pack', 11n * gib), true);
  const { target, stage, spool } = size.demand(14n * gib);
  // 11 GiB of packs, and 21 GiB of exported text that compresses.
  expect(target.bytes).toBeGreaterThan((43n * gib) / 2n);
  expect(target.bytes).toBeLessThan(25n * gib);
  expect(stage.bytes).toBeGreaterThan(32n * gib);
  // The copy of the pack is on the disk by the time the rest is checked.
  expect(spool.bytes).toBeGreaterThan(21n * gib);
  expect(spool.bytes).toBeLessThan(22n * gib);
});
it('counts files that Git tracks once, however many checkouts hold them', () => {
  const size = new CompactEstimate();
  for (let i = 0; i < 100; i++) size.add(file(`sessions/${String(i)}/src`, gib));
  const all = size.demand(0n).target.bytes;
  size.reference(90n * gib);
  const own = size.demand(0n).target.bytes;
  expect(own).toBeLessThan(all / 5n);
  // Changed files are stored after all, so tracked ones never count for nothing.
  size.reference(100n * gib);
  expect(size.demand(0n).target.bytes).toBeGreaterThan(5n * gib);
  size.reference(1000n * gib);
  expect(size.demand(0n).target.bytes).toBeLessThan(gib);
});
it('does not take the blocks of many small Git files for content of the checkout', () => {
  const size = new CompactEstimate();
  size.add(file('workspaces/a/file', gib));
  const before = size.demand(0n).target.bytes;
  for (let i = 0; i < 300_000; i++) size.add(file('.git/objects/x', 1n), true);
  expect(size.demand(0n).target.bytes).toBeGreaterThan(before);
});
it('keeps room for the server on its own disk only', () => {
  expect(serverReserve(100n * gib)).toBe(5n * gib);
  expect(serverReserve(4000n * gib)).toBe(10n * gib);
  const own = { ...disk, keep: 1000n };
  expect(() => checkVolumes({ target: own, stage: own, cache: own }, demand)).toThrow(
    BackupSpaceError,
  );
  const roomy = { ...own, available: own.available + 1000n };
  expect(checkVolumes({ target: roomy, stage: roomy, cache: roomy }, demand)).toBe(310n);
});
it('allows separate data and metadata pages for each 50 KiB file', () => {
  const size = new CompactEstimate();
  for (let i = 0; i < 4096; i++)
    size.add({
      path: 'knowledge/' + i,
      mode: 0o600,
      sizeBytes: 50n * 1024n,
      source: async function* () {},
    });
  expect(size.demand(0n).target.nodes).toBeGreaterThan(2n * 4096n);
});
const limited = vi.hoisted(() => ({ space: false, nodes: -1n }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...original,
    statfs: async (path: string, options: { bigint: true }) => {
      const actual = await original.statfs(path, options);
      if (limited.nodes >= 0n) return { ...actual, files: 10000n, ffree: limited.nodes };
      return limited.space ? { ...actual, bavail: 0n } : actual;
    },
  };
});
it('rechecks mid-stream and before signing off, and measures only new repository bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'compact-space-'));
  const id = randomUUID(),
    name = id + '-r1';
  await writeFile(join(root, '.verity-backup-target'), id);
  const dest = await BackupDestination.open(root, id);
  try {
    const { host } = await generateBackupKeys();
    const store = new CompactStore(root, join(root, 'cache'), name, host);
    const guard = store.spaceGuard(dest, root);
    const repo = join(root, 'compact-v2', name);
    const info = { capturedAt: new Date().toISOString(), kind: 'manual' as const };
    async function* records(drop = false): AsyncGenerator<CompactRecord> {
      const data = Buffer.alloc(80000, 42);
      yield {
        type: 'file',
        path: 'knowledge/a',
        size: data.length,
        digest: digest(data),
        mode: 0o600,
      };
      yield { type: 'data', bytes: data.toString('base64') };
      limited.space = drop;
    }
    await guard.start(new CompactEstimate(), 0n);
    limited.nodes = 192n;
    await guard.check();
    limited.nodes = 63n;
    await expect(
      (async () => {
        for (let i = 0; i < 16; i++) await guard.charge(4096);
      })(),
    ).rejects.toThrow('inodes');
    limited.nodes = -1n;
    await guard.check();
    limited.space = true;
    await expect(guard.charge(8 * 1024 * 1024)).rejects.toThrow(BackupSpaceError);
    limited.space = false;
    await guard.check();
    await expect(
      store.write({ ...info, sequence: 1 }, records(true), undefined, guard),
    ).rejects.toThrow(BackupSpaceError);
    await expect(readFile(join(repo, 'snapshot-1'))).rejects.toMatchObject({ code: 'ENOENT' });
    // Collection would leave them for a day, on a disk that is full.
    const left = await readdir(repo, { recursive: true });
    expect(left.filter((path) => /[0-9a-f]{64}$/.test(path))).toEqual([]);
    limited.space = false;
    async function actual() {
      let total = 0n;
      for (const path of await readdir(repo, { recursive: true })) {
        const entry = await stat(join(repo, path), { bigint: true });
        if (entry.isFile()) total += entry.size;
      }
      return total;
    }
    // The host index has no room left, although the destination still has.
    const full = Object.assign(new Error('database or disk is full'), { errcode: 13 });
    await expect(
      store.write(
        { ...info, sequence: 1 },
        (async function* () {
          yield* records();
          throw full;
        })(),
        undefined,
        guard,
      ),
    ).rejects.toBe(full);
    expect(
      (await readdir(repo, { recursive: true })).filter((path) => /[0-9a-f]{64}$/.test(path)),
    ).toEqual([]);
    for (const sequence of [1, 2]) {
      const before = await actual();
      const current = store.spaceGuard(dest, root);
      await current.start(new CompactEstimate(), 0n);
      await store.write({ ...info, sequence }, records(), undefined, current);
      expect(current.added).toBe((await actual()) - before);
      if (sequence === 2)
        expect(current.added).toBe((await stat(join(repo, 'snapshot-2'), { bigint: true })).size);
    }
  } finally {
    limited.space = false;
    limited.nodes = -1n;
    await dest.close();
    await rm(root, { recursive: true, force: true });
  }
});

it('reconciles file scopes and exact byte budgets beyond the safe integer range', () => {
  const size = new CompactEstimate();
  const huge = 2n ** 55n + 1n;
  size.add(file('sessions/a/one', 11n));
  size.add(file('workspaces/b/two', 13n));
  size.add(file('workspaces/b/.git/pack', huge), true);
  size.add(file('knowledge/page', 17n));
  size.add(file('archives/export', 19n));
  size.add(file('other', 23n));
  size.reference(20n);
  size.incomplete();
  const { breakdown: b, target, stage } = size.demand(101n);
  expect(b).toMatchObject({
    partial: true,
    databaseBytes: '101',
    exportBytes: '151',
    gitBytes: String(huge),
    worktreeBytes: '24',
    knowledgeBytes: '17',
    archiveBytes: '19',
    unknownBytes: '23',
    referenceDiscountBytes: '18',
  });
  const content = 24n + 17n + 19n + 23n - 18n + 151n;
  const overhead = 16n * 1024n ** 2n;
  expect(target.bytes).toBe(
    (content + BigInt(b.metadataBytes)) / 2n + huge + (content + huge) / 16n + overhead,
  );
  const temporary = BigInt(b.spoolBytes) + 2n * BigInt(b.metadataBytes);
  expect(stage.bytes).toBe(
    BigInt(b.stagingGitBytes) +
      (temporary > BigInt(b.retryBytes) ? temporary : BigInt(b.retryBytes)) +
      overhead,
  );
});
it('groups shared devices and adds each reserve only once without disclosing device IDs', () => {
  const server = { ...disk, dev: 9988n, keep: 1234n };
  expect(volumeBudgets({ target: disk, stage: server, cache: server }, demand)).toEqual([
    {
      roles: ['target'],
      plannedBytes: '100',
      reserveBytes: String(BACKUP_RESERVE),
      serverReserveBytes: '0',
      requiredFreeBytes: String(BACKUP_RESERVE + 100n),
    },
    {
      roles: ['stage', 'cache'],
      plannedBytes: '210',
      reserveBytes: String(BACKUP_RESERVE + 1234n),
      serverReserveBytes: '1234',
      requiredFreeBytes: String(BACKUP_RESERVE + 1444n),
    },
  ]);
});
