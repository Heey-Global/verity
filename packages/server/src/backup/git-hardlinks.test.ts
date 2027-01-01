import { link, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { CheckoutIssues } from './compact-issues.js';
import { CompactEstimate } from './compact-space.js';
import { GitHardlinks } from './git-hardlinks.js';
import { freezeGitDirectory } from './git.js';

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, link: vi.fn(fs.link) };
});
const roots: string[] = [];
afterEach(async () => {
  vi.mocked(link).mockReset();
  for (const root of roots.splice(0)) await rm(root, { force: true, recursive: true });
});

const size = 123456;
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'hardlinks-'));
  roots.push(root);
  const path = 'workspaces/test/.git';
  const git = join(root, path);
  await mkdir(git, { recursive: true });
  const a = join(git, 'a');
  const b = join(git, 'b');
  await writeFile(a, Buffer.alloc(size, 42));
  await link(a, b);
  const signal = new AbortController().signal;
  const estimate = async () => {
    const estimate = new CompactEstimate();
    await estimate.measureGit(
      root,
      new Map([[path, 'directory']]),
      new CheckoutIssues(signal),
      signal,
    );
    return estimate;
  };
  const freeze = (charge?: (bytes: number) => Promise<void>) =>
    freezeGitDirectory(root, path, root, undefined, signal, true, charge);
  return { a, b, git, freeze, estimate };
}

it('shares only private bytes and retains full target accounting', async () => {
  const { a, b, estimate, freeze } = await fixture();
  const linked = (await estimate()).demand(0n);
  const charged = vi.fn<(bytes: number) => Promise<void>>().mockResolvedValue(undefined);
  const copy = await freeze(charged);
  const staged = join(copy.git, 'a');
  expect((await stat(staged)).ino).toBe((await stat(join(copy.git, 'b'))).ino);
  expect((await stat(staged)).ino).not.toBe((await stat(a)).ino);
  expect(charged.mock.calls.filter(([bytes]) => bytes === size)).toHaveLength(1);
  await writeFile(a, 'later');
  expect(await readFile(staged)).toEqual(Buffer.alloc(size, 42));
  await rm(b);
  await writeFile(a, Buffer.alloc(size, 42));
  await writeFile(b, Buffer.alloc(size, 42));
  // Both names of the private file are one content to free.
  expect(copy.contentBytes).toBe(BigInt(size));
  const separate = (await estimate()).demand(0n);
  expect(separate.target).toEqual(linked.target);
  expect(separate.stage.bytes - linked.stage.bytes).toBe(BigInt(2 * size));
});

it('charges a full copy when staging cannot create another link', async () => {
  const { estimate, freeze } = await fixture();
  const budget = await estimate();
  const before = budget.demand(0n);
  vi.mocked(link).mockRejectedValueOnce(Object.assign(new Error(), { code: 'EMLINK' }));
  const copy = await freeze();
  budget.recordFreeze(copy);
  expect(copy.contentBytes).toBe(BigInt(2 * size));
  expect(budget.demand(0n).stage.bytes - before.stage.bytes).toBe(BigInt(2 * size));
  expect((await stat(join(copy.git, 'a'))).ino).not.toBe((await stat(join(copy.git, 'b'))).ino);
});

it('flags a source change while a private alias is being created', async () => {
  const { a, freeze } = await fixture();
  const original = vi.mocked(link).getMockImplementation()!;
  vi.mocked(link).mockImplementationOnce(async (from, to) => {
    await original(from, to);
    await writeFile(a, 'changed');
  });
  expect((await freeze()).status).toBe('unstable');
});

it('keeps relocated hooks separate from ordinary files', async () => {
  const { a, git, freeze } = await fixture();
  await mkdir(join(git, 'hooks'));
  await link(a, join(git, 'hooks/post-checkout'));
  const copy = await freeze();
  const hook = join(copy.userFiles, 'hooks/post-checkout');
  expect((await stat(hook)).ino).not.toBe((await stat(join(copy.git, 'a'))).ino);
  expect(await readFile(hook)).toEqual(await readFile(a));
});

it('accounts for a larger replacement without accumulating discarded freezes', () => {
  const budget = new CompactEstimate();
  budget.recordFreeze({ stagedBytes: 100n });
  const initial = budget.demand(0n);
  budget.recordFreeze({ stagedBytes: 500n }, { stagedBytes: 100n });
  const replacement = budget.demand(0n);
  expect(replacement.stage.bytes - initial.stage.bytes).toBe(800n);
  expect(replacement.target).toEqual(initial.target);
  budget.recordFreeze({ stagedBytes: 0n }, { stagedBytes: 500n });
  budget.recordFreeze({ stagedBytes: 500n }, { stagedBytes: 0n });
  expect(budget.demand(0n).breakdown).toEqual(replacement.breakdown);
});

it('checks previously observed inodes even after losing their last alias', async () => {
  const { a, b } = await fixture();
  const links = new GitHardlinks();
  links.observe('a', await stat(a, { bigint: true }), true);
  await rm(a);
  await writeFile(b, 'changed');
  const current = await stat(b, { bigint: true });
  expect(current.nlink).toBe(1n);
  expect(() => links.observe('b', current, true)).toThrow('Backup file changed');
});
