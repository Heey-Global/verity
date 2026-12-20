import {
  chmod,
  cp,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, expect, it } from 'vitest';
import { inspectRecovery, witness, readProof } from './dependency-proof.js';
import { archiveWitness, recordAssessment, type RecoveryResults } from './recovery-witness.js';
import { saveSweep, restoreSweep } from './session-storage-checkpoint.js';
import { reclaimPreservedDependencies } from './preserved-dependencies.js';
const bases: string[] = [];
afterEach(async () => {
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
  expect((await f.inspect()).status).not.toBe('verified');
  await chmod(join(f.copy, receipt), 0o644);
  await writeFile(join(f.copy, receipt), JSON.stringify({ identity, generation: 'c'.repeat(36) }));
  expect((await f.inspect()).status).toBe('missing');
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
  expect(resumed.rows[0]?.status).toBe('interrupted');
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
    next: 'check-server-access',
  });
  const alias = join(f.base, 'alias');
  await symlink(f.config.directory, alias);
  expect(
    await inspectRecovery({ ...f.config, directory: alias }, f.root, f.workspace, f.copy, f.signal),
  ).toMatchObject({ status: 'unavailable', protected: true });
});

// A full fingerprint of every retained copy on every pass starved the sweep.
it('assesses a retained copy at most once a day unless it was interrupted', async () => {
  const { recoveryInspector } = await import('./dependency-proof.js');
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
