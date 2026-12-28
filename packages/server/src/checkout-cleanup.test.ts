import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIsolatedTestDb } from '@verity/store/testing';
import Fastify from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { backupLifecycle } from './backup/lifecycle.js';
import {
  COPY_MS,
  UNCHANGED_MS,
  cleanupPass,
  deleteDueCopies,
  installCheckoutCleanup,
  judge,
  readCheckoutCleanup,
} from './checkout-cleanup.js';
import type { RemoteHead } from './checkout-review.js';

// Status change times cannot be set back, so the clock moves instead. The margin
// keeps what a test creates out of the window whatever a loaded machine takes.
const LATER = UNCHANGED_MS + 60 * 60_000;
let ctx: Awaited<ReturnType<typeof createIsolatedTestDb>>;
let dir: string;
let root: string;
let sha: string;
let offset = 0;
const realNow = Date.now.bind(Date);
const live = new AbortController().signal;
const host = (published = true): RemoteHead =>
  Object.assign(() => Promise.reject(new Error('branch: not found')), {
    published: vi.fn(() => Promise.resolve(published)),
  });

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    'git',
    [
      ...['-C', cwd, '-c', 'user.name=T', '-c', 'user.email=test@example.com'],
      ...['-c', 'commit.gpgsign=false', ...args],
    ],
    { encoding: 'utf8' },
  ).trim();
function checkout(name: string, from = root) {
  const path = join(from, '.verity-sessions', name);
  git(from, 'worktree', 'add', '-q', '-b', name, path);
  return path;
}
function clone(name: string) {
  const path = join(dir, name);
  execFileSync('git', ['init', '-q', '-b', 'main', path]);
  writeFileSync(join(path, '.gitignore'), 'node_modules\ndist/\n.cache/\n.env\n');
  writeFileSync(join(path, 'file'), 'content');
  git(path, 'add', '.');
  git(path, 'commit', '-qm', 'initial');
  return path;
}
const project = (id: string, repo: string) =>
  ctx.store.upsertProject({ id, owner: 'local', repo, containerName: repo, state: 'active' });
const mode = (value: 'off' | 'report' | 'remove') =>
  ctx.db
    .insertInto('checkout_cleanup')
    .values({ id: 'global', mode: value, report: null })
    .onConflict((c) => c.column('id').doUpdateSet({ mode: value }))
    .execute();
const pass = (remote = host()) => cleanupPass(ctx.db, dir, remote, live);
const copies = () =>
  readdirSync(join(root, '.verity-sessions')).filter((name) => name.startsWith('.retired-'));
const keptReasons = async () =>
  Object.fromEntries((await readCheckoutCleanup(ctx.db)).kept.map((k) => [k.reason, k.count]));

beforeAll(async () => {
  ctx = await createIsolatedTestDb();
}, 60_000);
afterAll(() => ctx.close());
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cleanup-'));
  root = clone('local-review');
  sha = git(root, 'rev-parse', 'HEAD');
  await project('p', 'review');
  offset = LATER;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const table of ['checkout_cleanup', 'checkout_copies', 'checkout_reservations'] as const)
    await ctx.db.deleteFrom(table).execute();
  rmSync(dir, { recursive: true, force: true });
});

it('only reports until removal is switched on', async () => {
  const path = checkout('agent-a');
  expect(await pass()).toEqual({ removed: 0, deleted: 0 });
  expect(existsSync(path)).toBe(true);
  const report = await readCheckoutCleanup(ctx.db);
  expect(report).toMatchObject({
    mode: 'report',
    complete: true,
    eligible: { count: 1 },
    kept: [],
  });
  expect(JSON.stringify(report)).not.toContain('agent-a');
  await mode('off');
  expect(await pass()).toBeUndefined();
  expect(copies()).toEqual([]);
});

it('removes a squash-merged checkout and deletes its copy after the retention', async () => {
  const path = checkout('agent-a');
  mkdirSync(join(path, 'node_modules', 'dep'), { recursive: true });
  await mode('remove');
  // The branch is gone from the host; only the merged pull request has the commit.
  const remote = host();
  expect(await pass(remote)).toEqual({ removed: 1, deleted: 0 });
  expect(remote.published).toHaveBeenCalledWith('p', sha);
  expect(existsSync(path)).toBe(false);
  expect(git(root, 'rev-parse', 'agent-a')).toBe(sha);
  const [copy] = copies();
  expect(readdirSync(join(root, '.verity-sessions', copy!, 'checkout')).sort()).toEqual([
    '.gitignore',
    'file',
  ]);
  expect(await readCheckoutCleanup(ctx.db)).toMatchObject({
    removed: { count: 1 },
    copies: { count: 1 },
    eligible: { count: 0 },
  });
  expect(await pass()).toEqual({ removed: 0, deleted: 0 });
  offset += COPY_MS;
  // The row was stamped by the database clock, which does not move with the test.
  await ctx.db
    .updateTable('checkout_copies')
    .set({ delete_after: new Date(0) })
    .execute();
  expect(await pass()).toEqual({ removed: 0, deleted: 1 });
  expect(copies()).toEqual([]);
});

const blockers: [string, string, (path: string) => void][] = [
  ['a modified file', 'changes', (p) => writeFileSync(join(p, 'file'), 'edited')],
  ['an untracked file', 'changes', (p) => writeFileSync(join(p, 'notes'), 'x')],
  [
    'a staged file',
    'changes',
    (p) => {
      writeFileSync(join(p, 'file'), 'staged');
      git(p, 'add', 'file');
    },
  ],
  [
    'more than push markers in .agents',
    'changes',
    (p) => {
      mkdirSync(join(p, '.agents'));
      writeFileSync(join(p, '.agents', '.last-code-review-sha'), sha);
      writeFileSync(join(p, '.agents', 'plan.md'), 'x');
    },
  ],
  ['an .env', 'ignored_files', (p) => writeFileSync(join(p, '.env'), 'x')],
  [
    'a stash of its branch',
    'stash',
    (p) => {
      writeFileSync(join(p, 'file'), 'later');
      git(p, 'stash', '-q');
    },
  ],
  [
    'a merge in progress',
    'git_operation',
    () => writeFileSync(join(root, '.git', 'worktrees', 'agent-a', 'MERGE_HEAD'), sha),
  ],
  [
    'a clone inside a cache folder',
    'nested_repository',
    (p) => {
      mkdirSync(join(p, '.cache', 'probe', '.git'), { recursive: true });
    },
  ],
  [
    'a cloned package',
    'nested_repository',
    (p) => {
      mkdirSync(join(p, 'node_modules', '@scope', 'pkg', '.git'), { recursive: true });
    },
  ],
  [
    'a foreign lock',
    'not_checkable',
    () => writeFileSync(join(root, '.git', 'worktrees', 'agent-a', 'locked'), 'manual'),
  ],
];
it.each(blockers)('keeps a checkout with %s', async (_name, reason, change) => {
  const path = checkout('agent-a');
  change(path);
  await mode('remove');
  expect(await pass()).toMatchObject({ removed: 0 });
  expect(await keptReasons()).toEqual({ [reason]: 1 });
  expect(existsSync(path)).toBe(true);
});

it('keeps commits that no branch or merged pull request has, and when the host is down', async () => {
  const path = checkout('agent-a');
  await mode('remove');
  expect(await pass(host(false))).toMatchObject({ removed: 0 });
  const down: RemoteHead = Object.assign(() => Promise.reject(new Error('down')), {
    published: () => Promise.reject(new Error('down')),
  });
  offset += 2 * 24 * 60 * 60_000;
  expect(await pass(down)).toMatchObject({ removed: 0 });
  expect(await keptReasons()).toEqual({ not_published: 1 });
  expect(existsSync(path)).toBe(true);
});

// Nearly every checkout an agent leaves behind looks like this. Counting any of
// it as work would keep them all, and the cleanup would look healthy doing it.
it('removes an agent worktree without a branch, with linked packages and push markers', async () => {
  const path = join(root, '.verity-sessions', 'probe');
  git(root, 'worktree', 'add', '-q', '--detach', path);
  const packages = join(dir, 'packages');
  mkdirSync(packages);
  writeFileSync(join(packages, 'shared'), 'keep');
  symlinkSync(packages, join(path, 'node_modules'));
  mkdirSync(join(path, '.agents'));
  writeFileSync(join(path, '.agents', '.last-code-review-sha'), sha);
  await mode('remove');
  expect(await pass()).toMatchObject({ removed: 1 });
  expect(existsSync(path)).toBe(false);
  offset += COPY_MS + 60_000;
  expect(await pass()).toMatchObject({ deleted: 1 });
  expect(existsSync(join(packages, 'shared'))).toBe(true);
});

it('keeps a worktree without a branch while only its reflog names a commit', async () => {
  const path = join(root, '.verity-sessions', 'probe');
  git(root, 'worktree', 'add', '-q', '--detach', path);
  git(path, 'commit', '-q', '--allow-empty', '-m', 'experiment');
  const experiment = git(path, 'rev-parse', 'HEAD');
  git(path, 'checkout', '-q', sha);
  await mode('remove');
  expect(await pass()).toMatchObject({ removed: 0 });
  expect(await keptReasons()).toEqual({ not_published: 1 });
  git(root, 'branch', 'kept', experiment);
  // The result of a rebase is named by a rebase entry alone.
  git(path, 'checkout', '-q', experiment);
  git(root, 'commit', '-q', '--allow-empty', '-m', 'main moved');
  git(path, 'rebase', '-q', '--empty=keep', '--keep-empty', 'main');
  const rebased = git(path, 'rev-parse', 'HEAD');
  expect(rebased).not.toBe(experiment);
  git(path, 'checkout', '-q', sha);
  offset += 2 * 24 * 60 * 60_000;
  expect(await pass()).toMatchObject({ removed: 0 });
  expect(await keptReasons()).toEqual({ not_published: 1 });
  git(root, 'branch', 'rebased', rebased);
  offset += 2 * 24 * 60 * 60_000;
  expect(await pass()).toMatchObject({ removed: 1 });
});

it('tells an abandoned commit from the steps of a rebase and earlier versions', async () => {
  const path = checkout('agent-a');
  writeFileSync(join(path, 'more'), 'a');
  git(path, 'add', '.');
  git(path, 'commit', '-qm', 'first');
  git(path, 'commit', '-q', '--amend', '-m', 'second');
  git(root, 'commit', '-q', '--allow-empty', '-m', 'main moved');
  git(path, 'rebase', '-q', 'main');
  const at = Date.now();
  const candidate = { root, path, project: 'p', id: 'a' };
  expect((await judge(candidate, host(), live, at)).reason).toBeNull();
  git(path, 'checkout', '-q', '--detach');
  git(path, 'commit', '-q', '--allow-empty', '-m', 'experiment');
  git(path, 'checkout', '-q', 'agent-a');
  expect((await judge(candidate, host(), live, at)).reason).toBe('not_published');
});

it('checks again as soon as the owner of a checkout is clear', async () => {
  const path = checkout('agent-a');
  await mode('remove');
  // A link could hide a checkout, so nothing in this clone counts as unowned.
  const link = join(root, '.verity-sessions', 'link');
  symlinkSync('elsewhere', link);
  expect(await pass()).toMatchObject({ removed: 0 });
  expect(await readCheckoutCleanup(ctx.db)).toMatchObject({
    complete: false,
    kept: [{ reason: 'ownership_incomplete', count: 1 }],
  });
  rmSync(link);
  expect(await pass()).toMatchObject({ removed: 1 });
  expect(existsSync(path)).toBe(false);
});

// Directory dates alone miss both: neither touches the checkout's own directory.
it('counts commits and edits deep inside as use', async () => {
  offset = 0;
  const path = checkout('agent-a');
  mkdirSync(join(path, 'deep'));
  writeFileSync(join(path, 'deep', 'file'), 'a');
  git(path, 'add', '.');
  git(path, 'commit', '-qm', 'deep');
  const candidate = { root, path, project: 'p', id: 'a' };
  const at = (now: number) => judge(candidate, host(), AbortSignal.timeout(30_000), now);
  const newest = statSync(join(root, '.git', 'worktrees', 'agent-a', 'index')).ctimeMs;
  expect((await at(newest + UNCHANGED_MS - 1000)).reason).toBe('recent');
  expect((await at(newest + LATER)).reason).toBeNull();
  await new Promise((resolve) => setTimeout(resolve, 50));
  // Same content, so Git sees no change; only the file's date tells.
  const directory = statSync(path).ctimeMs;
  writeFileSync(join(path, 'deep', 'file'), 'a');
  const edited = statSync(join(path, 'deep', 'file')).ctimeMs;
  expect(statSync(path).ctimeMs).toBe(directory);
  expect((await at(edited + UNCHANGED_MS - 1)).reason).toBe('recent');
});

it('keeps a checkout that changes or is claimed between check and removal', async () => {
  const path = checkout('agent-a');
  await mode('remove');
  let calls = 0;
  const changing: RemoteHead = Object.assign(() => Promise.reject(new Error('gone')), {
    published: () => {
      if (++calls === 2) writeFileSync(join(path, 'late'), 'work');
      return Promise.resolve(true);
    },
  });
  expect(await pass(changing)).toMatchObject({ removed: 0 });
  expect(calls).toBe(2);
  expect(existsSync(join(path, 'late'))).toBe(true);
  rmSync(join(path, 'late'));
  offset += LATER;
  const claiming: RemoteHead = Object.assign(() => Promise.reject(new Error('gone')), {
    published: async () => {
      await ctx.store.reserveCheckout(path, 'new-session', 'p');
      return true;
    },
  });
  expect(await pass(claiming)).toMatchObject({ removed: 0 });
  expect(await keptReasons()).toEqual({ ownership_incomplete: 1 });
  expect(existsSync(path)).toBe(true);
});

it('waits for a running backup and stops as soon as it is switched off', async () => {
  const path = checkout('agent-a');
  await mode('remove');
  const capture = await backupLifecycle.beginCapture(() =>
    Promise.resolve({ projectIds: ['p'], value: undefined }),
  );
  expect(await pass()).toMatchObject({ removed: 0 });
  expect(await keptReasons()).toEqual({ backup_running: 1 });
  capture.release();
  // Switched off after the verdict, so that only the last question can notice it.
  const switching = host();
  switching.published = vi.fn(async () => {
    if (vi.mocked(switching.published!).mock.calls.length === 1) await mode('off');
    return true;
  });
  expect(await pass(switching)).toMatchObject({ removed: 0 });
  expect(switching.published).toHaveBeenCalledTimes(2);
  expect(existsSync(path)).toBe(true);
  expect(copies()).toEqual([]);
  // The interruption is no verdict: switched on again, the next pass removes it.
  await mode('remove');
  expect(await pass()).toMatchObject({ removed: 1 });
});

it('leaves live sessions, their extra worktrees and other projects alone', async () => {
  const other = clone('local-other');
  await project('q', 'other');
  const session = checkout('agent-topic-12345678');
  const extra = checkout('agent-topic-12345678-ci-lock');
  await ctx.store.reserveCheckout(session, 's', 'p');
  // Moved and converted sessions carry their whole identifier.
  const moved = `move-${'ab'.repeat(32)}`;
  await ctx.store.reserveCheckout(join(root, '.verity-sessions', moved), 'm', 'p');
  const movedExtra = checkout(`${moved}-probe`);
  const foreign = checkout('agent-b', other);
  writeFileSync(join(foreign, 'file'), 'unsaved');
  await mode('remove');
  expect(await pass()).toMatchObject({ removed: 0 });
  for (const path of [session, extra, movedExtra, foreign]) expect(existsSync(path)).toBe(true);
  // Without its session the extra worktree follows the same rules as any other.
  await ctx.db.deleteFrom('checkout_reservations').execute();
  offset += 2 * 24 * 60 * 60_000;
  expect(await pass()).toMatchObject({ removed: 3 });
  expect(existsSync(extra)).toBe(false);
  expect(existsSync(foreign)).toBe(true);
});

it.each([
  ['a sandbox path', '/work/.verity-sessions/agent-a/node_modules'],
  ['a relative path', '../agent-a/node_modules'],
])('keeps the packages another checkout links to by %s', async (_name, target) => {
  const path = checkout('agent-a');
  mkdirSync(join(path, 'node_modules', 'dep'), { recursive: true });
  const session = checkout('agent-topic-12345678');
  await ctx.store.reserveCheckout(session, 's', 'p');
  symlinkSync(target, join(session, 'node_modules'));
  await mode('remove');
  expect(await pass()).toMatchObject({ removed: 0 });
  expect(await keptReasons()).toEqual({ in_use: 1 });
  expect(existsSync(join(path, 'node_modules', 'dep'))).toBe(true);
  rmSync(join(session, 'node_modules'));
  offset += 2 * 24 * 60 * 60_000;
  // Only a session keeps its claim for longer than a day.
  await ctx.db
    .updateTable('checkout_reservations')
    .set({ created_at: new Date(Date.now()) })
    .execute();
  expect(await pass()).toMatchObject({ removed: 1 });
  expect(existsSync(session)).toBe(true);
});

it.each([
  ['a workspace package', ['.verity-sessions', 'agent-topic-12345678', 'apps', 'mobile']],
  ['a temporary tree of a tool', ['.verity-sessions', 'agent-topic-12345678', '.cache', 'knip']],
  ['the clone itself', ['apps', 'mobile']],
])('keeps the packages that %s links to', async (_name, from) => {
  const path = checkout('agent-a');
  mkdirSync(join(path, 'apps', 'mobile', 'node_modules', 'dep'), { recursive: true });
  const session = checkout('agent-topic-12345678');
  await ctx.store.reserveCheckout(session, 's', 'p');
  const consumer = join(root, ...from);
  mkdirSync(consumer, { recursive: true });
  const link = join(consumer, 'node_modules');
  symlinkSync('/work/.verity-sessions/agent-a/apps/mobile/node_modules', link);
  await mode('remove');
  expect(await pass()).toMatchObject({ removed: 0 });
  expect(await keptReasons()).toEqual({ in_use: 1 });
  expect(existsSync(join(path, 'apps', 'mobile', 'node_modules', 'dep'))).toBe(true);
});

it('searches for nested links again before every removal', async () => {
  const paths = [checkout('agent-a'), checkout('agent-b')];
  const session = checkout('agent-topic-12345678');
  await ctx.store.reserveCheckout(session, 's', 'p');
  mkdirSync(join(session, 'apps', 'mobile'), { recursive: true });
  await mode('remove');
  // The second checkout is linked to only after the first one was searched for.
  let asked = 0;
  const remote = host();
  remote.published = () => {
    // Twice for the first: once before and once under the lock.
    if (++asked === 3) {
      const left = paths.filter((path) => existsSync(path));
      expect(left).toHaveLength(1);
      symlinkSync(join(left[0]!, 'node_modules'), join(session, 'apps/mobile/node_modules'));
    }
    return Promise.resolve(true);
  };
  expect(await pass(remote)).toMatchObject({ removed: 1 });
  expect(await keptReasons()).toEqual({ in_use: 1 });
});

it('removes a checkout whose own nested packages link to each other', async () => {
  const path = checkout('agent-a');
  mkdirSync(join(path, 'node_modules', 'dep'), { recursive: true });
  mkdirSync(join(path, '.cache', 'knip'), { recursive: true });
  symlinkSync('../../node_modules', join(path, '.cache', 'knip', 'node_modules'));
  await mode('remove');
  expect(await pass()).toMatchObject({ removed: 1 });
});

it('removes leftovers without Git only when a build recreates all of them', async () => {
  const sessions = join(root, '.verity-sessions');
  const make = (name: string, ...folders: string[]) => {
    for (const folder of ['', ...folders])
      mkdirSync(join(sessions, name, folder), { recursive: true });
    return join(sessions, name);
  };
  const gone = [make('caches', '.vite-temp', '.cache'), make('node_modules', '.vite')];
  const sidecar = make('agent-old');
  writeFileSync(
    join(sidecar, '.verity-worktree.json'),
    JSON.stringify({ adminName: 'agent-old', headRef: 'refs/heads/old' }) + '\n',
  );
  gone.push(sidecar);
  const logs = make('review-logs');
  writeFileSync(join(logs, 'run.log'), 'x');
  await mode('remove');
  expect(await pass()).toEqual({ removed: 3, deleted: 0 });
  for (const path of gone) expect(existsSync(path)).toBe(false);
  expect(existsSync(join(logs, 'run.log'))).toBe(true);
  expect(await keptReasons()).toEqual({ not_regenerable: 1 });
  expect(copies()).toHaveLength(3);
  offset += COPY_MS + 60_000;
  expect(await pass()).toEqual({ removed: 0, deleted: 3 });
  expect(copies()).toEqual([]);
});

it.each(['build/reports', 'node_modules/.vite/deps'])(
  'counts a write deep inside %s as use',
  async (folder) => {
    offset = 0;
    const path = join(root, '.verity-sessions', 'caches');
    mkdirSync(join(path, folder), { recursive: true });
    const file = join(path, folder, 'out');
    writeFileSync(file, 'a');
    await new Promise((resolve) => setTimeout(resolve, 50));
    writeFileSync(file, 'b');
    const written = statSync(file).ctimeMs;
    const candidate = { root, path, project: 'p', id: 'a' };
    const at = async (now: number) => (await judge(candidate, host(), live, now)).reason;
    expect(await at(written + UNCHANGED_MS - 1)).toBe('recent');
    expect(await at(written + UNCHANGED_MS + 1)).toBeNull();
  },
);

it('stops deleting copies once it is switched off, and lets stuck ones wait behind', async () => {
  const sessions = join(root, '.verity-sessions');
  const row = { clone: 'local-review', project_id: 'p', kind: 'leftover' as const };
  mkdirSync(join(sessions, '.retired-aaaaaa', 'checkout'), { recursive: true });
  const due = { ...row, copy: '.retired-aaaaaa', delete_after: new Date(1) };
  // No registration, so these are never deleted. They fill a whole selection.
  const stuck = Array.from({ length: 20 }, (_, index) => {
    const copy = `.retired-stuc${String(index).padStart(2, '0')}`;
    mkdirSync(join(sessions, copy, 'checkout'), { recursive: true });
    return { ...row, copy, kind: 'checkout' as const, delete_after: new Date(0) };
  });
  await ctx.db
    .insertInto('checkout_copies')
    .values([...stuck, due])
    .execute();
  await mode('off');
  expect(await deleteDueCopies(ctx.db, dir, live)).toBe(0);
  await mode('remove');
  expect(await deleteDueCopies(ctx.db, dir, live)).toBe(0);
  expect(await deleteDueCopies(ctx.db, dir, live)).toBe(1);
  expect(copies()).toHaveLength(20);
});

it('survives a restart: records of moves that never happened go, foreign and used copies stay', async () => {
  const sessions = join(root, '.verity-sessions');
  const record = (copy: string) =>
    ctx.db
      .insertInto('checkout_copies')
      .values({
        clone: 'local-review',
        copy,
        project_id: 'p',
        kind: 'checkout',
        created_at: new Date(realNow() - COPY_MS),
        delete_after: new Date(0),
      })
      .execute();
  const make = (copy: string, ...parts: string[]) => {
    for (const part of parts) mkdirSync(join(sessions, copy, part), { recursive: true });
  };
  make('.retired-manual', 'admin', 'checkout');
  make('.retired-broken', 'checkout');
  make('.retired-inuse1', 'admin', 'checkout');
  writeFileSync(join(sessions, '.retired-inuse1', 'checkout', 'new'), 'work');
  for (const copy of ['.retired-never1', '.retired-broken', '.retired-inuse1']) await record(copy);
  await mode('remove');
  expect(await deleteDueCopies(ctx.db, dir, live)).toBe(0);
  expect(copies().sort()).toEqual(['.retired-broken', '.retired-inuse1', '.retired-manual']);
  const left = await ctx.db.selectFrom('checkout_copies').select('copy').orderBy('copy').execute();
  expect(left.map((row) => row.copy)).toEqual(['.retired-broken', '.retired-inuse1']);
});

it('asks again after waiting for a backup before it deletes a copy', async () => {
  const sessions = join(root, '.verity-sessions');
  const copy = '.retired-waited';
  for (const part of ['admin', 'checkout'])
    mkdirSync(join(sessions, copy, part), { recursive: true });
  const due = () =>
    ctx.db
      .updateTable('checkout_copies')
      .set({ delete_after: new Date(0) })
      .execute();
  await ctx.db
    .insertInto('checkout_copies')
    .values({
      clone: 'local-review',
      copy,
      project_id: 'p',
      kind: 'checkout',
      created_at: new Date(realNow() - COPY_MS),
      delete_after: new Date(0),
    })
    .execute();
  const during = async (change: () => Promise<unknown> | void) => {
    const capture = await backupLifecycle.beginCapture(() =>
      Promise.resolve({ projectIds: ['p'], value: undefined }),
    );
    const waiting = vi.spyOn(backupLifecycle, 'mutate');
    const deleting = deleteDueCopies(ctx.db, dir, live);
    await vi.waitFor(() => expect(waiting).toHaveBeenCalled());
    await change();
    capture.release();
    waiting.mockRestore();
    return deleting;
  };
  await mode('remove');
  expect(await during(() => mode('off'))).toBe(0);
  await mode('remove');
  const work = join(sessions, copy, 'checkout', 'work');
  expect(await during(() => writeFileSync(work, 'x'))).toBe(0);
  expect(existsSync(work)).toBe(true);
  rmSync(work);
  await due();
  expect(await during(() => undefined)).toBe(1);
  expect(copies()).toEqual([]);
});

it('lets only administrators read and change the mode', async () => {
  const app = Fastify();
  let user: string | null = 'member';
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', (request, _reply, done) => {
    request.localUserId = user;
    done();
  });
  installCheckoutCleanup(
    app,
    ctx.db,
    undefined,
    { isActiveAdministrator: (id) => Promise.resolve(id === 'admin') },
    host(),
  );
  const url = '/settings/storage/checkout-cleanup';
  const put = (payload: object) => app.inject({ method: 'PUT', url, payload });
  expect((await put({ mode: 'remove' })).statusCode).toBe(403);
  expect((await app.inject({ url })).statusCode).toBe(403);
  user = 'admin';
  expect((await app.inject({ url })).json()).toMatchObject({ mode: 'report', copyDays: 14 });
  expect((await put({ mode: 'purge' })).statusCode).toBe(400);
  expect((await put({ mode: 'remove' })).json()).toMatchObject({ mode: 'remove' });
  await app.close();
});
