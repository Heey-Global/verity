import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { backupLifecycle } from './backup/lifecycle.js';
import { PURGE_LIST, purgeRetired } from './checkout-purge.js';
import { inspectCandidate } from './checkout-review.js';
import { REGENERABLE_DIRECTORIES } from './session-storage-usage.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const clones = mkdtempSync(join(tmpdir(), 'purge-'));
  dirs.push(clones);
  const root = join(clones, 'project');
  mkdirSync(join(root, 'dist'), { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  writeFileSync(join(root, '.gitignore'), 'node_modules/\ndist/*\n!dist/kept\n.env\n');
  writeFileSync(join(root, 'dist', 'kept'), 'tracked');
  git('add', '.');
  git(
    '-c',
    'user.name=T',
    '-c',
    'user.email=test@example.com',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'initial',
  );
  const sha = git('rev-parse', 'HEAD');
  const sessions = join(root, '.verity-sessions');
  const path = join(sessions, 'agent-12345678');
  git('worktree', 'add', '-q', '-b', 'test', path);
  const dependency = join(path, 'app', 'node_modules', 'dep');
  mkdirSync(dependency, { recursive: true });
  writeFileSync(join(dependency, 'index.js'), 'installed');
  writeFileSync(join(path, 'dist', 'output.js'), 'built');
  const inspect = () =>
    inspectCandidate(
      { root, path, id: 'item', project: 'p' },
      () => Promise.resolve(sha),
      AbortSignal.timeout(30_000),
    );
  const recovery = () =>
    join(
      sessions,
      readdirSync(sessions).find((name) => name.startsWith('.retired-'))!,
    );
  const purge = () => purgeRetired(clones, new Map([['project', ['p']]]));
  return { purge, clones, root, path, dependency, inspect, recovery };
}

it('deletes exactly the ignored regenerable files and keeps everything tracked', async () => {
  const f = fixture();
  const outside = join(f.clones, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'file'), 'not ours');
  symlinkSync(outside, join(f.dependency, 'link'));
  chmodSync(f.dependency, 0o555);
  const inspected = await f.inspect();
  expect(inspected).toMatchObject({ group: 'pushed', regenerable: 2 });
  await inspected.retire();
  expect(await f.purge()).toBe(0);
  const copy = join(f.recovery(), 'checkout');
  expect(readdirSync(join(copy, 'app'))).toEqual([]);
  expect(readdirSync(join(copy, 'dist'))).toEqual(['kept']);
  expect(readFileSync(join(outside, 'file'), 'utf8')).toBe('not ours');
  expect(existsSync(join(f.recovery(), PURGE_LIST))).toBe(false);
});

it('still refuses any other ignored file', async () => {
  const f = fixture();
  writeFileSync(join(f.path, '.env'), 'secret');
  expect((await f.inspect()).group).toBe('local');
});

it('invalidates a review when new regenerable folders appear', async () => {
  const f = fixture();
  const before = (await f.inspect()).fingerprint;
  mkdirSync(join(f.path, 'node_modules'));
  writeFileSync(join(f.path, 'node_modules', 'file'), 'new');
  expect((await f.inspect()).fingerprint).not.toBe(before);
});

it('never deletes from a copy whose retirement did not finish', async () => {
  const f = fixture();
  await (await f.inspect()).retire();
  // Startup may still put this checkout back into service.
  renameSync(join(f.recovery(), 'admin'), join(f.clones, 'admin'));
  await f.purge();
  expect(existsSync(join(f.recovery(), 'checkout', 'dist', 'output.js'))).toBe(true);
});

it.each([
  ['node_modules/..', 'the checkout itself'],
  ['node_modules/../dist/kept', 'a tracked file by detour'],
  ['../../victim/node_modules/', 'another checkout'],
  ['link/node_modules/', 'a folder behind a link'],
  ['.gitignore', 'a file that cannot be regenerated'],
])('refuses a tampered list entry %s, which names %s', async (entry) => {
  const f = fixture();
  await (await f.inspect()).retire();
  const copy = join(f.recovery(), 'checkout');
  const victim = join(f.root, '.verity-sessions', 'victim');
  mkdirSync(join(victim, 'node_modules'), { recursive: true });
  mkdirSync(join(copy, 'node_modules'));
  symlinkSync(victim, join(copy, 'link'));
  writeFileSync(join(f.recovery(), PURGE_LIST), JSON.stringify([entry, 'dist/late.js']));
  writeFileSync(join(copy, 'dist', 'late.js'), 'built');
  // An entry that cannot be handled neither hides nor blocks the others.
  expect(await f.purge()).toBe(1);
  expect(existsSync(join(copy, 'dist', 'late.js'))).toBe(false);
  expect(existsSync(join(f.recovery(), PURGE_LIST))).toBe(true);
  expect(existsSync(join(victim, 'node_modules'))).toBe(true);
  expect(readFileSync(join(copy, 'dist', 'kept'), 'utf8')).toBe('tracked');
  expect(existsSync(join(copy, '.gitignore'))).toBe(true);
});

it('names every deleted folder on the approval card', () => {
  // The card is the only place a person learns what is lost for good.
  const card = readFileSync(
    new URL('../../mobile/src/ui/permissionSummary.ts', import.meta.url),
    'utf8',
  );
  const sentence = /Permanently deletes [^']+/.exec(card)?.[0] ?? '';
  expect(sentence.split(/[ ,]+/)).toEqual(
    expect.arrayContaining([...REGENERABLE_DIRECTORIES, '*.tsbuildinfo']),
  );
});

it('does not follow a session folder that was replaced by a link', async () => {
  const f = fixture();
  await (await f.inspect()).retire();
  const moved = join(f.clones, 'moved');
  renameSync(join(f.root, '.verity-sessions'), moved);
  symlinkSync(moved, join(f.root, '.verity-sessions'));
  expect(await f.purge()).toBe(1);
  const [name] = readdirSync(moved);
  expect(existsSync(join(moved, name!, 'checkout', 'dist', 'output.js'))).toBe(true);
});

it('waits for a running backup of the project before deleting', async () => {
  const f = fixture();
  await (await f.inspect()).retire();
  const output = join(f.recovery(), 'checkout', 'dist', 'output.js');
  const capture = await backupLifecycle.beginCapture(() =>
    Promise.resolve({ projectIds: ['p'], value: undefined }),
  );
  const purging = f.purge();
  try {
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(existsSync(output)).toBe(true);
  } finally {
    capture.release();
  }
  expect(await purging).toBe(0);
  expect(existsSync(output)).toBe(false);
});

it('gives up on a folder chain that would exhaust file descriptors', async () => {
  const f = fixture();
  await (await f.inspect()).retire();
  const deep = join(f.recovery(), 'checkout', 'dist', ...Array<string>(300).fill('d'));
  mkdirSync(deep, { recursive: true });
  writeFileSync(join(f.recovery(), PURGE_LIST), JSON.stringify(['dist/d/']));
  expect(await f.purge()).toBe(1);
  expect(existsSync(deep)).toBe(true);
});

it('lets a backup start in the middle of a large folder', async () => {
  const f = fixture();
  await (await f.inspect()).retire();
  const folder = join(f.recovery(), 'checkout', 'dist', 'large');
  mkdirSync(folder);
  for (let i = 0; i < 20; i++) writeFileSync(join(folder, String(i)), 'built');
  writeFileSync(join(f.recovery(), PURGE_LIST), JSON.stringify(['dist/large/']));
  // Every look at the clock costs a second, so each slice ends after one file.
  let now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => (now += 1000));
  try {
    const purging = f.purge();
    const capture = await backupLifecycle.beginCapture(() =>
      Promise.resolve({ projectIds: ['p'], value: undefined }),
    );
    expect(readdirSync(folder).length).toBeGreaterThan(0);
    capture.release();
    expect(await purging).toBe(0);
    expect(existsSync(folder)).toBe(false);
  } finally {
    clock.mockRestore();
  }
});

it('refuses a review whose files no retirement could list', async () => {
  const f = fixture();
  for (let i = 0; i < 5000; i++) writeFileSync(join(f.path, 'dist', String(i)), '');
  await expect(f.inspect()).rejects.toThrow('too_big');
  writeFileSync(join(f.path, 'notes'), 'local work');
  expect(await f.inspect()).toMatchObject({ group: 'local', status: { untracked: 1 } });
});

it('counts a clone it cannot read as unfinished', async () => {
  const f = fixture();
  const sessions = join(f.root, '.verity-sessions');
  renameSync(sessions, join(f.clones, 'moved'));
  expect(await f.purge()).toBe(0);
  writeFileSync(sessions, 'not a folder');
  expect(await f.purge()).toBe(1);
});
