import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createGitBranchService } from './branches.js';

let root: string;
let repo: string;
const git = (...args: string[]) =>
  execFileSync(
    'git',
    ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    {
      encoding: 'utf8',
      stdio: 'pipe',
    },
  );
const commit = (message: string) => git('commit', '--allow-empty', '-m', message);
const ownCommits = async () => (await createGitBranchService({}).metadata!(repo)).ownCommits;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'own-'));
  repo = join(root, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  commit('base');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** What a push leaves behind in the worktree's repository. */
const pushed = (branch: string) => git('update-ref', `refs/remotes/origin/${branch}`, branch);

it("tells a branch's own commits from those of other pushed branches", async () => {
  pushed('main');
  git('checkout', '-q', '-b', 'feat/first');
  expect(await ownCommits()).toBe(false);
  commit('work');
  expect(await ownCommits()).toBe(true);
  // Pushing the branch does not end the work: its pull request is still to come.
  pushed('feat/first');
  expect(await ownCommits()).toBe(true);
  git('checkout', '-q', '-b', 'feat/second');
  expect(await ownCommits()).toBe(false);
  git('checkout', '-q', '--detach');
  expect(await ownCommits()).toBeUndefined();
});

it('says nothing without a remote, where every commit would count', async () => {
  expect(await ownCommits()).toBeUndefined();
});
