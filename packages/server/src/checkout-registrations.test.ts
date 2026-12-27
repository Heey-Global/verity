import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { inspectClone } from './checkout-inventory.js';
import { inspectCandidate } from './checkout-review.js';
import { restoreInterruptedRetirements } from './checkout-retirement-recovery.js';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function temporary() {
  const dir = mkdtempSync(join(tmpdir(), 'registrations-'));
  made.push(dir);
  return dir;
}

function inventory() {
  const root = join(temporary(), 'clone');
  const sessions = join(root, '.verity-sessions');
  const registrations = join(root, '.git', 'worktrees');
  mkdirSync(sessions, { recursive: true });
  mkdirSync(registrations, { recursive: true });
  const checkout = (name: string) => mkdirSync(join(sessions, name), { recursive: true });
  const register = (name: string, gitdir: string) => {
    mkdirSync(join(registrations, name));
    writeFileSync(join(registrations, name, 'gitdir'), gitdir + '\n');
  };
  const scan = async () => {
    const result = await inspectClone(root, {
      remaining: 1000,
      deadline: Date.now() + 10_000,
      incomplete: false,
    });
    return { ...result, ambiguous: [...result.ambiguous].map((path) => basename(path)).sort() };
  };
  return { root, sessions, registrations, checkout, register, scan };
}

it('matches registrations written in a sandbox and ignores stray files', async () => {
  const c = inventory();
  c.checkout('agent-a');
  c.register('agent-a', '/work/.verity-sessions/agent-a/.git');
  writeFileSync(join(c.sessions, 'agent-a-verify.patch'), '');
  writeFileSync(join(c.registrations, 'note.txt'), '');
  const result = await c.scan();
  expect(result).toMatchObject({ incomplete: false, ambiguous: [], unmatched: [] });
  expect(result.registrations.get(join(c.sessions, 'agent-a'))).toBe(false);
});

// One such entry used to hide the state of every checkout in the clone, so a
// review never got past "ownership incomplete".
it('limits doubt to the checkouts a registration may refer to', async () => {
  const c = inventory();
  for (const name of ['clean', 'foreign', 'nested', 'stale', 'twice']) c.checkout(name);
  c.register('clean', join(c.sessions, 'clean', '.git'));
  c.register('elsewhere', '/srv/other/workspaces/clone/.verity-sessions/foreign/.git');
  mkdirSync(join(c.sessions, 'nested', '.cache', 'probe'), { recursive: true });
  c.register('probe', '/work/.verity-sessions/nested/.cache/probe/.git');
  c.register('gone', '/work/.verity-sessions/stale/.cache/gone/.git');
  c.register('main-copy', '/work/other/.git');
  c.register('twice', '/work/.verity-sessions/twice/.git');
  c.register('twice1', join(c.sessions, 'twice', '.git'));
  const result = await c.scan();
  expect(result.incomplete).toBe(false);
  expect(result.ambiguous).toEqual(['foreign', 'nested', 'twice']);
});

// Its worktree may be nested in a checkout with any name, and retiring that
// checkout deletes the folder around it.
it('protects every checkout while a registration cannot be read', async () => {
  const c = inventory();
  c.checkout('agent-a');
  c.checkout('agent-b');
  mkdirSync(join(c.registrations, 'probe'));
  expect((await c.scan()).ambiguous).toEqual(['agent-a', 'agent-b']);
});

it('still distrusts the whole clone when a link may hide a checkout', async () => {
  const c = inventory();
  c.checkout('agent-a');
  symlinkSync('agent-a', join(c.sessions, 'alias'));
  expect((await c.scan()).incomplete).toBe(true);
});

function sandboxCheckout() {
  const dir = temporary();
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      'git',
      ['-C', cwd, '-c', 'user.name=T', '-c', 'user.email=test@example.com', ...args],
      { encoding: 'utf8' },
    ).trim();
  const origin = join(dir, 'origin');
  execFileSync('git', ['init', '-q', '-b', 'main', origin]);
  for (const content of ['one', 'two', 'three']) {
    writeFileSync(join(origin, 'file'), content);
    git(origin, 'add', 'file');
    git(origin, '-c', 'commit.gpgsign=false', 'commit', '-qm', content);
  }
  const root = join(dir, 'clone');
  execFileSync('git', ['clone', '-q', '--depth=1', 'file://' + origin, root]);
  const path = join(root, '.verity-sessions', 'agent-a');
  const admin = join(root, '.git', 'worktrees', 'agent-a');
  git(root, 'worktree', 'add', '-q', '-b', 'topic', path);
  // As Git records both sides when it runs inside the sandbox.
  writeFileSync(join(admin, 'gitdir'), '/work/.verity-sessions/agent-a/.git\n');
  writeFileSync(join(path, '.git'), 'gitdir: /work/.git/worktrees/agent-a\n');
  const sha = git(root, 'rev-parse', 'topic');
  const inspect = () =>
    inspectCandidate(
      { root, path, id: 'item', project: 'project' },
      () => Promise.resolve(sha),
      AbortSignal.timeout(30_000),
    );
  return { root, path, admin, inspect };
}

it('inspects and retires a sandbox checkout of a shallow clone', async () => {
  const c = sandboxCheckout();
  expect(existsSync(join(c.root, '.git', 'shallow'))).toBe(true);
  const result = await c.inspect();
  expect(result).toMatchObject({ group: 'pushed', outside: 0 });
  await result.retire();
  expect(existsSync(c.path)).toBe(false);
  expect(existsSync(c.admin)).toBe(false);
});

it('rejects a sandbox registration that names another checkout', async () => {
  const c = sandboxCheckout();
  writeFileSync(join(c.admin, 'gitdir'), '/work/.verity-sessions/agent-b/.git\n');
  await expect(c.inspect()).rejects.toThrow('Registration mismatch');
});

it('puts an interrupted retirement of a sandbox checkout back', () => {
  const c = sandboxCheckout();
  const recovery = join(c.root, '.verity-sessions', '.retired-abc123');
  mkdirSync(recovery);
  renameSync(c.path, join(recovery, 'checkout'));
  restoreInterruptedRetirements(c.root);
  expect(readFileSync(join(c.path, 'file'), 'utf8')).toBe('three');
  expect(readdirSync(join(c.root, '.verity-sessions'))).toEqual(['agent-a']);
});
