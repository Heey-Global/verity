import { freezeGitDirectory } from './git.js';
import { it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  open,
  opendir,
  readlink,
  stat,
  mkdtemp,
  rm,
  writeFile,
  mkdir,
  link,
  chmod,
  truncate,
  utimes,
  rename,
  symlink,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CompactEstimate } from './compact-space.js';
import { CheckoutIssues } from './compact-issues.js';

it('charges a preserved tree again when the sealed reference changes or is a link', async () => {
  const root = await mkdtemp(join(tmpdir(), 'git-preserved-'));
  try {
    const identity = 'b'.repeat(64),
      git = join(root, 'repo/.git');
    const central = join(git, 'verity-dependencies', identity, 'node_modules');
    const copy = join(git, 'worktrees/w/verity-dependencies-preserved', randomUUID());
    const signal = new AbortController().signal;
    const measure = async () => {
      const estimate = new CompactEstimate();
      await estimate.measureGit(
        root,
        new Map([['repo/.git', 'directory']]),
        new CheckoutIssues(signal),
        signal,
      );
      return estimate.demand(0n);
    };
    for (const path of [copy, central]) {
      await mkdir(path, { recursive: true });
      await writeFile(join(path, '.verity-install.json'), JSON.stringify({ identity }));
    }
    const file = join(central, 'module');
    await writeFile(file, Buffer.alloc(65536));
    await chmod(file, 0o444);
    await utimes(file, 1, 1);
    await link(file, join(copy, 'module'));
    const proven = await measure();
    const mode = (await stat(copy)).mode & 0o777;
    await chmod(copy, mode ^ 0o010);
    expect((await measure()).target.bytes).toBeGreaterThan(proven.target.bytes);
    await chmod(copy, mode);
    await chmod(file, 0o644);
    const mutable = await measure();
    expect(
      BigInt(mutable.breakdown.gitContentBytes) - BigInt(proven.breakdown.gitContentBytes),
    ).toBeGreaterThan(65536n);
    // The divergent tree adds metadata but its module shares private staging bytes.
    expect(mutable.stage.bytes).toBeGreaterThan(proven.stage.bytes);
    expect(mutable.stage.bytes - proven.stage.bytes).toBeLessThan(65536n);
    await chmod(file, 0o444);
    await rename(central, central + '-old');
    await symlink(central + '-old', central);
    expect((await measure()).target.bytes).toBeGreaterThan(mutable.target.bytes);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, open: vi.fn(fs.open), opendir: vi.fn(fs.opendir) };
});

it.each(['edit', 'replace'])('retains data after a concurrent %s', async (mutation) => {
  const root = await mkdtemp(join(tmpdir(), 'git-edit-'));
  try {
    const identity = 'c'.repeat(64);
    const central = join(root, 'repo/.git/verity-dependencies', identity, 'node_modules');
    const copy = join(root, 'repo/.git/worktrees/w/verity-dependencies-preserved', randomUUID());
    for (const dir of [central, copy]) {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, '.verity-install.json'), JSON.stringify({ identity }));
      await writeFile(join(dir, 'module'), 'before');
    }
    const signal = new AbortController().signal;
    const measure = async () => {
      const estimate = new CompactEstimate();
      await estimate.measureGit(
        root,
        new Map([['repo/.git', 'directory']]),
        new CheckoutIssues(signal),
        signal,
      );
      return estimate.demand(0n).target.bytes;
    };
    const before = await measure();
    const original = vi.mocked(opendir).getMockImplementation()!;
    let visits = 0;
    vi.mocked(opendir).mockImplementation(async (path, options) => {
      if (
        typeof path === 'string' &&
        path.startsWith('/proc/self/fd/') &&
        (await readlink(path)) === copy &&
        ++visits === 2
      ) {
        if (mutation === 'edit') await writeFile(join(copy, 'module'), 'edited');
        else {
          await rename(central, join(root, 'old'));
          await mkdir(central);
          await writeFile(join(central, '.verity-install.json'), JSON.stringify({ identity }));
          await writeFile(join(central, 'module'), 'edited');
        }
      }
      return original(path, options);
    });
    expect(await measure()).toBeGreaterThan(before);
    expect(visits).toBeGreaterThanOrEqual(2);
  } finally {
    vi.mocked(opendir).mockReset();
    await rm(root, { recursive: true, force: true });
  }
});

it('matches link text without following it or requiring links in the private Git tree', async () => {
  const root = await mkdtemp(join(tmpdir(), 'git-links-'));
  try {
    const identity = 'd'.repeat(64);
    const central = join(root, 'repo/.git/verity-dependencies', identity, 'node_modules');
    const path = 'repo/.git/worktrees/w/verity-dependencies-preserved/' + randomUUID();
    const copy = join(root, path);
    for (const dir of [central, copy]) {
      await mkdir(join(dir, '.bin'), { recursive: true });
      await writeFile(join(dir, '.verity-install.json'), JSON.stringify({ identity }));
      await symlink('../missing', join(dir, '.bin/command'));
    }
    const freeze = () =>
      freezeGitDirectory(root, 'repo/.git', root, undefined, new AbortController().signal, true);
    expect((await freeze()).omitted).toMatchObject([{ path }]);
    const original = vi.mocked(open).getMockImplementation()!;
    const bin = join(copy, '.bin');
    const originalMode = (await stat(bin)).mode & 0o777;
    let removed = false;
    let changeMode = true;
    vi.mocked(open).mockImplementation(async (file, flags, mode) => {
      if (
        !removed &&
        typeof file === 'string' &&
        file.startsWith(root + '/git-') &&
        !file.slice(root.length + 1).includes('/')
      ) {
        removed = true;
        if (changeMode) await chmod(bin, originalMode ^ 0o010);
        else await rm(copy, { recursive: true });
      }
      return original(file, flags, mode);
    });
    try {
      expect((await freeze()).omitted).toBeUndefined();
      expect(removed).toBe(true);
      await chmod(bin, originalMode);
      changeMode = false;
      removed = false;
      expect((await freeze()).omitted).toBeUndefined();
      expect(removed).toBe(true);
    } finally {
      vi.mocked(open).mockReset();
    }
    await mkdir(join(copy, '.bin'), { recursive: true });
    await writeFile(join(copy, '.verity-install.json'), JSON.stringify({ identity }));
    await symlink('../other', join(copy, '.bin/command'));
    expect((await freeze()).omitted).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('budgets sparse files across subdirectories before hashing them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'git-sparse-'));
  try {
    const identity = 'f'.repeat(64);
    for (const dir of [
      join(root, 'repo/.git/verity-dependencies', identity, 'node_modules'),
      join(root, 'repo/.git/worktrees/w/verity-dependencies-preserved', randomUUID()),
    ]) {
      await mkdir(join(dir, 'nested'), { recursive: true });
      await writeFile(join(dir, '.verity-install.json'), JSON.stringify({ identity }));
      const file = join(dir, 'nested/large');
      await writeFile(file, '');
      await truncate(file, 1024 ** 3);
    }
    const signal = new AbortController().signal;
    const estimate = new CompactEstimate();
    vi.mocked(open).mockClear();
    await estimate.measureGit(
      root,
      new Map([['repo/.git', 'directory']]),
      new CheckoutIssues(signal),
      signal,
    );
    expect(BigInt(estimate.demand(0n).breakdown.gitContentBytes)).toBeGreaterThan(2n * 1024n ** 3n);
    expect(vi.mocked(open).mock.calls.some(([file]) => String(file).endsWith('/large'))).toBe(
      false,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
