import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { vi, it, expect, afterEach } from 'vitest';
import { generateBackupKeys } from './crypto.js';
import { CompactStore } from './compact-store.js';
import { digest, type CompactRecord } from './compact-format.js';
import { stageCompact, probeCompact, checkCompactSpace } from './compact-restore.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
const capturedAt = '2026-12-25T10:00:00Z';
async function fixture(fault = '') {
  const base = await mkdtemp(join(tmpdir(), 'compact-restore-'));
  roots.push(base);
  const installationId = randomUUID(),
    repoKey = randomUUID(),
    name = installationId + '-r1';
  const { host, recoveryKey } = await generateBackupKeys();
  const state = join(base, 'state');
  const store = new CompactStore(base, state, name, host);
  const work = join(base, 'source');
  await mkdir(work);
  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.email=test@example.com', '-c', 'user.name=Test', ...args], {
      cwd: work,
    })
      .toString()
      .trim();
  git('init', '-q');
  const content = Buffer.from('abc\0\n');
  await writeFile(join(work, 'run'), content);
  await writeFile(join(work, 'removed'), 'gone');
  git('add', '.');
  git('commit', '-qm', 'local');
  const oid = git('rev-parse', 'HEAD:run');
  await writeFile(join(work, 'run'), 'staged');
  git('add', 'run');
  if (fault === 'linked') {
    git('worktree', 'add', '--detach', join(base, 'linked'), 'HEAD');
    git('-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', work, 'sub');
  }
  const index = await readFile(join(work, '.git/index'));
  const prefix = 'workspaces/project',
    target = prefix + '/.git';
  const sentinel = join(base, 'executed');
  const config = Buffer.from('[core]\nfsmonitor = ' + sentinel + '-hook\n');
  await writeFile(sentinel + '-hook', '#!/bin/sh\ntouch ' + sentinel + '\n', { mode: 0o755 });
  function* raw(path: string, bytes: Buffer): Generator<CompactRecord> {
    yield { type: 'file', path, size: bytes.length, digest: digest(bytes), mode: 0o600 };
    if (bytes.length) yield { type: 'data', bytes: bytes.toString('base64') };
  }
  async function* tree(dir: string, path: string): AsyncGenerator<CompactRecord> {
    yield { type: 'directory', path, mode: 0o700 };
    for (const entry of (await readdir(dir)).sort()) {
      if (entry === 'hooks') continue;
      const local = join(dir, entry);
      if ((await stat(local)).isDirectory()) yield* tree(local, path + '/' + entry);
      else yield* raw(path + '/' + entry, await readFile(local));
    }
  }
  async function* records(): AsyncGenerator<CompactRecord> {
    yield {
      type: 'capture',
      release: 'test',
      schema: 1,
      startedAt: capturedAt,
      finishedAt: capturedAt,
      databaseAt: capturedAt,
      barrierMs: 1,
      sourceRoot: '/source',
      architecture: 'amd64',
      image: 'ghcr.io/heey-global/verity/verity-server@sha256:' + 'a'.repeat(64),
      installationId,
      keyGeneration: 1,
      caKeyPath: 'identity/ca-key.age',
    };
    yield { type: 'project', id: 'p', state: 'active', archived: false, size: 0 };
    yield { type: 'ownership', id: 'p', path: prefix };
    yield { type: 'git', id: 'p', path: target, repoKey, status: 'validated' };
    if (fault === 'linked') {
      yield { type: 'ownership', id: 'p', path: 'sessions/linked' };
      yield {
        type: 'pointer',
        git: target,
        path: 'worktrees/linked/gitdir',
        target: '/source/sessions/linked/.git',
      };
      yield { type: 'pointer', git: target, path: 'worktrees/linked/commondir', target: '../..' };
    }
    yield* tree(join(work, '.git'), 'git/' + repoKey + '/git');
    yield* raw('git/' + repoKey + '/user-files/config', config);
    if (fault === 'linked') {
      yield* raw(
        'sessions/linked/.git',
        Buffer.from('gitdir: /source/workspaces/project/.git/worktrees/linked\n'),
      );
      yield {
        type: 'blob',
        git: target,
        path: 'sessions/linked/run',
        oid,
        size: content.length,
        digest: digest(content),
        mode: 0o644,
      };
    }
    yield { type: 'directory', path: prefix, mode: fault === 'readonly' ? 0o500 : 0o750 };
    yield* raw(prefix + '/.env', Buffer.from('ignored'));
    yield { type: 'link', path: prefix + '/link', target: 'run' };
    yield { type: 'deleted', path: prefix + '/removed' };
    yield {
      type: 'blob',
      git: target,
      path: prefix + '/run',
      oid,
      mode: 0o755,
      size: content.length,
      digest: fault === 'digest' ? '0'.repeat(64) : digest(content),
    };
    if (fault === 'linked') {
      yield* raw(prefix + '/sub/.git', Buffer.from('gitdir: ../.git/modules/sub\n'));
      yield {
        type: 'blob',
        git: target + '/modules/sub',
        path: prefix + '/sub/run',
        oid,
        size: content.length,
        digest: digest(content),
        mode: 0o644,
      };
    }
    yield* raw(prefix + '/unsaved', Buffer.from('dirty'));
    if (fault === 'readonly')
      for (let i = 0; i < 64; i++)
        yield* raw(prefix + '/z' + String(i).padStart(2, '0') + '/private', content);
    if (fault === 'deleted')
      for (let i = 0; i < 2000; i++) yield { type: 'deleted', path: prefix + '/old/' + i };
    if (fault === 'incomplete') yield { type: 'incomplete', id: 'p', reason: 'unstable' };
  }
  await store.write(
    { sequence: 1, capturedAt, kind: 'manual', complete: fault !== 'incomplete' },
    records(),
  );
  await rm(state, { recursive: true, force: true });
  await rm(work, { recursive: true });
  return {
    base,
    name,
    key: recoveryKey,
    sequence: 1,
    destination: base,
    config,
    content,
    index,
    prefix,
    sentinel,
  };
}
it('restores raw blobs, modes, links, index, ignored and unsaved bytes without the source or cache', async () => {
  const source = await fixture();
  const tree = await stageCompact(source, '/final');
  try {
    const project = join(tree.root, source.prefix);
    expect(await readFile(join(project, 'run'))).toEqual(source.content);
    expect((await stat(join(project, 'run'))).mode & 0o777).toBe(0o755);
    expect(await readFile(join(project, '.git/index'))).toEqual(source.index);
    expect(await readFile(join(project, '.git/config'))).toEqual(source.config);
    expect(await readFile(join(project, '.env'), 'utf8')).toBe('ignored');
    expect(await readFile(join(project, 'unsaved'), 'utf8')).toBe('dirty');
    expect(await readlink(join(project, 'link'))).toBe('run');
    await expect(stat(join(project, 'removed'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(source.sentinel)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await tree.dispose();
  }
  const path = await probeCompact(source, async (t) => t.root);
  await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
});
it.each(['digest', 'incomplete'])('fails closed and cleans staging on %s', async (fault) => {
  const source = await fixture(fault);
  await expect(stageCompact(source)).rejects.toThrow(
    fault === 'digest' ? 'checksum' : 'Incomplete',
  );
  expect((await readdir(source.base)).filter((p) => p.startsWith('.compact-'))).toEqual([]);
});
it('checks expanded space and inode reserve separately', () => {
  const space = { bsize: 4096n, bavail: 20000n, files: 1000n, ffree: 200n };
  expect(() => checkCompactSpace(20000000n, 1n, space)).toThrow('space');
  expect(() => checkCompactSpace(1n, 100n, space)).toThrow('inodes');
});
it('relocates linked worktrees and submodule pointers before restoring configuration', async () => {
  const source = await fixture('linked');
  await probeCompact(source, async ({ root }) => {
    const git = join(root, source.prefix, '.git');
    for (const [path, target] of [
      ['sessions/linked', 'worktrees/linked'],
      ['workspaces/project/sub', 'modules/sub'],
    ] as const) {
      expect(await readFile(join(root, path, 'run'))).toEqual(source.content);
      expect(await readFile(join(root, path, '.git'), 'utf8')).toBe(
        'gitdir: ' + join(git, target) + '\n',
      );
    }
    expect(await readFile(join(git, 'worktrees/linked/gitdir'), 'utf8')).toBe(
      join(root, 'sessions/linked/.git') + '\n',
    );
  });
});
const limited = vi.hoisted(() => ({ space: false }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...original,
    statfs: async (path: string, options: { bigint: true }) => {
      const actual = await original.statfs(path, options);
      return limited.space ? { ...actual, bavail: 16640n, bsize: 4096n } : actual;
    },
  };
});
it('accounts for the deletion queue before extracting files', async () => {
  const source = await fixture('deleted');
  limited.space = true;
  try {
    await expect(stageCompact(source)).rejects.toThrow('Insufficient compact restore space');
  } finally {
    limited.space = false;
  }
});
it('disposes of a failed probe even when restored directories are read only', async () => {
  const source = await fixture('readonly');
  await expect(
    probeCompact(source, async ({ root }) => {
      expect((await stat(join(root, source.prefix))).mode & 0o777).toBe(0o500);
      throw new Error('probe failed');
    }),
  ).rejects.toThrow('probe failed');
  expect((await readdir(source.base)).filter((p) => p.startsWith('.compact-'))).toEqual([]);
});
