import {
  chmod,
  cp,
  link,
  lstat,
  open,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { recoveryInspector, inspectRecovery, witness, readProof } from './dependency-proof.js';
import { archiveWitness, recordAssessment, type RecoveryResults } from './recovery-witness.js';
import { saveSweep, restoreSweep } from './session-storage-checkpoint.js';
import { reclaimPreservedDependencies } from './preserved-dependencies.js';
import { UNPROVEN_RETENTION_MS } from './unproven-dependencies.js';
const withoutBirth = vi.hoisted(() => ({ path: '' }));
const afterStat = vi.hoisted(() => vi.fn<(path: unknown) => Promise<void>>());
vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...fs,
    open: vi.fn(fs.open),
    async lstat(...args: Parameters<typeof fs.lstat>) {
      const stat = await fs.lstat(...args);
      await afterStat(args[0]);
      if (withoutBirth.path === args[0] && stat)
        Object.defineProperty(stat, 'birthtimeNs', { value: 0n });
      return stat;
    },
  };
});
const bases: string[] = [];
afterEach(async () => {
  afterStat.mockReset();
  withoutBirth.path = '';
  for (const root of bases.splice(0)) await rm(root, { recursive: true, force: true });
});
const commands = ['edge', 'connector'];
const identity = 'a'.repeat(64),
  generation = 'b'.repeat(36);
const receipt = '.verity-install.json';
async function fixture(tamper = false) {
  const base = await mkdtemp(join(tmpdir(), 'proof-'));
  bases.push(base);
  const root = join(base, 'repo'),
    workspace = join(root, '.verity-sessions', 'sample');
  const git = join(root, '.git', 'worktrees', 'sample');
  const copy = join(git, 'verity-dependencies-preserved', '1d9c5cfc-0000-0000-0000-000000000001');
  const tree = join(workspace, 'node_modules');
  const shared = join(root, '.git', 'verity-dependencies', identity, 'node_modules');
  const config = { mode: 'observe' as const, directory: join(base, 'protected') };
  const signal = new AbortController().signal;
  for (const dir of [
    dirname(copy),
    join(shared, '.bin'),
    join(shared, '@verity'),
    join(workspace, 'packages/preview-tunnel'),
    join(shared, '../packages/preview-tunnel'),
  ])
    await mkdir(dir, { recursive: true });
  await writeFile(
    join(shared, '../packages/preview-tunnel/package.json'),
    JSON.stringify({
      name: '@verity/preview-tunnel',
      bin: Object.fromEntries(
        commands.map((k) => ['verity-preview-' + k, './dist/' + k + '-main.js']),
      ),
    }),
  );
  await symlink('../../packages/preview-tunnel', join(shared, '@verity/preview-tunnel'));
  await writeFile(join(shared, receipt), JSON.stringify({ identity, generation }), { mode: 0o444 });
  await writeFile(join(shared, 'tool'), 'original', { mode: 0o444 });
  await writeFile(join(shared, '../receipt.json'), identity);
  await writeFile(join(shared, '../sealed'), 'v1');
  const request = { identity, id: 'ticket' };
  const auth = async () => true;
  await witness(config, root, workspace, { ...request, action: 'inventory-begin' }, signal, auth);
  await delay(30);
  await cp(shared, tree, { recursive: true, verbatimSymlinks: true });
  for (const k of commands)
    await symlink(
      '../../packages/preview-tunnel/dist/' + k + (tamper ? '-other' : '-main') + '.js',
      join(tree, '.bin/verity-preview-' + k),
    );
  await expect(
    witness(config, root, workspace, { ...request, action: 'inventory-witness' }, signal, auth),
  ).rejects.toThrow();
  await expect(readProof(config, root, tree, identity)).rejects.toThrow();
  await rename(tree, copy);
  const inspect = (s = signal) => inspectRecovery(config, root, workspace, copy, s);
  return { base, root, workspace, git, tree, copy, config, shared, signal, inspect };
}
it('explains both activation links without broadening the live comparator or following targets', async () => {
  const f = await fixture();
  await link(join(f.copy, 'tool'), join(f.base, 'external'));
  expect(await f.inspect()).toMatchObject({
    status: 'verified',
    links: 2,
    protected: true,
    reclaimableBytes: null,
    externalLinkBytes: expect.any(Number),
  });
  const report = { blockers: [], dependenciesRemoved: [], comparedDependencyBytes: 0 };
  const seen: RecoveryResults = { rows: [], truncated: false };
  await reclaimPreservedDependencies(f.root, f.git, report, f.signal, Date.now(), true, async () =>
    recordAssessment(seen, await f.inspect()),
  );
  expect(seen.rows[0]?.status).toBe('verified');
  expect(report.dependenciesRemoved).toEqual([]);
  expect(report.blockers).toMatchObject([{ reason: 'Dependency directory entries differ' }]);
  await mkdir(join(f.copy, '.vite-temp'));
  await mkdir(join(f.copy, '.vitest-cache'));
  await chmod(join(f.copy, receipt), 0o644);
  await writeFile(join(f.copy, receipt), JSON.stringify({ identity }));
  expect(await f.inspect()).toMatchObject({ status: 'legacy', protected: true, links: null });
});
it('rejects undeclared bin targets at activation', async () => {
  const f = await fixture(true);
  expect((await f.inspect()).status).not.toBe('verified');
});
it('retains the independent record after central retirement and rejects altered files and rights', async () => {
  const f = await fixture();
  await rm(dirname(f.shared), { recursive: true });
  expect((await f.inspect()).status).toBe('verified');
  const file = join(f.copy, 'tool');
  await chmod(file, 0o644);
  expect((await f.inspect()).status).toBe('mismatch');
  await writeFile(file, 'modified');
  await chmod(file, 0o444);
  expect((await f.inspect()).status).toBe('mismatch');
});
it('fails closed on a replacement generation or workspace and on redirected links', async () => {
  const f = await fixture();
  expect(
    (await inspectRecovery(f.config, f.root, join(dirname(f.workspace), 'other'), f.copy, f.signal))
      .status,
  ).not.toBe('verified');
  const name = join(f.copy, '.bin/verity-preview-edge');
  await rm(name);
  await symlink('/outside', name);
  expect(await f.inspect()).toMatchObject({
    reason: 'path-mismatch',
    next: 'validate-path',
    protected: true,
  });
  await chmod(join(f.copy, receipt), 0o644);
  await writeFile(join(f.copy, receipt), JSON.stringify({ identity, generation: 'c'.repeat(36) }));
  expect(await f.inspect()).toMatchObject({
    status: 'missing',
    reason: 'archive-missing',
    next: 'obtain-original',
  });
});
it('preserves interrupted results across restart, replaces retries and rejects corrupt evidence', async () => {
  const f = await fixture();
  const results: RecoveryResults = { rows: [], truncated: false };
  recordAssessment(results, await f.inspect(AbortSignal.abort()));
  const path = join(f.base, 'sweep');
  await saveSweep(
    path,
    new Set(),
    undefined,
    [],
    false,
    undefined,
    undefined,
    [],
    false,
    {},
    results,
  );
  const resumed = (await restoreSweep(path))!.recoveryAssessment!;
  expect(resumed.rows[0]).toMatchObject({
    status: 'interrupted',
    reason: 'interrupted',
    next: 'retry',
  });
  recordAssessment(resumed, await f.inspect());
  recordAssessment(resumed, await f.inspect());
  expect(resumed.rows).toHaveLength(1);
  expect(resumed.rows[0]?.status).toBe('verified');
  expect(JSON.stringify(resumed)).not.toContain(f.root);
  const scope = (await readdir(f.config.directory))[0]!;
  const folder = join(f.config.directory, scope);
  const file = join(folder, (await readdir(folder))[0]!);
  const raw = await readFile(file, 'utf8');
  await expect(
    archiveWitness(
      f.config.directory,
      scope.slice(9),
      JSON.parse(raw) as Parameters<typeof archiveWitness>[2],
    ),
  ).rejects.toMatchObject({ code: 'EEXIST' });
  expect(await readFile(file, 'utf8')).toBe(raw);
  await writeFile(file, '{}');
  expect((await f.inspect()).status).toBe('unavailable');
});

it('catches a late write through an external hardlink and keeps host holds unresolved', async () => {
  const f = await fixture();
  const other = join(f.base, 'other');
  await link(join(f.copy, 'tool'), other);
  expect((await f.inspect()).externalLinkBytes).toBeGreaterThan(0);
  const result = await inspectRecovery(
    f.config,
    f.root,
    f.workspace,
    f.copy,
    f.signal,
    async () => {
      await chmod(other, 0o644);
      await writeFile(other, 'changed');
      await chmod(other, 0o444);
    },
  );
  expect(result).toMatchObject({ status: 'unavailable', protected: true, reclaimableBytes: null });
});
it('does not trust a receipt when the server evidence directory is inaccessible', async () => {
  const f = await fixture();
  expect(await inspectRecovery(undefined, f.root, f.workspace, f.copy, f.signal)).toMatchObject({
    status: 'unavailable',
    reason: 'proof-config-missing',
    next: 'configure-proof',
  });
  const alias = join(f.base, 'alias');
  await symlink(f.config.directory, alias);
  expect(
    await inspectRecovery({ ...f.config, directory: alias }, f.root, f.workspace, f.copy, f.signal),
  ).toMatchObject({ status: 'unavailable', reason: 'path-mismatch', protected: true });
  await rename(f.config.directory, join(f.base, 'moved'));
  expect(
    await inspectRecovery({ ...f.config, directory: alias }, f.root, f.workspace, f.copy, f.signal),
  ).toMatchObject({ reason: 'path-mismatch', next: 'validate-path' });
  expect(await f.inspect()).toMatchObject({ reason: 'archive-missing' });
});

// A full fingerprint of every retained copy on every pass starved the sweep.
it('assesses a retained copy at most once a day unless it was interrupted', async () => {
  const f = await fixture();
  const report: { recoveryAssessment?: RecoveryResults } = {};
  const inspect = recoveryInspector(f.config, f.root, f.workspace, f.signal, report);
  await inspect(f.copy);
  const first = report.recoveryAssessment!.rows[0]!;
  await inspect(f.copy);
  expect(report.recoveryAssessment!.rows[0]).toBe(first);
  first.observedAt = new Date(Date.now() - 25 * 60 * 60_000).toISOString();
  await inspect(f.copy);
  expect(report.recoveryAssessment!.rows[0]).not.toBe(first);
});

it('separates receipt failures from server and path failures without leaking content', async () => {
  const f = await fixture();
  const file = join(f.copy, receipt);
  await rm(file);
  expect(await f.inspect()).toMatchObject({
    reason: 'receipt-missing',
    next: 'obtain-receipt',
    protected: true,
  });
  for (const body of [
    '{private',
    'x'.repeat(4097),
    JSON.stringify({ identity, generation: 'bad' }),
  ]) {
    await writeFile(file, body);
    const row = await f.inspect();
    expect(row).toMatchObject({ reason: 'receipt-invalid', next: 'obtain-receipt' });
    expect(JSON.stringify(row)).not.toContain('private');
  }
  await rm(file);
  await symlink(join(f.shared, receipt), file);
  expect(await f.inspect()).toMatchObject({ reason: 'path-mismatch', next: 'validate-path' });
  expect(await inspectRecovery(f.config, f.root, f.root, f.copy, f.signal)).toMatchObject({
    reason: 'path-mismatch',
  });
});

it('reports denied access without returning the underlying exception', async () => {
  const f = await fixture();
  vi.mocked(open).mockRejectedValueOnce(Object.assign(new Error(f.copy), { code: 'EACCES' }));
  const row = await f.inspect();
  expect(row).toMatchObject({ reason: 'permission-denied', next: 'check-permissions' });
  expect(JSON.stringify(row)).not.toContain(f.copy);
});

it('counts internal names once and external links separately without following symlinks', async () => {
  const f = await fixture();
  await rm(join(f.copy, receipt));
  const file = join(f.copy, 'tool');
  await link(file, join(f.copy, 'second'));
  await symlink(f.base, join(f.copy, 'outside'));
  const report: { recoveryAssessment?: RecoveryResults } = {};
  const inspect = recoveryInspector(f.config, f.root, f.workspace, f.signal, report);
  await inspect(f.copy);
  const first = report.recoveryAssessment!.rows[0]!;
  expect(first).toMatchObject({
    reason: 'receipt-missing',
    externalLinkBytes: 0,
    internalBytes: first.allocatedBytes,
    reclaimableBytes: null,
  });
  await link(file, join(f.base, 'external'));
  first.observedAt = new Date(0).toISOString();
  await inspect(f.copy);
  const bytes = (await lstat(file)).blocks * 512;
  expect(bytes).toBeGreaterThan(0);
  expect(report.recoveryAssessment!.rows[0]).toMatchObject({
    allocatedBytes: first.allocatedBytes,
    externalLinkBytes: bytes,
    internalBytes: first.allocatedBytes! - bytes,
  });
});

it('keeps first sightings across interrupted sweeps and refreshes cached holds independently', async () => {
  const f = await fixture();
  await rm(dirname(f.shared), { recursive: true });
  const second = f.copy.slice(0, -1) + '2';
  await cp(f.copy, second, { recursive: true, verbatimSymlinks: true });
  const logs = join(f.base, 'logs');
  const now = Date.now();
  const report: { recoveryAssessment?: RecoveryResults } = {};
  const inspect = recoveryInspector(f.config, f.root, f.workspace, f.signal, report);
  const pass = (
    at: number,
    signal: AbortSignal,
    observer?: Parameters<typeof reclaimPreservedDependencies>[6],
  ) =>
    reclaimPreservedDependencies(
      f.root,
      f.git,
      { blockers: [], dependenciesRemoved: [], comparedDependencyBytes: 0 },
      signal,
      at,
      at >= now + UNPROVEN_RETENTION_MS,
      observer,
      logs,
    );
  await pass(now, f.signal);
  const stop = new AbortController();
  await expect(
    pass(now + 1000, stop.signal, async () => {
      stop.abort();
    }),
  ).rejects.toThrow();
  await pass(now + 2000, f.signal, inspect);
  const rows = report.recoveryAssessment!.rows;
  expect(rows).toHaveLength(2);
  for (const row of rows)
    expect(row.hold).toEqual({
      reference: 'central-missing',
      blocker: 'first-seen',
      recheckAt: new Date(now + UNPROVEN_RETENTION_MS).toISOString(),
    });
  await writeFile(join(f.copy, 'change'), 'changed');
  await pass(now + UNPROVEN_RETENTION_MS, f.signal, inspect);
  const row = rows.find((x) => f.copy.endsWith(x.copy))!;
  expect(row.hold?.blocker).toBe('last-change');
  expect(Date.parse(row.hold!.recheckAt!)).toBeGreaterThan(now + UNPROVEN_RETENTION_MS);
});

it('keeps the same live decision with absent, successful and failing inspectors', async () => {
  const f = await fixture();
  const run = async (inspect?: Parameters<typeof reclaimPreservedDependencies>[6]) => {
    const report = { blockers: [], dependenciesRemoved: [], comparedDependencyBytes: 0 };
    await reclaimPreservedDependencies(f.root, f.git, report, f.signal, Date.now(), true, inspect);
    return report;
  };
  const expected = await run();
  const report: { recoveryAssessment?: RecoveryResults } = {};
  expect(await run(recoveryInspector(f.config, f.root, f.workspace, f.signal, report))).toEqual(
    expected,
  );
  expect(report.recoveryAssessment!.rows[0]).toMatchObject({
    status: 'verified',
    hold: { blocker: 'entries-differ', recheckAt: null },
  });
  expect(
    await run(async () => {
      throw new Error('diagnostic failure');
    }),
  ).toEqual(expected);
  const results = report.recoveryAssessment!;
  for (let i = 0; i < 101; i++)
    recordAssessment(results, { ...results.rows[0]!, copy: String(i).padStart(36, '0') });
  expect(results.rows).toHaveLength(100);
  expect(results.truncated).toBe(true);
});

it('withholds fallback sizes when an external hardlink appears after measurement', async () => {
  const f = await fixture();
  await rm(join(f.copy, receipt));
  const report: { recoveryAssessment?: RecoveryResults } = {};
  afterStat.mockImplementation(async (path) => {
    if (String(path).endsWith('/tool')) {
      afterStat.mockReset();
      await link(join(f.copy, 'tool'), join(f.base, 'new-link'));
    }
  });
  await recoveryInspector(f.config, f.root, f.workspace, f.signal, report)(f.copy);
  expect((await lstat(join(f.copy, 'tool'))).nlink).toBe(2);
  expect(report.recoveryAssessment!.rows[0]).toMatchObject({
    reason: 'receipt-missing',
    allocatedBytes: null,
    externalLinkBytes: null,
    internalBytes: null,
  });
});

it('retries a cancelled metadata scan hourly even when receipt inspection settled', async () => {
  const f = await fixture();
  await rm(join(f.copy, receipt));
  const report: { recoveryAssessment?: RecoveryResults } = {};
  const stop = new AbortController();
  afterStat.mockImplementation(async (path) => {
    if (String(path).endsWith('/tool')) stop.abort();
  });
  await recoveryInspector(f.config, f.root, f.workspace, stop.signal, report)(f.copy);
  const row = report.recoveryAssessment!.rows[0]!;
  expect(row).toMatchObject({
    status: 'interrupted',
    next: 'retry',
    reason: 'receipt-missing',
    allocatedBytes: null,
  });
  row.observedAt = new Date(Date.now() - 61 * 60_000).toISOString();
  await recoveryInspector(f.config, f.root, f.workspace, f.signal, report)(f.copy);
  expect(report.recoveryAssessment!.rows[0]).toMatchObject({
    status: 'legacy',
    allocatedBytes: expect.any(Number),
  });
});

it('reuses settled observations across cycles only for copies reached again', async () => {
  const f = await fixture();
  const previous: RecoveryResults = { rows: [], truncated: false };
  await recoveryInspector(f.config, f.root, f.workspace, f.signal, {
    recoveryAssessment: previous,
  })(f.copy);
  const first = previous.rows[0]!;
  recordAssessment(previous, { ...first, copy: '0'.repeat(36) });
  const report: { recoveryAssessment?: RecoveryResults } = {};
  const hold = { blocker: 'entries-differ' as const, reference: null, recheckAt: null };
  await recoveryInspector(f.config, f.root, f.workspace, f.signal, report, previous)(f.copy, hold);
  expect(report.recoveryAssessment?.rows).toEqual([{ ...first, hold }]);
  expect(first.hold).toBeNull();
});

it('does not date a first sighting that a dry run cannot persist', async () => {
  const f = await fixture();
  await rm(dirname(f.shared), { recursive: true });
  const report: { recoveryAssessment?: RecoveryResults } = {};
  await reclaimPreservedDependencies(
    f.root,
    f.git,
    { blockers: [], dependenciesRemoved: [], comparedDependencyBytes: 0 },
    f.signal,
    Date.now(),
    true,
    recoveryInspector(f.config, f.root, f.workspace, f.signal, report),
    join(f.base, 'logs'),
  );
  expect(report.recoveryAssessment!.rows[0]?.hold).toMatchObject({
    blocker: 'first-seen',
    recheckAt: null,
  });
});

it('withholds uncommitted dates and clears old holds after simulated removal', async () => {
  const f = await fixture();
  await rm(dirname(f.shared), { recursive: true });
  const report = {
    blockers: [],
    dependenciesRemoved: [],
    comparedDependencyBytes: 0,
    recoveryAssessment: { rows: [], truncated: false } as RecoveryResults,
  };
  const inspect = recoveryInspector(f.config, f.root, f.workspace, f.signal, report);
  const now = Date.now();
  const pass = (dry: boolean, at: number) =>
    reclaimPreservedDependencies(
      f.root,
      f.git,
      report,
      f.signal,
      at,
      dry,
      inspect,
      join(f.base, 'logs'),
    );
  const journal = join(f.git, 'verity-dependencies-preserved.observed.json');
  await mkdir(journal);
  await expect(pass(false, now)).rejects.toThrow();
  expect.soft(report.recoveryAssessment.rows[0]?.hold?.recheckAt).toBeNull();
  await rm(journal, { recursive: true });
  await pass(false, now);
  await pass(true, now + 2 * UNPROVEN_RETENTION_MS);
  expect(report.dependenciesRemoved).toContain(f.copy);
  expect(report.recoveryAssessment.rows).toHaveLength(0);
  expect((await lstat(f.copy)).isDirectory()).toBe(true);
});

it('does not reuse a verified assessment for a replacement with the same copy ID', async () => {
  const f = await fixture();
  const report: { recoveryAssessment?: RecoveryResults } = {};
  const inspect = recoveryInspector(f.config, f.root, f.workspace, f.signal, report);
  await inspect(f.copy);
  expect(report.recoveryAssessment!.rows[0]?.status).toBe('verified');
  await rename(f.copy, join(f.base, 'old'));
  await mkdir(f.copy);
  await inspect(f.copy);
  expect(report.recoveryAssessment!.rows[0]?.reason).toBe('receipt-missing');
});

it('separates duplicate IDs in different worktrees', async () => {
  const f = await fixture();
  const other = join(
    f.root,
    '.git',
    'worktrees',
    'other',
    'verity-dependencies-preserved',
    basename(f.copy),
  );
  await mkdir(other, { recursive: true });
  const report: { recoveryAssessment?: RecoveryResults } = {};
  await recoveryInspector(f.config, f.root, f.workspace, f.signal, report)(f.copy);
  await recoveryInspector(
    f.config,
    f.root,
    join(dirname(f.workspace), 'other'),
    f.signal,
    report,
  )(other);
  expect(report.recoveryAssessment!.rows.map((x) => x.status)).toEqual(['verified', 'legacy']);
});

it('throttles metadata scans on filesystems without a birth time', async () => {
  const f = await fixture();
  await rm(join(f.copy, receipt));
  withoutBirth.path = f.copy;
  const report: { recoveryAssessment?: RecoveryResults } = {};
  const inspect = recoveryInspector(f.config, f.root, f.workspace, f.signal, report);
  await inspect(f.copy);
  const first = report.recoveryAssessment!.rows[0]!;
  await inspect(f.copy);
  expect(report.recoveryAssessment!.rows[0]).toBe(first);
});
