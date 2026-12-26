import { afterEach, describe, expect, it, vi } from 'vitest';
import { DockerError } from './docker.js';
import {
  sandboxIsRunning,
  containerGitArgs,
  createSandboxGit,
  createSleepingSessionGit,
  withSleepingSessionGit,
  SandboxUnavailableError,
  type SandboxExec,
} from './sandbox-git.js';

/** Records every exec and answers with a canned result, or throws one shaped like
 *  `execFile`'s rejection (a non-zero exit carrying stdout/stderr). */
function fakeExec(result: { stdout?: string; stderr?: string } | Error): {
  exec: SandboxExec;
  calls: { command: string; args: string[]; env: NodeJS.ProcessEnv }[];
} {
  const calls: { command: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
  const exec: SandboxExec = async (command, args, options) => {
    calls.push({ command, args: [...args], env: options.env });
    if (result instanceof Error) throw result;
    return { stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  };
  return { exec, calls };
}

afterEach(() => vi.useRealTimers());

/** Lets a released query container's idle window run out. */
async function expireIdleQueries(): Promise<void> {
  await vi.advanceTimersByTimeAsync(60_000);
}

function queryDocker() {
  return {
    inspectContainer: vi.fn(async (name: string) => ({
      id: name,
      running: name !== 'parent',
      imageId: 'sha256:pinned',
      runtime: 'runsc-project',
      memoryBytes: 6 * 1024 ** 3,
    })),
    createContainer: vi.fn(async (spec: import('./docker.js').ContainerSpec) => ({
      id: spec.name,
      warnings: [],
    })),
    startContainer: vi.fn(async () => undefined),
    removeContainer: vi.fn(async () => undefined),
  };
}

it('uses one protected query container for an entire metadata operation and bounds commands', async () => {
  vi.useFakeTimers();
  const docker = queryDocker();
  const exec = vi.fn<SandboxExec>(async () => ({ stdout: 'main', stderr: '' }));
  const options = {
    docker,
    templateContainer: 'parent',
    projectId: 'p',
    hostRoot: '/data/p',
    exec,
  };
  expect(
    await withSleepingSessionGit(options, async (git) =>
      Promise.all([
        git(['-C', '/data/p', 'show-ref']),
        git(['-C', '/data/p', 'rev-parse', 'HEAD']),
      ]),
    ),
  ).toEqual(['main', 'main']);
  expect(docker.createContainer).toHaveBeenCalledOnce();
  expect(docker.startContainer).toHaveBeenCalledOnce();
  expect(docker.createContainer).toHaveBeenCalledWith(
    expect.objectContaining({
      runtime: 'runsc-project',
      memoryBytes: 6 * 1024 ** 3,
      network: 'none',
      readOnlyRootfs: true,
      binds: ['/data/p:/work:ro'],
      capDrop: ['ALL'],
      securityOpt: ['no-new-privileges=true'],
      // Bounded, so a container a crashed Server left behind stops by itself.
      command: ['900'],
    }),
  );
  for (const call of exec.mock.calls) {
    expect(call[1]).toContain('--no-optional-locks');
    expect(call[2]).toMatchObject({ timeout: 10_000 });
  }
  expect(docker.removeContainer).not.toHaveBeenCalled();
  await expireIdleQueries();
  expect(docker.removeContainer).toHaveBeenCalledOnce();
});

it('reuses one query container per project across reads and removes it once idle', async () => {
  vi.useFakeTimers();
  const docker = queryDocker();
  const exec = vi.fn<SandboxExec>(async () => ({ stdout: 'main', stderr: '' }));
  const options = {
    docker,
    templateContainer: 'parent',
    projectId: 'p',
    hostRoot: '/data/p',
    exec,
  };
  // Concurrent callers share a single creation.
  await Promise.all([
    createSleepingSessionGit(options)(['status']),
    createSleepingSessionGit(options)(['log']),
    withSleepingSessionGit(options, (git) => git(['diff'])),
  ]);
  await vi.advanceTimersByTimeAsync(59_000);
  await createSleepingSessionGit(options)(['rev-parse', 'HEAD']);
  expect(docker.createContainer).toHaveBeenCalledOnce();
  const [{ name }] = docker.createContainer.mock.calls[0]!;
  expect(new Set(exec.mock.calls.map(([, args]) => args[3]))).toEqual(new Set([name]));
  // The idle window restarts with each read.
  await vi.advanceTimersByTimeAsync(59_000);
  expect(docker.removeContainer).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(docker.removeContainer).toHaveBeenCalledExactlyOnceWith(name);
  await createSleepingSessionGit(options)(['status']);
  expect(docker.createContainer).toHaveBeenCalledTimes(2);
  // Another project never shares it.
  await createSleepingSessionGit({ ...options, projectId: 'q', hostRoot: '/data/q' })(['status']);
  expect(docker.createContainer).toHaveBeenCalledTimes(3);
});

it('never reuses a query container after an image change, past its age, or once it is gone', async () => {
  vi.useFakeTimers();
  const docker = queryDocker();
  let image = 'sha256:pinned';
  docker.inspectContainer.mockImplementation(async (name: string) => ({
    id: name,
    running: name !== 'parent' && name !== gone,
    imageId: image,
    runtime: 'runsc-project',
    memoryBytes: 6 * 1024 ** 3,
  }));
  let gone = '';
  const exec = vi.fn<SandboxExec>(async (_command, args) => {
    if (args[3] === gone) throw new Error('No such container');
    return { stdout: 'main', stderr: '' };
  });
  const git = createSleepingSessionGit({
    docker,
    templateContainer: 'parent',
    projectId: 'p',
    hostRoot: '/data/p',
    exec,
  });
  const names = () => docker.createContainer.mock.calls.map(([spec]) => spec.name);
  await git(['status']);
  image = 'sha256:next';
  await git(['status']);
  expect(docker.createContainer.mock.calls.map(([spec]) => spec.image)).toEqual([
    'sha256:pinned',
    'sha256:next',
  ]);
  // The outdated one goes as soon as its last read is done.
  expect(docker.removeContainer).toHaveBeenCalledExactlyOnceWith(names()[0]);

  // Kept busy, it is still replaced once it is five minutes old.
  for (let minute = 0; minute < 6; minute += 1) {
    await vi.advanceTimersByTimeAsync(59_000);
    await git(['status']);
  }
  expect(names()).toHaveLength(3);

  // One that stopped outside the Server is replaced before the next read.
  gone = names()[2]!;
  await git(['status']);
  expect(docker.removeContainer).toHaveBeenCalledWith(gone);
  expect(names()).toHaveLength(4);

  // One that dies during a read fails that read and is not handed out again.
  exec.mockImplementationOnce(async (_command, args) => {
    gone = args[3]!;
    throw new Error('No such container');
  });
  await expect(git(['status'])).rejects.toBeInstanceOf(SandboxUnavailableError);
  expect(docker.removeContainer).toHaveBeenCalledWith(gone);

  // So is one whose command ran into the timeout.
  await git(['status']);
  const wedged = names().at(-1)!;
  exec.mockRejectedValueOnce(Object.assign(new Error('timed out'), { killed: true }));
  await expect(git(['status'])).rejects.toThrow('timed out');
  expect(docker.removeContainer).toHaveBeenCalledWith(wedged);
  await git(['status']);
  expect(names().at(-1)).not.toBe(wedged);
});

it('keeps a query container until sibling commands of a failed read settle', async () => {
  vi.useFakeTimers();
  const docker = queryDocker();
  const failure = new Error('Git failed');
  let release!: (value: { stdout: string; stderr: string }) => void;
  const exec: SandboxExec = async (_command, args) => {
    if (args.includes('fail')) throw failure;
    return new Promise((done) => {
      release = done;
    });
  };
  const result = withSleepingSessionGit(
    { docker, templateContainer: 'parent', projectId: 'p', hostRoot: '/data/p', exec },
    async (git) => Promise.all([git(['fail']), git(['slow'])]),
  );
  const caught = result.catch((error: unknown) => error);
  // Early rejection must not let the idle window run under another running command.
  await expireIdleQueries();
  expect(docker.removeContainer).not.toHaveBeenCalled();
  release({ stdout: '', stderr: '' });
  expect(await caught).toBe(failure);
  expect(docker.removeContainer).not.toHaveBeenCalled();
  await expireIdleQueries();
  expect(docker.removeContainer).toHaveBeenCalledOnce();
});

it('removes a query sandbox when starting it fails', async () => {
  const docker = queryDocker();
  docker.startContainer.mockRejectedValueOnce(new Error('start failed'));
  await expect(
    withSleepingSessionGit(
      { docker, templateContainer: 'parent', projectId: 'p', hostRoot: '/data/p' },
      async () => '',
    ),
  ).rejects.toThrow('start failed');
  expect(docker.removeContainer).toHaveBeenCalledOnce();
});

/** An `execFile` rejection: a non-zero exit with the process's own streams attached. */
function exitedNonZero(stderr: string): Error {
  return Object.assign(new Error('Command failed'), { stdout: '', stderr, code: 1 });
}

describe('containerGitArgs', () => {
  it('rewrites the paths git takes as arguments', () => {
    expect(
      containerGitArgs(
        [
          '-C',
          '/clones/acme-app/.verity-sessions/agent-1',
          '--work-tree=/clones/acme-app',
          'status',
        ],
        '/clones/acme-app',
      ),
    ).toEqual(['-C', '/work/.verity-sessions/agent-1', '--work-tree=/work', 'status']);
  });

  it('maps the clone root itself, and honours a non-default container root', () => {
    expect(containerGitArgs(['-C', '/clones/acme-app', 'log'], '/clones/acme-app')).toEqual([
      '-C',
      '/work',
      'log',
    ]);
    expect(containerGitArgs(['-C', '/clones/acme-app', 'log'], '/clones/acme-app', '/src')).toEqual(
      ['-C', '/src', 'log'],
    );
  });

  // A branch name is text the session chose. Rewriting "anything that starts with the
  // clone path" would rewrite a branch named after it too — and that name ends up in
  // `update-ref`/`checkout`, where the difference is which ref gets deleted.
  it('leaves everything that is not a path argument byte-for-byte', () => {
    expect(
      containerGitArgs(
        [
          '-C',
          '/clones/acme-app',
          '-c',
          'core.hooksPath=/dev/null',
          'update-ref',
          '-d',
          'refs/heads//clones/acme-app/x',
          '--',
          '/clones/acme-app',
        ],
        '/clones/acme-app',
      ),
    ).toEqual([
      '-C',
      '/work',
      '-c',
      'core.hooksPath=/dev/null',
      'update-ref',
      '-d',
      'refs/heads//clones/acme-app/x',
      '--',
      '/clones/acme-app',
    ]);
  });

  // Not mounted in the container, so it would resolve to a different repository or to
  // nothing at all. Neither may be silently attempted.
  it('refuses a path outside the clone', () => {
    expect(() => containerGitArgs(['-C', '/etc', 'status'], '/clones/acme-app')).toThrow(
      /not under project root/,
    );
    expect(() =>
      containerGitArgs(['--work-tree=/clones/other-app', 'status'], '/clones/acme-app'),
    ).toThrow(/not under project root/);
  });

  it('refuses a -C with no path rather than dropping it', () => {
    expect(() => containerGitArgs(['-C'], '/clones/acme-app')).toThrow(/missing its path/);
  });
});

describe('createSandboxGit', () => {
  const opts = {
    containerName: 'verity-acme--app',
    hostRoot: '/clones/acme-app',
    inspect: () => Promise.resolve({ running: true }),
  };

  it('runs git in the container with no shell between, as the container user', async () => {
    const { exec, calls } = fakeExec({ stdout: 'main\n' });
    const git = createSandboxGit({ ...opts, exec });

    expect(
      await git(['-C', '/clones/acme-app', 'symbolic-ref', '--quiet', '--short', 'HEAD']),
    ).toBe('main\n');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.command).toBe('docker');
    expect(calls[0]?.args).toEqual([
      'exec',
      '-w',
      '/work',
      'verity-acme--app',
      'git',
      '-C',
      '/work',
      'symbolic-ref',
      '--quiet',
      '--short',
      'HEAD',
    ]);
    // A shell would re-parse every argument, which is how a branch name becomes a
    // command; `--user` would run the merge as someone other than the session, leaving
    // files the agent cannot write.
    expect(calls[0]?.args).not.toContain('-lc');
    expect(calls[0]?.args).not.toContain('--user');
  });

  it('points the CLI at the configured daemon', async () => {
    const { exec, calls } = fakeExec({ stdout: '' });
    const git = createSandboxGit({
      ...opts,
      exec,
      dockerBaseUrl: 'unix:///var/run/docker.sock:/v1.41',
    });

    await git(['-C', '/clones/acme-app', 'status']);
    expect(calls[0]?.env['DOCKER_HOST']).toBe('unix:///var/run/docker.sock');
  });

  // The merge path reads a non-zero exit as a repository fact (`merge-base
  // --is-ancestor` failing means there IS something to merge). Wrapping it would turn
  // every such probe into an unexpected failure.
  it('lets a non-zero git exit through unchanged', async () => {
    const failure = exitedNonZero('fatal: not a valid object name\n');
    const { exec } = fakeExec(failure);
    const git = createSandboxGit({ ...opts, exec });

    await expect(git(['-C', '/clones/acme-app', 'rev-parse', 'nope'])).rejects.toBe(failure);
  });

  // ... unless docker itself could not run the command: a stopped project must not be
  // reported to the operator as a conflict or a detached base. Which of the two failed
  // is settled with the daemon.
  it('reports a sandbox the daemon says is not there as such', async () => {
    for (const inspect of [
      () => Promise.resolve({ running: false }),
      () =>
        Promise.reject(new DockerError({ kind: 'container_not_found', id: 'verity-acme--app' })),
      () => Promise.reject(new DockerError({ kind: 'network', cause: new Error('ECONNREFUSED') })),
    ]) {
      const { exec } = fakeExec(exitedNonZero('fatal: not a git repository\n'));
      const error = await createSandboxGit({ ...opts, exec, inspect })([
        '-C',
        '/clones/acme-app',
        'status',
      ])
        .then(() => undefined)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(SandboxUnavailableError);
      expect((error as SandboxUnavailableError).containerName).toBe('verity-acme--app');
      // The original failure is kept for the log; the message the route maps on is not
      // the daemon's text.
      expect((error as SandboxUnavailableError).cause).toBeDefined();
    }
  });

  // `docker exec` forwards the container process's exit status AND merges its stderr
  // into its own, so a merge driver, hook, or filter the REPOSITORY names can print
  // whatever it likes. If that text decided the classification, a repository could
  // label its own failure "the sandbox is gone" — the one answer that means the merge
  // never ran, and therefore the one that skips the rollback of a half-done merge.
  it('does not let the failed command talk its way into being a sandbox failure', async () => {
    for (const stderr of [
      'Error response from daemon: Container 1a2b is not running\n',
      'Error: No such container: verity-acme--app\n',
      'Cannot connect to the Docker daemon at unix:///var/run/docker.sock.\n',
      'Error response from daemon: Container 1a2b is restarting\n',
    ]) {
      const failure = exitedNonZero(stderr);
      const { exec } = fakeExec(failure);

      await expect(
        createSandboxGit({ ...opts, exec })(['-C', '/clones/acme-app', 'merge', 'feat/x']),
        stderr,
      ).rejects.toBe(failure);
    }
  });

  // A probe that fails for any other reason has not established that the sandbox is
  // gone. Staying a git failure keeps the rollback, which is the safe way to be wrong.
  it('keeps a failure git-shaped when the daemon answers neither way', async () => {
    const failure = exitedNonZero('fatal: bad object\n');
    const { exec } = fakeExec(failure);
    const git = createSandboxGit({
      ...opts,
      exec,
      inspect: () => Promise.reject(new DockerError({ kind: 'other', status: 500, message: 'x' })),
    });

    await expect(git(['-C', '/clones/acme-app', 'rev-parse', 'nope'])).rejects.toBe(failure);
  });
});

it.each(['sleeping', 'absent'])(
  'queries %s sessions in a disposable read-only container',
  async () => {
    vi.useFakeTimers();
    const docker = {
      inspectContainer: vi.fn(async () => ({
        id: 'parent',
        running: false,
        imageId: 'sha256:pinned',
      })),
      createContainer: vi.fn(async (spec: import('./docker.js').ContainerSpec) => {
        void spec;
        return {
          id: 'query',
          warnings: [],
        };
      }),
      startContainer: vi.fn(async () => undefined),
      removeContainer: vi.fn(async () => undefined),
    };
    const { exec, calls } = fakeExec({ stdout: 'refs/heads/main' });
    const git = createSleepingSessionGit({
      docker,
      templateContainer: 'parent',
      projectId: 'project',
      hostRoot: '/data/private',
      dockerBaseUrl: 'http://docker',
      exec,
    });
    expect(await git(['-C', '/data/private', 'show-ref'])).toBe('refs/heads/main');
    expect(docker.createContainer).toHaveBeenCalledWith(
      expect.objectContaining({
        image: 'sha256:pinned',
        binds: ['/data/private:/work:ro'],
        network: 'none',
        readOnlyRootfs: true,
        entrypoint: ['sleep'],
      }),
    );
    expect(calls[0]!.args).toContain('--no-optional-locks');
    expect(docker.startContainer).not.toHaveBeenCalledWith('parent');
    await expireIdleQueries();
    expect(docker.removeContainer).toHaveBeenCalledOnce();
  },
);

it('mounts sleeping session queries from the data volume in Compose deployments', async () => {
  const docker = {
    inspectContainer: vi.fn(async () => ({
      id: 'parent',
      running: false,
      imageId: 'sha256:pinned',
    })),
    createContainer: vi.fn(async (spec: import('./docker.js').ContainerSpec) => {
      void spec;
      return {
        id: 'query',
        warnings: [],
      };
    }),
    startContainer: vi.fn(async () => undefined),
    removeContainer: vi.fn(async () => undefined),
  };
  const { exec } = fakeExec({ stdout: 'main' });
  const git = createSleepingSessionGit({
    docker,
    templateContainer: 'parent',
    projectId: 'project',
    hostRoot: '/srv/verity/session-clones/one',
    dataVolume: { name: 'verity-data', root: '/srv/verity' },
    exec,
  });
  expect(await git(['-C', '/srv/verity/session-clones/one', 'show-ref'])).toBe('main');
  expect(docker.createContainer.mock.calls[0]![0]).toMatchObject({
    volumeMounts: [
      { volume: 'verity-data', subpath: 'session-clones/one', target: '/work', readOnly: true },
    ],
  });
  expect(docker.createContainer.mock.calls[0]![0]).not.toHaveProperty('binds');
  await expect(
    createSleepingSessionGit({
      docker,
      templateContainer: 'parent',
      projectId: 'project',
      hostRoot: '/srv/foreign',
      dataVolume: { name: 'verity-data', root: '/srv/verity' },
      exec,
    })([]),
  ).rejects.toThrow('Metadata checkout escapes data volume');
  expect(docker.createContainer).toHaveBeenCalledOnce();
});

it('keeps maintenance writes and fetch networking opt-in, including a retired template', async () => {
  const docker = queryDocker();
  docker.inspectContainer.mockRejectedValueOnce(
    new DockerError({ kind: 'container_not_found', id: 'parent' }),
  );
  const exec = vi.fn<SandboxExec>(async () => ({ stdout: 'saved', stderr: '' }));
  await withSleepingSessionGit(
    {
      docker,
      templateContainer: 'parent',
      projectId: 'p',
      hostRoot: '/data/p',
      exec,
      maintenance: {
        attachment: { network: 'verity-proj-p', extraHosts: ['github.com:140.82.121.3'] },
        fallback: {
          imageId: 'sha256:current',
          runtime: 'runsc-project',
          memoryBytes: 512 * 1024 ** 2,
          nanoCpus: 1_000_000_000,
          pidsLimit: 128,
        },
      },
    },
    (git) => git(['-C', '/data/p', 'fetch', 'origin']),
  );
  const spec = docker.createContainer.mock.calls[0]![0];
  expect(spec).toMatchObject({
    command: ['120'],
    labels: expect.objectContaining({ 'verity.component': 'storage-maintenance' }),
    image: 'sha256:current',
    binds: ['/data/p:/work:rw'],
    readOnlyRootfs: true,
    runtime: 'runsc-project',
  });
  // Undefined would mean Docker's default bridge, which the local network guard does not cover.
  expect(spec.network).toBe('verity-proj-p');
  expect(spec.extraHosts).toEqual(['github.com:140.82.121.3']);
  expect(exec.mock.calls[0]![1]).toContain('core.hooksPath=/dev/null');
  expect(docker.removeContainer).toHaveBeenCalledOnce();
});

it('queries branches read-only using current sandbox policy after template retirement', async () => {
  const docker = queryDocker();
  docker.inspectContainer.mockRejectedValue(
    new DockerError({ kind: 'container_not_found', id: 'parent' }),
  );
  expect(await sandboxIsRunning(() => docker.inspectContainer('parent'))).toBe(false);
  const exec = vi.fn<SandboxExec>(async () => ({ stdout: 'main', stderr: '' }));
  await withSleepingSessionGit(
    {
      docker,
      templateContainer: 'parent',
      projectId: 'p',
      hostRoot: '/data/p',
      exec,
      fallback: {
        imageId: 'sha256:current',
        runtime: 'runsc-project',
        memoryBytes: 512 * 1024 ** 2,
        nanoCpus: 1_000_000_000,
        pidsLimit: 128,
      },
    },
    (git) => git(['-C', '/data/p', 'for-each-ref']),
  );
  expect(docker.createContainer.mock.calls[0]![0]).toMatchObject({
    image: 'sha256:current',
    binds: ['/data/p:/work:ro'],
    network: 'none',
    readOnlyRootfs: true,
    runtime: 'runsc-project',
  });
  expect(exec.mock.calls[0]![1]).not.toContain('core.hooksPath=/dev/null');
  docker.inspectContainer.mockRejectedValueOnce(
    new DockerError({ kind: 'network', cause: new Error('offline') }),
  );
  await expect(sandboxIsRunning(() => docker.inspectContainer('parent'))).rejects.toThrow();
});
