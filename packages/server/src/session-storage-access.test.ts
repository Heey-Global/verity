import type { ProjectRecord } from '@verity/store';
import * as sandbox from './sandbox-git.js';
import { describe, expect, it, vi } from 'vitest';
import { sessionStorageAccess } from './session-storage-access.js';

type Deps = Parameters<typeof sessionStorageAccess>[0];

function access(overrides: Partial<Deps> = {}) {
  const withStorageProjectMutation = vi.fn(async <T>(_id: string, run: () => Promise<T>) => run());
  const withSessionStorageMutation = vi.fn(async <T>(_id: string, run: () => Promise<T>) => run());
  const deps = {
    store: {
      getProject: async () => ({ id: 'p', state: 'active' }),
      listPublicPreviewShares: async () => [],
    },
    docker: {},
    provisioner: { withProjectExclusiveMutation: vi.fn() },
    withStorageProjectMutation,
    devServers: () => undefined,
    localPreviews: {
      list: () => [],
      listProject: () => [{}],
      withSessionStorageMutation,
    },
    preparedWorktreeImages: new Map(),
    defaultProjectImage: 'project:stable',
    maintenanceImages: undefined,
    projectTokenMint: async () => undefined,
    hostCloneRoot: '/clones',
    dockerBaseUrl: 'http://docker',
    dataVolume: undefined,
    dataVolumeRoot: undefined,
    ...overrides,
  } as unknown as Deps;
  return {
    storage: sessionStorageAccess(deps),
    withStorageProjectMutation,
    withSessionStorageMutation,
    deps,
  };
}

// The project storage mutation refuses while any session of the project has a
// preview, and the provisioner barrier while any has a turn. A session's own
// collection must use neither, or a busy project is never collected.
describe('session-scoped storage mutation', () => {
  it('fences only the collected session in a running project', async () => {
    const { storage, withStorageProjectMutation, withSessionStorageMutation, deps } = access();
    const operation = vi.fn(async () => {});
    await storage.mutateSession!('p', 's2', operation);
    expect(operation).toHaveBeenCalledOnce();
    expect(withSessionStorageMutation).toHaveBeenCalledWith('s2', expect.any(Function));
    expect(withStorageProjectMutation).not.toHaveBeenCalled();
    expect(deps.provisioner.withProjectExclusiveMutation).not.toHaveBeenCalled();
  });
  it('refuses for a share serving this session and for a sleeping project', async () => {
    const shared = access({
      store: {
        getProject: async () => ({ id: 'p', state: 'active' }),
        listPublicPreviewShares: async () => [{ state: 'active', sessionId: 's2' }],
      } as unknown as Deps['store'],
    });
    await expect(shared.storage.mutateSession!('p', 's2', async () => {})).rejects.toThrow(
      'Public preview is active',
    );
    const sleeping = access({
      store: {
        getProject: async () => ({ id: 'p', state: 'sleeping' }),
        listPublicPreviewShares: async () => [],
      } as unknown as Deps['store'],
    });
    await expect(sleeping.storage.mutateSession!('p', 's2', async () => {})).rejects.toThrow(
      'not running',
    );
  });
  // A dev-server share names no session; its server's preview session decides.
  it('resolves dev-server shares to the session they preview', async () => {
    const shares = [{ state: 'active', sessionId: null, devServerId: 'web' }];
    const store = (previewSessionId: string | null) =>
      ({
        getProject: async () => ({ id: 'p', state: 'active' }),
        listPublicPreviewShares: async () => shares,
        listDevServers: async () => [{ id: 'web', previewSessionId }],
      }) as unknown as Deps['store'];
    const operation = vi.fn(async () => {});
    await access({ store: store('s1') }).storage.mutateSession!('p', 's2', operation);
    expect(operation).toHaveBeenCalledOnce();
    await expect(
      access({ store: store('s2') }).storage.mutateSession!('p', 's2', operation),
    ).rejects.toThrow('Public preview is active');
  });
});

// The project storage fence refused while any public share existed, so one
// (offline) link held every worktree of a sleeping project.
describe('project storage mutation', () => {
  it('scopes the preview fence to the collected session', async () => {
    const provisioner = {
      withProjectExclusiveMutation: vi.fn(async (_id: string, run: () => Promise<void>) => run()),
    };
    const { storage, withStorageProjectMutation } = access({
      store: {
        getProject: async () => ({ id: 'p', state: 'active' }),
        listPublicPreviewShares: async () => [{ state: 'active', sessionId: 'other' }],
      } as unknown as Deps['store'],
      provisioner: provisioner as unknown as Deps['provisioner'],
      localPreviews: { list: () => [], listProject: () => [] },
    });
    const operation = vi.fn(async () => {});
    await storage.mutate('p', 's2', operation);
    expect(operation).toHaveBeenCalledOnce();
    expect(withStorageProjectMutation).toHaveBeenCalledWith('p', expect.any(Function), {
      sessionId: 's2',
    });
    await storage.mutate('p', undefined, operation);
    expect(withStorageProjectMutation).toHaveBeenLastCalledWith('p', expect.any(Function), {});
  });
  // Only `sleeping` used a maintenance image, so a failed project's worktrees
  // met container_not_found on every pass.
  it('uses a maintenance image for a failed project whose container is gone', async () => {
    const withImage = vi.fn(
      async (
        _image: string,
        run: (image: { id: string }, recheck: () => Promise<void>) => unknown,
      ) => run({ id: 'sha256:maint' }, async () => {}),
    );
    const prepared = new Map<string, string>();
    let seen: string | undefined;
    const { storage } = access({
      store: {
        getProject: async () => ({ id: 'p', state: 'failed', containerName: 'gone' }),
        listPublicPreviewShares: async () => [],
      } as unknown as Deps['store'],
      docker: {
        inspectContainer: async () => {
          const { DockerError } = await import('./docker.js');
          throw new DockerError({ kind: 'container_not_found', id: 'gone' });
        },
      } as unknown as Deps['docker'],
      provisioner: {
        withProjectExclusiveMutation: async (_id: string, run: () => Promise<void>) => run(),
      } as unknown as Deps['provisioner'],
      maintenanceImages: { withImage } as unknown as Deps['maintenanceImages'],
      preparedWorktreeImages: prepared,
    });
    await storage.mutate('p', 's2', async () => {
      seen = prepared.get('p');
    });
    expect(withImage).toHaveBeenCalledOnce();
    expect(seen).toBe('sha256:maint');
  });
});

describe.each([true, false])('retirement fetch (running=%s)', (running) => {
  const project = {
    id: 'p',
    containerName: 'parent',
    kind: 'github',
    cloneDir: 'repo',
  } as ProjectRecord;
  const fetchArgs = ['-C', '/clones/repo', 'fetch', '--prune', 'origin'];
  it.each([
    ['token', 'mint failure'],
    ['permission', 'fatal: Authentication failed for'],
    ['permission', 'fatal: unable to access repository: The requested URL returned error: 403'],
    ['network', 'fatal: unable to access repository: Could not resolve host: github.com'],
    ['timeout', 'fatal: timeout'],
    ['local-git', "error: cannot open '.git/FETCH_HEAD': Permission denied"],
    ['unknown', 'other output'],
  ] as const)('reports only a safe code for %s (%s)', async (code, detail) => {
    const sensitive = 'https://invalid.invalid/private';
    const exec = vi.fn(async () => {
      throw Object.assign(new Error(sensitive), {
        stderr: detail + ' ' + sensitive,
        killed: code === 'timeout',
        signal: code === 'timeout' ? 'SIGTERM' : null,
      });
    });
    const { createSandboxGit, withSleepingSessionGit } = sandbox;
    const active = vi
      .spyOn(sandbox, 'createSandboxGit')
      .mockImplementation((opts) => createSandboxGit({ ...opts, exec }));
    const sleeping = vi
      .spyOn(sandbox, 'withSleepingSessionGit')
      .mockImplementation((opts, run) => withSleepingSessionGit({ ...opts, exec }, run));
    const removeContainer = vi.fn();
    const { storage } = access({
      docker: {
        inspectContainer: async (name: string) => ({
          running: name === 'parent' ? running : true,
          imageId: 'image',
        }),
        createContainer: vi.fn(),
        startContainer: vi.fn(),
        removeContainer,
      } as unknown as Deps['docker'],
      projectTokenMint: async () => {
        if (code === 'token') throw new Error(sensitive);
        return 'dummy';
      },
    });
    try {
      await expect(storage.withGit(project, (git) => git(fetchArgs))).rejects.toMatchObject({
        message: `Retirement remote verification failed [${code}]; worktree retained`,
      });
      expect(exec).toHaveBeenCalledTimes(code === 'token' ? 0 : 1);
      if (code !== 'token')
        expect(exec).toHaveBeenCalledWith(
          'docker',
          expect.arrayContaining(['-C', '/work', 'fetch', '--prune', 'origin']),
          expect.anything(),
        );
      expect(removeContainer).toHaveBeenCalledTimes(running ? 0 : 1);
    } finally {
      active.mockRestore();
      sleeping.mockRestore();
    }
  });
});
