import { it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile, readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkVolumes, CompactEstimate, StagingSpaceError } from './compact-space.js';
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
it('budgets a large Git pack and COPY without assuming compression or deduplication', () => {
  const size = new CompactEstimate();
  const gib = 1024n ** 3n;
  size.add(
    {
      path: 'workspaces/a/.git/pack',
      mode: 0o600,
      sizeBytes: 11n * gib,
      source: async function* () {},
    },
    true,
  );
  const { target, stage } = size.demand(14n * gib);
  expect(target.bytes).toBeGreaterThan(25n * gib);
  expect(stage.bytes).toBeGreaterThan(25n * gib);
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
    limited.space = false;
    async function actual() {
      let total = 0n;
      for (const path of await readdir(repo, { recursive: true })) {
        const entry = await stat(join(repo, path), { bigint: true });
        if (entry.isFile()) total += entry.size;
      }
      return total;
    }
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
