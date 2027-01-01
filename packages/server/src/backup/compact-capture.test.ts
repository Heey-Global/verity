import { readdirSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import pg from 'pg';
import {
  link,
  utimes,
  chmod,
  stat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { type CompleteCaptureOptions } from './capture.js';
import { writeBackupIdentityFixture } from './testing.js';
import { generateBackupKeys } from './crypto.js';
import type { CompactOutput } from './compact-capture.js';
import { CompactEstimate } from './compact-space.js';
import { BackupSpaceError, BackupDestination } from './destination.js';
import { BackupRepository } from './repository.js';
import { BackupLifecycleCoordinator } from './lifecycle.js';
const exec = promisify(execFile);
import { vi } from 'vitest';
import { captureCompactInstallation } from './capture.js';
import { CompactStore, readCompact, exportPartialCompact } from './compact-store.js';
import { probeCompact } from './compact-restore.js';
vi.mock('./database.js', () => ({
  beginDatabaseExport: async () => ({
    catalog: { capturedAt: new Date().toISOString() },
    close: async () => {},
    files: (async function* () {
      yield {
        path: 'database/catalog.json',
        mode: 0o600,
        source: (async function* () {
          yield Buffer.from('catalog');
        })(),
      };
    })(),
  }),
}));
it('reconstructs a real freeze with hostile config, local history, ignored files and linked checkouts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'compact-roundtrip-'));
  let destination: BackupDestination | undefined;
  try {
    const source = join(root, 'original');
    const project = join(source, 'workspaces', 'project');
    await mkdir(project, { recursive: true });
    await mkdir(join(source, 'workspaces', 'paused'));
    await mkdir(join(source, 'sessions'));
    await mkdir(join(source, 'knowledge'));
    await mkdir(join(source, 'archives'));
    await writeFile(join(source, 'archives/a'), 'archive');
    await mkdir(join(root, 'backup'));
    await mkdir(join(root, 'staging'));
    const targetId = randomUUID();
    await writeFile(join(root, 'backup', '.verity-backup-target'), targetId);
    destination = await BackupDestination.open(join(root, 'backup'), targetId);
    await writeFile(join(source, 'workspaces', 'paused', 'keep'), 'paused-file');
    await writeFile(join(source, 'knowledge', 'insight.md'), 'durable knowledge');
    await writeFile(join(project, 'file'), 'local history');
    const env = {
      PATH: '/usr/bin:/bin',
      HOME: root,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    };
    await mkdir(join(project, 'replaced'));
    await writeFile(join(project, 'replaced/tracked'), 'original');
    await exec('git', ['init', project], { env });
    await exec('git', ['-C', project, 'add', '.'], { env });
    await exec('git', ['-C', project, 'commit', '-m', 'initial'], { env });
    await exec(
      'git',
      ['-C', project, 'worktree', 'add', '-b', 'session', join(project, 'session')],
      { env },
    );
    const identity = 'a'.repeat(64);
    const central = join(project, '.git/verity-dependencies', identity, 'node_modules');
    const preserved = '.git/worktrees/session/verity-dependencies-preserved/';
    const redundant = preserved + randomUUID(),
      edited = preserved + randomUUID(),
      unknown = preserved + randomUUID();
    await mkdir(central, { recursive: true });
    await writeFile(join(central, 'module'), 'original');
    await chmod(join(central, 'module'), 0o444);
    await utimes(join(central, 'module'), 1, 1);
    const receipt = JSON.stringify({ identity, generation: randomUUID() });
    await writeFile(join(central, '.verity-install.json'), receipt);
    for (const dir of [redundant, edited, unknown, 'verity-dependencies-preserved']) {
      await mkdir(join(project, dir), { recursive: true });
      if (dir !== unknown) await writeFile(join(project, dir, '.verity-install.json'), receipt);
      if (dir === edited) await writeFile(join(project, dir, 'module'), 'modified');
      else await link(join(central, 'module'), join(project, dir, 'module'));
    }
    const inventory = join(central, '..');
    const retired = '.git/verity-dependencies/.retired-' + identity;
    await mkdir(join(project, retired));
    await writeFile(join(project, retired, 'notes'), 'recovery');
    const receiptMode = (await stat(join(central, '.verity-install.json'))).mode & 0o555;
    await chmod(join(central, '.verity-install.json'), receiptMode);
    for (const [name, value] of Object.entries({
      'package.json': '{}',
      'package-lock.json': '{}',
      sealed: 'v1',
      '.verity-inputs.sha256': '1ebe66ad2ccd6c07de2e7675d09fd5cea4f985ffbf8b47c33aeca0e5a8e076b6',
      'receipt.json': identity,
    })) {
      await writeFile(join(inventory, name), value);
    }
    // A package can change through a hard link. Reissued input markers do
    // not authenticate the resulting installed bytes.
    const modulePath = join(central, 'module');
    await chmod(modulePath, 0o644);
    await writeFile(modulePath, 'personal');
    await chmod(modulePath, 0o444);
    await utimes(modulePath, 1, 1);
    for (const name of ['.verity-inputs.sha256', 'receipt.json']) {
      const file = join(inventory, name);
      const contents = await readFile(file);
      await rm(file);
      await writeFile(file, contents);
    }
    await writeFile(join(project, '.env'), 'uncommitted private value');
    // Preserve objects reachable only from the index, stash or reflog, not just HEAD.
    await writeFile(join(project, 'stashed'), 'stash-only-content');
    await exec('git', ['-C', project, 'add', 'stashed'], { env });
    await exec('git', ['-C', project, 'stash', 'push', '-m', 'security fixture'], { env });
    await writeFile(join(project, 'reflog-only'), 'reflog-only-content');
    await exec('git', ['-C', project, 'add', 'reflog-only'], { env });
    await exec('git', ['-C', project, 'commit', '-m', 'reflog-only'], { env });
    const reflogCommit = (
      await exec('git', ['-C', project, 'rev-parse', 'HEAD'], { env })
    ).stdout.trim();
    await exec('git', ['-C', project, 'reset', '--hard', 'HEAD~1'], { env });
    await writeFile(join(project, 'index-only'), 'index-only-content');
    await exec('git', ['-C', project, 'add', 'index-only'], { env });
    await rm(join(project, 'index-only'));
    // Tracked, gone from the checkout, and unnameable in the backup.
    await writeFile(join(project, 'Icon\r'), 'icon');
    await exec('git', ['-C', project, 'add', 'Icon\r'], { env });
    await rm(join(project, 'Icon\r'));
    const hostileMarker = join(root, 'hostile-git-executed');
    await exec('git', ['-C', project, 'config', 'extensions.worktreeConfig', 'true'], { env });
    const include = join(root, 'hostile-include');
    await writeFile(include, '[invalid unterminated section\n');
    const hostile = `[core]\nfsmonitor = touch ${hostileMarker}\n[include]\npath = ${include}\n[credential]\nhelper = !touch ${hostileMarker}\n`;
    const originalConfig = await readFile(join(project, '.git/config'), 'utf8');
    await writeFile(join(project, '.git/config'), originalConfig + hostile);
    await writeFile(join(project, '.git/config.worktree'), hostile);
    await writeFile(join(project, '.git/worktrees/session/config.worktree'), hostile);
    for (const hooks of ['.git/hooks', '.git/worktrees/session/hooks']) {
      await mkdir(join(project, hooks), { recursive: true });
      await writeFile(
        join(project, hooks, 'post-checkout'),
        `#!/bin/sh\ntouch ${hostileMarker}\n`,
        { mode: 0o755 },
      );
    }

    const { host, recoveryKey } = await generateBackupKeys();
    const identityFixture = join(root, 'identity-fixture');
    const installationId = randomUUID();
    await writeBackupIdentityFixture(identityFixture, host, installationId);
    await writeFile(
      join(identityFixture, 'identity', 'tls-ca-key.pem'),
      'must never be read directly',
    );
    const repositoryName = `${installationId}-r1`;
    const repository = new BackupRepository(
      join(root, 'backup'),
      join(root, 'host-state'),
      repositoryName,
      host,
      destination,
    );
    await repository.initialize();
    const repoKey = randomUUID();
    const options: CompleteCaptureOptions = {
      root: source,
      identityRoot: join(identityFixture, 'identity'),
      caCiphertext: join(identityFixture, 'ca.age'),
      installationId,
      keyGeneration: 1,
      image: `ghcr.io/heey-global/verity/verity-server@sha256:${'a'.repeat(64)}`,
      release: 'v1',
      schema: '0001_initial',
      architecture: 'amd64',
      kind: 'scheduled',
      connect: async () =>
        ({ query: async () => ({ rows: [{ bytes: '123' }] }) }) as unknown as pg.PoolClient,
      repository,
      destination,
      lifecycle: new BackupLifecycleCoordinator(),
      signal: new AbortController().signal,
      inventory: async () => {
        return {
          activeTurns: ['session-active'],
          projects: [
            {
              id: 'project',
              state: 'active',
              archived: false,
              paths: ['workspaces/project'],
              warnings: [],
            },
            {
              id: 'paused',
              state: 'absent',
              archived: true,
              paths: ['workspaces/paused'],
              warnings: [],
            },
          ],
        };
      },
      repoKey: async () => repoKey,
    };
    await writeFile(join(project, '.gitignore'), '.env\n');
    await mkdir(join(project, 'node_modules'));
    await writeFile(join(project, 'node_modules/cache'), 'generated');
    await writeFile(join(project, 'session/file'), 'dirty');
    await rm(join(project, 'replaced'), { recursive: true });
    await writeFile(join(project, 'replaced'), 'replacement');
    // Ordinary on Linux: systemd unit files carry a backslash, tools leave named pipes behind.
    await writeFile(join(project, 'unit\\x2dname.slice'), 'escaped name');
    await exec('mkfifo', [join(project, 'pipe')]);
    const index = await readFile(join(project, '.git/index'));
    const base = join(root, 'backup'),
      state = join(root, 'host-state');
    const store = new CompactStore(base, state, repositoryName, host);
    const output: CompactOutput = { store, sequence: 1 };
    const key = vi.fn(options.repoKey);
    const estimate = vi.fn(async (bytes: bigint) => {
      expect(bytes).toBeGreaterThan(2n ** 60n);
    });
    await expect(
      captureCompactInstallation(
        {
          ...options,
          repoKey: key,
          onEstimate: estimate,
          connect: async () =>
            ({
              query: async () => ({ rows: [{ bytes: String(2n ** 60n) }] }),
            }) as unknown as pg.PoolClient,
        },
        output,
      ),
    ).rejects.toThrow(BackupSpaceError);
    expect(key).not.toHaveBeenCalled();
    expect(estimate).toHaveBeenCalledOnce();
    expect(output.progress?.read().breakdown).toMatchObject({
      phase: 'inventory',
      databaseBytes: String(2n ** 60n),
      referenceDiscountBytes: '0',
    });
    expect(output.progress?.read().worktrees).toBeUndefined();
    await expect(
      readFile(join(base, 'compact-v2', repositoryName, 'snapshot-1')),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    const reference = vi.spyOn(CompactEstimate.prototype, 'reference');
    await captureCompactInstallation(options, output);
    expect(output.progress?.read()).toMatchObject({
      affected: 0,
      addedBytes: String(output.metrics?.addedBytes),
      estimate: String(output.metrics?.targetRequiredBytes),
    });
    expect(output.progress?.read().rebuilt).toBeGreaterThan(0);
    const report = output.progress!.read();
    expect(report.breakdown).toMatchObject({
      phase: 'planned',
      partial: false,
      databaseBytes: '123',
      exportBytes: '184',
      destinationBytes: String(output.metrics!.destinationBytes),
      stagingBytes: String(output.metrics!.stagingBytes),
      cacheBytes: String(output.metrics!.cacheBytes),
      volumes: [{ roles: ['target', 'stage', 'cache'], plannedBytes: report.estimate }],
    });
    expect(report.worktrees).toMatchObject({
      changedBytes: String('dirty'.length),
      ignoredBytes: String('uncommitted private value'.length),
    });
    expect(BigInt(report.worktrees!.untrackedBytes)).toBeGreaterThan(0n);
    expect(BigInt(report.worktrees!.unknownBytes)).toBeGreaterThan(0n);
    expect(JSON.stringify(report)).not.toMatch(/workspaces|\.env|personal|private value/);
    // Both checkouts hold these files and Git holds them once.
    expect(reference).toHaveBeenCalledOnce();
    expect(reference.mock.calls[0]![0]).toBe(
      2n * BigInt('local history'.length + 'original'.length) +
        BigInt('index-only-content'.length + 'icon'.length),
    );
    expect(output.metrics?.sharedFilesystem).toBe(true);
    expect(output.metrics?.addedBytes).toBeGreaterThan(0n);
    const warnings: string[] = [];
    const kinds = new Map<string, string>();
    await readCompact(base, repositoryName, 1, recoveryKey, async (item) => {
      if (item.type === 'warning') warnings.push(item.message);
      if ('path' in item && item.path) kinds.set(item.path, item.type);
    });
    expect(warnings.join(' ')).toContain('Disk failure');
    expect(kinds.get('workspaces/project/file')).toBe('blob');
    expect(kinds.get('workspaces/project/session/file')).toBe('file');
    expect(kinds.get('workspaces/project/index-only')).toBe('deleted');
    expect(kinds.get('workspaces/project/node_modules')).toBe('excluded');
    expect(
      kinds.get('git/' + repoKey + '/git/verity-dependencies/' + identity + '/node_modules/module'),
    ).toBe('file');
    expect(kinds.get('workspaces/project/' + redundant)).toBe('excluded');
    expect(kinds.has('git/' + repoKey + '/git/' + redundant.slice(5) + '/module')).toBe(false);
    expect(kinds.get('workspaces/project/pipe')).toBe('excluded');
    await chmod(join(project, 'session/.git'), 0o444);
    // Once in the backup, only the directories of the private copies remain.
    const left: { files: string[]; directories: string[] }[] = [];
    await captureCompactInstallation(
      {
        ...options,
        onStage: (stage) => {
          const capture = join(source, 'capture');
          const files: string[] = [],
            directories: string[] = [];
          for (const entry of readdirSync(capture, { recursive: true, withFileTypes: true })) {
            const path = join(entry.parentPath, entry.name).slice(capture.length);
            if (!/^\/run-[^/]+\/git-[^/]+\/(?:git|user-files)\//.test(path)) continue;
            (entry.isDirectory() ? directories : files).push(path);
          }
          if (stage === 'database' || stage === 'files') left.push({ files, directories });
        },
      },
      { store, sequence: 2 },
    );
    const [before, after] = left.slice(-2);
    expect(before!.files.length).toBeGreaterThan(20);
    expect(after!.files).toEqual([]);
    expect(after!.directories.toSorted()).toEqual(before!.directories.toSorted());
    expect(after!.directories.some((path) => path.endsWith('/git/worktrees/session'))).toBe(true);
    const pointer = await readFile(join(project, 'session/.git'));
    const reverse = await readFile(join(project, '.git/worktrees/session/gitdir'));
    await chmod(join(project, 'session/.git'), 0o600);
    await writeFile(join(project, 'session/.git'), 'gitdir: /outside\n');
    const failed: CompactOutput = { store, sequence: 3 };
    await expect(
      captureCompactInstallation({ ...options, kind: 'pre-update' }, failed),
    ).rejects.toMatchObject({ name: 'IncompleteBackupError', sequence: 3 });
    expect(failed.progress?.read()).toMatchObject({
      affected: 1,
      reasons: ['invalid-git'],
      projectRefs: [expect.stringMatching(/^#\d+$/)],
    });
    expect(JSON.stringify(failed.progress?.read())).not.toContain('workspaces/');
    const partial = {
      base,
      name: repositoryName,
      key: recoveryKey,
      sequence: 3,
      destination: root,
    };
    await expect(probeCompact(partial, async () => {})).rejects.toThrow(
      'Incomplete compact snapshot',
    );
    const issues: unknown[] = [];
    const rescued: string[] = [];
    await exportPartialCompact(partial, async (item) => {
      if (item.type === 'incomplete') issues.push(item);
      if (item.type === 'file') rescued.push(item.path);
    });
    expect(issues).toContainEqual({
      type: 'incomplete',
      path: 'workspaces/project',
      id: 'project',
      reason: 'invalid-git',
    });
    expect(rescued).toEqual(
      expect.arrayContaining([
        'database/catalog.json',
        'identity/ca-key.age',
        'knowledge/insight.md',
        'workspaces/paused/keep',
      ]),
    );
    await writeFile(join(project, '.git/worktrees/session/gitdir'), '\n');
    await chmod(join(project, '.env'), 0);
    try {
      await expect(
        captureCompactInstallation(options, { store, sequence: 4 }),
      ).rejects.toMatchObject({ name: 'IncompleteBackupError' });
      const reasons: string[] = [];
      await readCompact(base, repositoryName, 4, recoveryKey, async (item) => {
        if (item.type === 'incomplete') reasons.push(item.reason);
      });
      expect(reasons).toEqual(expect.arrayContaining(['unreadable', 'invalid-git']));
    } finally {
      await chmod(join(project, '.env'), 0o600);
    }
    // A name the format cannot hold costs this checkout its completeness, nothing else.
    const odd = join(project, 'odd');
    await mkdir(odd);
    await writeFile(join(odd, 'line\nbreak'), 'x');
    // Two names that are not UTF-8 and read as the same text.
    for (const byte of [0xe4, 0xf6])
      await writeFile(Buffer.concat([Buffer.from(odd + '/'), Buffer.from([byte])]), 'x');
    const named: CompactOutput = { store, sequence: 5 };
    await expect(captureCompactInstallation(options, named)).rejects.toMatchObject({
      name: 'IncompleteBackupError',
    });
    expect(named.progress?.read()).toMatchObject({ affected: 1 });
    expect(named.progress?.read().reasons).toContain('unreadable');
    await rm(odd, { recursive: true });
    await chmod(join(source, 'knowledge'), 0);
    try {
      await expect(
        captureCompactInstallation(options, { store, sequence: 6 }),
      ).rejects.toMatchObject({ code: 'EACCES' });
    } finally {
      await chmod(join(source, 'knowledge'), 0o700);
    }
    expect((await store.listPartial()).map((p) => p.sequence)).toEqual([5, 4, 3]);
    // A real fsck failure must preserve raw work and Git files, with no retry
    // of a stable freeze and no loss of deduplication in the healthy project.
    await writeFile(join(project, 'session/.git'), pointer);
    await writeFile(join(project, '.git/worktrees/session/gitdir'), reverse);
    const paused = join(source, 'workspaces/paused');
    await exec('git', ['init', paused], { env });
    await exec('git', ['-C', paused, 'add', 'keep'], { env });
    await exec('git', ['-C', paused, 'commit', '-m', 'healthy'], { env });
    await writeFile(join(project, '.git/refs/heads/broken'), 'a'.repeat(40) + '\n');
    const onGitCheck = vi.fn();
    const pausedKey = randomUUID();
    await expect(
      captureCompactInstallation(
        { ...options, onGitCheck, repoKey: async (id) => (id === 'paused' ? pausedKey : repoKey) },
        { store, sequence: 7 },
      ),
    ).rejects.toMatchObject({ name: 'IncompleteBackupError', sequence: 7 });
    expect(onGitCheck).toHaveBeenCalledTimes(2);
    expect(onGitCheck).toHaveBeenCalledWith('project', 'connectivity', false);
    expect(onGitCheck).toHaveBeenCalledWith('paused', 'ok', false);
    const mixed = { ...partial, sequence: 7 };
    const raw = new Map<string, string>();
    const affected: string[] = [];
    const blobs: string[] = [];
    await exportPartialCompact(mixed, async (item) => {
      if (item.type === 'file') raw.set(item.path, item.digest);
      if (item.type === 'incomplete') affected.push(item.id);
      if (item.type === 'blob') blobs.push(item.path);
    });
    expect(affected).toEqual(['project']);
    expect(blobs).toContain('workspaces/paused/keep');
    expect(raw.get('workspaces/project/file')).toBe(
      createHash('sha256').update('local history').digest('hex'),
    );
    expect(raw.get('git/' + repoKey + '/git/index')).toBe(
      createHash('sha256').update(index).digest('hex'),
    );
    await expect(probeCompact(mixed, async () => {})).rejects.toThrow(
      'Incomplete compact snapshot',
    );
    await rm(source, { recursive: true });
    await rm(state, { recursive: true });
    await probeCompact(
      { base, name: repositoryName, key: recoveryKey, sequence: 2, destination: root },
      async ({ root: restored }) => {
        const work = join(restored, 'workspaces/project');
        expect((await stat(join(work, 'session/.git'))).mode & 0o777).toBe(0o444);
        expect(await readFile(join(work, 'session/.git'), 'utf8')).toContain(
          join(work, '.git/worktrees/session'),
        );
        const expected = createHash('sha256').update('personal').digest('hex');
        for (const dir of [
          join('.git/verity-dependencies', identity, 'node_modules'),
          unknown,
          'verity-dependencies-preserved',
        ]) {
          const restoredModule = join(work, dir, 'module');
          expect(
            createHash('sha256')
              .update(await readFile(restoredModule))
              .digest('hex'),
          ).toBe(expected);
          expect((await stat(restoredModule)).mode & 0o777).toBe(0o444);
        }
        expect(await readFile(join(work, retired, 'notes'), 'utf8')).toBe('recovery');
        await expect(stat(join(work, redundant))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await readFile(join(work, edited, 'module'), 'utf8')).toBe('modified');
        expect(await readFile(join(work, 'replaced'), 'utf8')).toBe('replacement');
        expect(await readFile(join(work, '.git/index'))).toEqual(index);
        expect(await readFile(join(work, '.env'), 'utf8')).toBe('uncommitted private value');
        expect(await readFile(join(work, 'session/file'), 'utf8')).toBe('dirty');
        expect(await readFile(join(work, 'unit\\x2dname.slice'), 'utf8')).toBe('escaped name');
        expect(await readFile(join(work, 'file'), 'utf8')).toBe('local history');
        expect(await readFile(join(work, '.git/logs/HEAD'), 'utf8')).toContain(reflogCommit);
        expect(await readFile(join(work, '.git/refs/stash'), 'utf8')).toBeTruthy();
        expect(await readFile(join(restored, 'archives/a'), 'utf8')).toBe('archive');
        expect(await readFile(join(restored, 'knowledge/insight.md'), 'utf8')).toBe(
          'durable knowledge',
        );
        expect(await readFile(join(restored, 'database/catalog.json'), 'utf8')).toBe('catalog');
      },
    );
    await expect(readFile(hostileMarker)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    await destination?.close();
    await rm(root, { recursive: true, force: true });
  }
}, 180000);
