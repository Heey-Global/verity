import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createPostgresAuditLog } from './audit-log.js';
import { createAuditRecorder } from './audit-recorder.js';
import type { ProjectEgressLifecycle } from './project-egress-lifecycle.js';
import type { ContainerCommandRunner, DevcontainerBuildSpawner } from './provisioner.js';
import { SANDBOX_STOPPED_WARNING } from './project-build-checkout.js';
import { createProvisioner, fakeDocker } from './provisioner.test-helper.js';

let ctx: TestDb;
const roots: string[] = [];
beforeAll(async () => {
  ctx = await createTestDb();
});
afterEach(async () => {
  await truncateAll(ctx.db);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
afterAll(async () => ctx.close());

async function fixture(
  protectedBuild = false,
  sourceMode: 'remote' | 'local' = 'local',
  afterGit?: (args: readonly string[], source: string) => void,
) {
  const root = mkdtempSync(join(tmpdir(), 'verity-provision-evidence-'));
  roots.push(root);
  const source = join(root, 'example-org-example-repo');
  const configDir = join(source, '.devcontainer');
  mkdirSync(configDir, { recursive: true });
  writeFileSync(
    join(configDir, 'devcontainer.json'),
    JSON.stringify({
      build: { dockerfile: 'Dockerfile', context: '..' },
      postCreateCommand: 'echo evidence-setup',
    }),
  );
  writeFileSync(
    join(configDir, 'Dockerfile'),
    'ARG VERITY_SANDBOX_IMAGE\nFROM ${VERITY_SANDBOX_IMAGE}\n',
  );
  writeFileSync(join(source, 'input'), 'before');
  const id = randomUUID();
  await ctx.store.upsertProject({
    id,
    owner: 'example-org',
    repo: 'example-repo',
    containerName: 'dev-example-org-example-repo',
    state: 'active',
    ...(sourceMode === 'local' ? { kind: 'local' } : {}),
  });
  const remotePath = join(root, 'origin');
  const docker = fakeDocker({
    inspectImageIdentity: async () => ({
      id: 'sha256:evidence-image',
      sizeBytes: 123,
      repoDigests: [],
    }),
  });
  const build = vi.fn<DevcontainerBuildSpawner>(async () => ({ stdout: '', stderr: '' }));
  // Checkout scripts run as they would in the Sandbox: in the checkout, reading the pack.
  const command = vi.fn<ContainerCommandRunner>(async ({ command: script, inputFile }) => {
    if (!script.startsWith('set -- ')) return { stdout: '', stderr: '' };
    try {
      // Like a login shell's profile, print noise around the script's own output.
      const stdout = execFileSync(
        'sh',
        ['-c', `echo profile noise\n${script}\necho trailing noise`],
        {
          cwd: source,
          encoding: 'utf8',
          input: inputFile === undefined ? '' : readFileSync(inputFile),
          stdio: ['pipe', 'pipe', 'pipe'],
        },
      );
      return { stdout, stderr: '' };
    } catch (error) {
      throw new Error(String((error as { stderr?: unknown }).stderr), { cause: error });
    }
  });
  const log = createPostgresAuditLog(ctx.db);
  const provisioner = createProvisioner({
    store: ctx.store,
    db: ctx.db,
    docker: docker.client,
    hostCloneRoot: root,
    ...(sourceMode === 'remote'
      ? {
          git: async (args, options) => {
            const stdout = execFileSync(
              'git',
              args.map((arg) =>
                arg === 'https://github.com/example-org/example-repo'
                  ? `file://${remotePath}`
                  : arg,
              ),
              {
                encoding: 'utf8',
                env: { ...process.env, ...options?.env },
                timeout: options?.timeoutMs,
              },
            );
            afterGit?.(args, source);
            return { stdout, stderr: '' };
          },
        }
      : {}),
    defaultImageRef: 'base:current',
    devcontainerBuild: build,
    projectEgressEnabled: async () => protectedBuild,
    // Changed-input tests stop before touching the existing protected generation.
    ...(protectedBuild
      ? {
          protectedDevcontainerBuild: build,
          projectEgress: { awaitReady: async () => {} } as ProjectEgressLifecycle,
        }
      : {}),
    dockerHostForBuild: 'unix:///var/run/docker.sock',
    containerCommand: command,
    devcontainerFeature: { ref: '/opt/toolkit', version: '1', identity: 'sha256:toolkit' },
    audit: createAuditRecorder(log, {
      server: async () => ({ release: 'test', generation: null }),
    }),
  });
  return { id, source, remotePath, build, docker, provisioner, command, log };
}

describe('provisioner build evidence', () => {
  it.each([false, true])(
    'preserves the active Sandbox when inputs change during the build (protected=%s)',
    async (protectedBuild) => {
      const f = await fixture(protectedBuild);
      f.build.mockImplementation(async () => {
        writeFileSync(join(f.source, 'input'), 'edited');
        return { stdout: '', stderr: '' };
      });
      await expect(f.provisioner.recreateContainer(f.id, { forceRebuild: true })).rejects.toThrow(
        'inputs changed before setup',
      );
      expect(f.build).toHaveBeenCalledOnce();
      expect(f.docker.calls.some((c) => c.method === 'stopContainer')).toBe(false);
      expect(f.command).not.toHaveBeenCalled();
      expect((await ctx.store.getProject(f.id))?.state).toBe('active');
    },
  );

  it('refuses setup when inputs change after the replacement container is created', async () => {
    const f = await fixture();
    const create = f.docker.client.createContainer.bind(f.docker.client);
    f.docker.client.createContainer = async (spec) => {
      const result = await create(spec);
      writeFileSync(join(f.source, 'input'), 'edited');
      return result;
    };
    await expect(f.provisioner.recreateContainer(f.id, { forceRebuild: true })).rejects.toThrow(
      'inputs changed before setup',
    );
    expect(f.command.mock.calls.some((c) => JSON.stringify(c).includes('evidence-setup'))).toBe(
      false,
    );
    expect((await ctx.store.getProject(f.id))?.state).toBe('failed');
  });

  it('allows unchanged dirty inputs, pins only the private configuration and correlates the image audit', async () => {
    const f = await fixture();
    f.build.mockImplementation(async ({ workspaceFolder }) => {
      expect(readFileSync(join(workspaceFolder, 'input'), 'utf8')).toBe('before');
      expect(
        readFileSync(join(workspaceFolder, '.devcontainer/devcontainer.json'), 'utf8'),
      ).toContain('base:current');
      return { stdout: '', stderr: '' };
    });
    const result = await f.provisioner.recreateContainer(f.id, { forceRebuild: true });
    expect(result.state).toBe('active');
    expect(f.command.mock.calls.some((c) => JSON.stringify(c).includes('evidence-setup'))).toBe(
      true,
    );
    expect(readFileSync(join(f.source, '.devcontainer/devcontainer.json'), 'utf8')).not.toContain(
      'base:current',
    );
    const operations = await f.log.listOperations({});
    expect(operations.operations).toHaveLength(1);
    const operationId = operations.operations[0]![0]!.operationId;
    const events = await f.log.operation(operationId);
    expect(events.map((e) => e.kind)).toEqual(['build.requested', 'build.succeeded']);
    expect(events[0]!.payload).toMatchObject({
      snapshotFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(events[1]!.imageId).toBe('sha256:evidence-image');
  });
});

describe('manual rebuild from the remote default branch', () => {
  const manual = { forceRebuild: true, initiator: { kind: 'user', userId: null } } as const;
  function git(path: string, ...args: string[]) {
    return execFileSync(
      'git',
      [
        '-C',
        path,
        '-c',
        'user.name=Verity Test',
        '-c',
        'user.email=test@example.com',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.hooksPath=/dev/null',
        ...args,
      ],
      { encoding: 'utf8' },
    ).trim();
  }

  async function remoteFixture(
    configureBranch = false,
    afterGit?: (args: readonly string[], source: string) => void,
  ) {
    const f = await fixture(false, 'remote', afterGit);
    git(f.source, 'init', '-b', 'release');
    git(f.source, 'add', '.');
    git(f.source, 'commit', '-m', 'Initial project');
    const before = git(f.source, 'rev-parse', 'HEAD');
    const session = join(f.source, '.verity-sessions', 'test');
    git(f.source, 'worktree', 'add', '-b', 'session-test', session);
    git(f.source, 'clone', f.source, f.remotePath);
    writeFileSync(join(f.remotePath, 'input'), 'after merge');
    git(f.remotePath, 'commit', '-am', 'Externally merged change');
    const after = git(f.remotePath, 'rev-parse', 'HEAD');
    if (configureBranch) {
      git(f.source, 'branch', '-m', 'release+hotfix');
      git(f.remotePath, 'branch', '-m', 'release+hotfix');
      await ctx.store.updateProjectSettings(f.id, { defaultBranch: 'release+hotfix' });
      git(f.remotePath, 'branch', 'other', before);
      git(f.remotePath, 'symbolic-ref', 'HEAD', 'refs/heads/other');
    }
    return { ...f, before, after, session };
  }

  it.each([false, true])(
    'builds the fetched bytes and leaves the session alone (configured branch=%s)',
    async (configured) => {
      const f = await remoteFixture(configured);
      const hash = (contents: Buffer) => createHash('sha256').update(contents).digest('hex');
      f.build.mockImplementation(async ({ workspaceFolder, noCache }) => {
        expect(noCache).toBe(true);
        expect(existsSync(join(workspaceFolder, 'untracked'))).toBe(false);
        expect(hash(readFileSync(join(workspaceFolder, 'input')))).toBe(
          hash(readFileSync(join(f.remotePath, 'input'))),
        );
        return { stdout: '', stderr: '' };
      });
      git(f.source, 'branch', 'other-local');
      git(f.source, 'symbolic-ref', 'refs/verity/rebuild-source', 'refs/heads/other-local');
      writeFileSync(join(f.source, 'untracked'), 'keep');
      await f.provisioner.recreateContainer(f.id, manual);
      expect(f.build).toHaveBeenCalledOnce();
      expect(git(f.source, 'rev-parse', 'HEAD')).toBe(f.after);
      expect(git(f.session, 'rev-parse', 'HEAD')).toBe(f.before);
      expect(git(f.source, 'rev-parse', 'other-local')).toBe(f.before);
      expect(git(f.source, 'status', '--porcelain', '--untracked-files=no')).toBe('');
      expect(readFileSync(join(f.source, 'untracked'), 'utf8')).toBe('keep');
    },
  );

  it('fetches a devcontainer first added on the remote branch', async () => {
    const f = await remoteFixture();
    git(f.source, 'rm', '-r', '.devcontainer');
    git(f.source, 'commit', '-m', 'Project without a devcontainer');
    git(f.remotePath, 'fetch', f.source, 'release');
    git(f.remotePath, 'switch', '-C', 'release', 'FETCH_HEAD');
    const config = join(f.remotePath, '.devcontainer');
    mkdirSync(config);
    writeFileSync(join(config, 'devcontainer.json'), '{"image":"base:current"}');
    git(f.remotePath, 'add', '.devcontainer');
    git(f.remotePath, 'commit', '-m', 'Add the devcontainer');
    await f.provisioner.recreateContainer(f.id, manual);
    expect(f.build).toHaveBeenCalledOnce();
  });

  it('rejects untracked devcontainer inputs without deleting them', async () => {
    const f = await remoteFixture();
    const extra = join(f.source, '.devcontainer/local-file');
    writeFileSync(extra, 'local');
    await expect(f.provisioner.recreateContainer(f.id, manual)).rejects.toThrow(
      'untracked .devcontainer files',
    );
    expect(readFileSync(extra, 'utf8')).toBe('local');
    expect(f.build).not.toHaveBeenCalled();
  });

  it('rejects tracked edits even when the checkout is current', async () => {
    const f = await remoteFixture();
    git(f.source, 'fetch', f.remotePath, 'release');
    git(f.source, 'merge', '--ff-only', 'FETCH_HEAD');
    writeFileSync(join(f.source, 'input'), 'local edit');

    await expect(f.provisioner.recreateContainer(f.id, manual)).rejects.toThrow(
      'uncommitted changes',
    );
    expect(readFileSync(join(f.source, 'input'), 'utf8')).toBe('local edit');
    expect(f.build).not.toHaveBeenCalled();
  });

  it('rejects a connected checkout with missing Git metadata', async () => {
    const f = await fixture(false, 'remote');
    await expect(f.provisioner.recreateContainer(f.id, manual)).rejects.toThrow(
      'missing Git metadata',
    );
    expect(f.build).not.toHaveBeenCalled();
  });

  it('refuses tracked edits made while checking the updated devcontainer', async () => {
    const f = await remoteFixture(false, (args, source) => {
      if (args.includes('cat-file'))
        writeFileSync(join(source, '.devcontainer/Dockerfile'), 'local edit');
    });
    await expect(f.provisioner.recreateContainer(f.id, manual)).rejects.toThrow(
      'uncommitted changes',
    );
    expect(git(f.source, 'rev-parse', 'HEAD')).toBe(f.before);
    expect(f.build).not.toHaveBeenCalled();
  });

  it('asks to build the current checkout while the Sandbox is stopped', async () => {
    const f = await remoteFixture();
    let stopped = true;
    const inspect = f.docker.client.inspectContainer.bind(f.docker.client);
    f.docker.client.inspectContainer = async (id) => ({
      ...(await inspect(id)),
      running: !stopped,
    });
    f.build.mockImplementation(async () => {
      stopped = false;
      return { stdout: '', stderr: '' };
    });
    await expect(f.provisioner.recreateContainer(f.id, manual)).rejects.toMatchObject({
      name: 'ProvisioningWarning',
      warnings: [SANDBOX_STOPPED_WARNING],
    });
    expect(f.build).not.toHaveBeenCalled();

    await f.provisioner.recreateContainer(f.id, { ...manual, confirmWarnings: true });
    expect(f.build).toHaveBeenCalledOnce();
    expect(git(f.source, 'rev-parse', 'HEAD')).toBe(f.before);
  });

  it('deepens past a long merged side branch before handing over the history', async () => {
    const f = await remoteFixture();
    git(f.remotePath, 'switch', '-c', 'side', f.before);
    for (let n = 0; n < 70; n++) git(f.remotePath, 'commit', '--allow-empty', '-qm', `side ${n}`);
    git(f.remotePath, 'switch', 'release');
    git(f.remotePath, 'merge', '--no-ff', '-qm', 'Merge side', 'side');
    const tip = git(f.remotePath, 'rev-parse', 'HEAD');
    await f.provisioner.recreateContainer(f.id, manual);
    expect(git(f.source, 'rev-parse', 'HEAD')).toBe(tip);
    expect(git(f.source, 'rev-list', '--count', 'HEAD')).toBe(
      git(f.remotePath, 'rev-list', '--count', 'HEAD'),
    );
    git(f.source, 'fsck', '--connectivity-only', '--no-dangling');
  });

  it('leaves the shared checkout alone without a user initiator', async () => {
    const f = await remoteFixture();
    await f.provisioner.recreateContainer(f.id, { forceRebuild: true });
    expect(f.build).toHaveBeenCalledOnce();
    expect(git(f.source, 'rev-parse', 'HEAD')).toBe(f.before);
  });

  it('leaves the shared checkout alone for a system-initiated rebuild', async () => {
    const f = await remoteFixture();
    await f.provisioner.recreateContainer(f.id, {
      forceRebuild: true,
      initiator: { kind: 'system', trigger: 'sandbox_wake' },
    });
    expect(f.build).toHaveBeenCalledOnce();
    expect(git(f.source, 'rev-parse', 'HEAD')).toBe(f.before);
  });

  it('runs Server-side Git only in its private repository', async () => {
    const calls: (readonly string[])[] = [];
    const f = await remoteFixture(false, (args) => calls.push(args));
    await f.provisioner.recreateContainer(f.id, manual);
    expect(git(f.source, 'rev-parse', 'HEAD')).toBe(f.after);
    const fetches = calls.filter((args) => args.includes('fetch'));
    expect(fetches.length).toBeGreaterThan(0);
    for (const args of fetches) {
      expect(args.some((arg) => arg.startsWith('--git-dir='))).toBe(true);
      expect(args.some((arg) => arg.includes(f.source))).toBe(false);
    }
  });

  it('checks warnings from the fetched commit before changing the checkout', async () => {
    const f = await remoteFixture();
    writeFileSync(join(f.remotePath, '.devcontainer/devcontainer.json'), '{"remoteUser":"root"}');
    git(f.remotePath, 'commit', '-am', 'Requires root warning');
    await expect(f.provisioner.recreateContainer(f.id, manual)).rejects.toMatchObject({
      name: 'ProvisioningWarning',
    });
    expect(git(f.source, 'rev-parse', 'HEAD')).toBe(f.before);
    expect(f.build).not.toHaveBeenCalled();
  });

  it.each(['--assume-unchanged', '--skip-worktree'])(
    'rejects a checkout whose index hides edits with %s',
    async (flag) => {
      const f = await remoteFixture();
      git(f.source, 'update-index', flag, 'input');
      writeFileSync(join(f.source, 'input'), 'hidden edit');
      await expect(f.provisioner.recreateContainer(f.id, manual)).rejects.toThrow(
        'Disable skip-worktree and assume-unchanged',
      );
      expect(git(f.source, 'rev-parse', 'HEAD')).toBe(f.before);
      expect(readFileSync(join(f.source, 'input'), 'utf8')).toBe('hidden edit');
    },
  );

  it('rejects remote submodule changes it cannot synchronize', async () => {
    const f = await remoteFixture();
    git(f.remotePath, 'update-index', '--add', '--cacheinfo', `160000,${f.before},submodule`);
    git(f.remotePath, 'commit', '-m', 'Add a submodule');
    await expect(f.provisioner.recreateContainer(f.id, manual)).rejects.toThrow(
      'remote commit changes submodules',
    );
    expect(git(f.source, 'rev-parse', 'HEAD')).toBe(f.before);
    expect(f.build).not.toHaveBeenCalled();
  });

  it('builds the existing checkout for a project without a remote', async () => {
    const f = await fixture(false, 'local');
    git(f.source, 'init', '-b', 'main');
    git(f.source, 'add', '.');
    git(f.source, 'commit', '-m', 'Initial project');
    const before = git(f.source, 'rev-parse', 'HEAD');

    await f.provisioner.recreateContainer(f.id, manual);
    expect(f.build).toHaveBeenCalledOnce();
    expect(git(f.source, 'rev-parse', 'HEAD')).toBe(before);
  });

  it.each([
    ['unavailable remote', 'Could not update the project checkout'],
    ['local edits', 'uncommitted changes'],
    ['divergent branch', 'commits outside the remote default branch'],
  ])('keeps the active sandbox and local checkout on %s', async (failure, message) => {
    const f = await remoteFixture();
    if (failure === 'unavailable remote') rmSync(f.remotePath, { recursive: true });
    if (failure === 'local edits') writeFileSync(join(f.source, 'input'), 'local edit');
    if (failure === 'divergent branch')
      git(f.source, 'commit', '--allow-empty', '-m', 'Local commit');
    const originalHead = git(f.source, 'rev-parse', 'HEAD');
    const original = readFileSync(join(f.source, 'input'), 'utf8');

    await expect(f.provisioner.recreateContainer(f.id, manual)).rejects.toThrow(message);
    expect((await ctx.store.getProject(f.id))?.provisionWarning).toContain(message);
    expect(git(f.source, 'rev-parse', 'HEAD')).toBe(originalHead);
    expect(readFileSync(join(f.source, 'input'), 'utf8')).toBe(original);
    expect(f.build).not.toHaveBeenCalled();
    expect(f.docker.calls.some((call) => call.method === 'stopContainer')).toBe(false);
  });
});
