import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  mkdtemp,
  rm,
  writeFile,
  mkdir,
  link,
  chmod,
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
    await chmod(file, 0o644);
    const mutable = await measure();
    expect(mutable.target.bytes - proven.target.bytes).toBeGreaterThan(65536n);
    expect(mutable.stage.bytes - proven.stage.bytes).toBeGreaterThan(65536n);
    await chmod(file, 0o444);
    await rename(central, central + '-old');
    await symlink(central + '-old', central);
    expect((await measure()).target.bytes).toBeGreaterThan(mutable.target.bytes);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
