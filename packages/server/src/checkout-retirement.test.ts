import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { CaptureMetadata } from './backup/capture-metadata.js';
import { freezeGitDirectory } from './backup/git.js';
import { prepareRestoredGit } from './backup/restore-git.js';
import { inspectClone } from './checkout-inventory.js';
import { inspectCandidate } from './checkout-review.js';

// A recovery copy that backup cannot represent breaks nothing at retirement
// time. It only surfaces when somebody needs a restore and none succeeds.
it('keeps the installation restorable after a checkout was retired', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'retire-'));
  try {
    const live = join(dir, 'live');
    const root = join(live, 'workspaces', 'project');
    mkdirSync(root, { recursive: true });
    const git = (...args: string[]) =>
      execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim();
    git('init', '-q');
    // Both names are special to backup when they sit below `.git`.
    writeFileSync(join(root, 'config'), 'not a git config');
    symlinkSync('config', join(root, 'link'));
    git('add', '.');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'initial',
    );
    const sha = git('rev-parse', 'HEAD');
    const path = join(root, '.verity-sessions', 'agent-12345678');
    git('worktree', 'add', '-q', '-b', 'test', path);
    const candidate = { root, path, id: 'item', project: 'p' };
    const inspected = await inspectCandidate(
      candidate,
      () => Promise.resolve(sha),
      AbortSignal.timeout(8000),
    );
    await inspected.retire();

    expect(existsSync(path)).toBe(false);
    const [name] = readdirSync(join(root, '.verity-sessions'));
    const recovery = join(root, '.verity-sessions', name!);
    expect(readFileSync(join(recovery, 'checkout', 'config'), 'utf8')).toBe('not a git config');
    expect(readFileSync(join(recovery, 'admin', 'gitdir'), 'utf8').trim()).toBe(join(path, '.git'));
    const inventory = await inspectClone(root, {
      remaining: 100,
      deadline: Date.now() + 5000,
      incomplete: false,
    });
    expect([...inventory.paths]).toEqual([]);
    expect(inventory.incomplete).toBe(false);

    const staging = join(dir, 'staging');
    mkdirSync(staging);
    const gitPath = 'workspaces/project/.git';
    const frozen = await freezeGitDirectory(live, gitPath, staging, ['workspaces/project']);
    expect(frozen).toMatchObject({ status: 'validated', findings: [], pointers: [] });

    const restored = join(dir, 'restored');
    cpSync(join(live, 'workspaces'), join(restored, 'workspaces'), {
      recursive: true,
      verbatimSymlinks: true,
      filter: (source) => source !== join(root, '.git'),
    });
    mkdirSync(join(restored, 'sessions'));
    const repoKey = randomUUID();
    cpSync(frozen.git, join(restored, 'git', repoKey, 'git'), { recursive: true });
    cpSync(frozen.userFiles, join(restored, 'git', repoKey, 'user-files'), { recursive: true });
    const metadata: CaptureMetadata = {
      startedAt: '2026-10-01T00:00:00Z',
      finishedAt: '2026-10-01T00:01:00Z',
      databaseAt: '2026-10-01T00:00:00Z',
      barrierMs: 1,
      sourceRoot: live,
      architecture: 'amd64',
      image: `ghcr.io/heey-global/verity/verity-server@sha256:${'a'.repeat(64)}`,
      scope: ['database', 'workspaces', 'sessions', 'knowledge', 'identity'],
      activeTurns: [],
      projects: [
        {
          id: 'p',
          state: 'active',
          archived: false,
          paths: ['workspaces/project'],
          bytes: '0',
          warnings: [],
        },
      ],
      exclusions: [],
      warnings: [],
      identity: [
        'deployment-id',
        'pairing-identity.pem',
        'tls-key.pem',
        'tls-cert.pem',
        'tls-ca-cert.pem',
      ],
      caKey: { installationId: randomUUID(), keyGeneration: 1, path: 'identity/ca-key.age' },
      git: [
        {
          repoKey,
          projectId: 'p',
          path: gitPath,
          status: frozen.status,
          findings: frozen.findings,
          pointers: frozen.pointers,
        },
      ],
    };
    await expect(prepareRestoredGit(restored, metadata)).resolves.toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
