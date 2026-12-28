import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { PACKAGE_DEPTH, linkedInto, packageLinks } from './checkout-package-links.js';

const live = new AbortController().signal;
let root: string;
let used: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'links-'));
  used = join(root, '.verity-sessions', 'agent-a');
  mkdirSync(join(used, 'node_modules'), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function link(at: string, target = '/work/.verity-sessions/agent-a/node_modules') {
  const path = join(root, at, 'node_modules');
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(target, path);
}
const found = async (depth = PACKAGE_DEPTH) =>
  linkedInto(await packageLinks(root, depth, live), used);

it.each([
  '.verity-repositories/session/module',
  '.verity-repositories/session/module/apps/web',
  '.verity-sessions/agent-b/packages/x',
  '.verity-sessions/agent-b/.cache',
  '.verity-sessions/agent-b/.cache/tree',
  // A whole worktree that a tool keeps in a cache.
  '.verity-sessions/agent-b/.cache/tree/apps/web',
])('finds a link in %s', async (at) => {
  mkdirSync(join(root, '.verity-sessions/agent-b/.cache/tree/.git'), { recursive: true });
  link(at);
  expect(await found()).toBe(true);
});

it('looks only at the top level when asked to', async () => {
  link('.verity-sessions/agent-b/apps/web');
  expect(await found(0)).toBe(false);
  link('.verity-sessions/agent-c');
  expect(await found(0)).toBe(true);
});

it('ignores own links, retired copies and similar names', async () => {
  link('.verity-sessions/agent-a/apps/web');
  link('.verity-sessions/.retired-abcdef/checkout');
  link('.verity-sessions/agent-b', '/work/.verity-sessions/agent-a-2/node_modules');
  expect(await found()).toBe(false);
});

it('stops when its time is up instead of reporting no link', async () => {
  await expect(packageLinks(root, PACKAGE_DEPTH, AbortSignal.abort())).rejects.toThrow();
});

it.skipIf(process.getuid?.() === 0)('refuses to answer for an unreadable folder', async () => {
  const locked = join(root, '.verity-sessions', 'agent-b', 'apps');
  mkdirSync(locked, { recursive: true });
  chmodSync(locked, 0o000);
  try {
    await expect(found()).rejects.toThrow();
  } finally {
    chmodSync(locked, 0o700);
  }
});
