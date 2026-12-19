import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Backend } from '@verity/session';
import { type ProjectRecord } from '@verity/store';
import { describe, expect, it, vi } from 'vitest';
import type { AuditLog } from './audit-log.js';
import type { AuditRecorder } from './audit-recorder.js';
import {
  app,
  bus,
  cancelTurn,
  clearQueue,
  closeSession,
  conductor,
  ctx,
  dispatchTurn,
  isBusy,
} from './server-fixture.test-helper.js';
import { DeprovisionerImpl } from './deprovisioner.js';
import { createPendingProjectCleanup } from './pending-project-cleanup.js';
import { projectRelayContainerName } from './project-relay-identity.js';
import { fakeDocker } from './provisioner.test-helper.js';
import { projectNodeModulesVolumeName, sandboxPersonTag } from './sandbox-identity.js';
import { buildServer } from './server.js';
import { listedInProjectCollection } from './server-support.js';

describe('DELETE /projects/:id', () => {
  function fakeDeprovisioner() {
    return {
      deprovision: vi.fn(async (projectId: string): Promise<ProjectRecord> => ({
        id: projectId,
        name: 'Fixture project',
        owner: 'heey-global',
        repo: 'verity',
        containerName: 'dev-heey-global-verity',
        imageRef: null,
        state: 'absent',
        provisionError: null,
        provisionWarning: null,
        hiddenAt: null,
        latestReleaseTag: null,
        latestReleaseName: null,
        latestReleaseUrl: null,
        latestReleasePublishedAt: null,
        createdAt: new Date('2026-06-26T00:00:00.000Z'),
        updatedAt: new Date('2026-06-26T00:00:00.000Z'),
        stateChangedAt: new Date('2026-06-26T00:00:00.000Z'),
      })),
    };
  }

  /** Like the real one, it leaves the project `absent` behind. */
  function absentDeprovisioner() {
    const d = fakeDeprovisioner();
    d.deprovision.mockImplementation(async (projectId: string) => {
      const project = await ctx.store.updateProjectState(projectId, 'absent');
      if (project === undefined) throw new Error('missing fixture project');
      return project;
    });
    return d;
  }

  it('resumes permission and volume cleanup after deletion and restart', async () => {
    const id = 'p-durable-resource-cleanup';
    const root = await mkdtemp(join(tmpdir(), 'verity-project-cleanup-'));
    const runner = join(root, 'runners', id);
    const protectedDirectory = join(runner, 'private');
    const tag = sandboxPersonTag('cleanup-member');
    const personalRunner = join(root, 'runners', tag, id);
    const unrelated = join(root, 'runners', tag, 'other-project');
    const name = projectNodeModulesVolumeName(id);
    const volume = {
      name,
      labels: { 'verity.project-id': id },
      createdAt: new Date(0).toISOString(),
    };
    let volumes = [
      volume,
      {
        ...volume,
        name: `${name}--${tag}`,
        labels: { ...volume.labels, 'verity.sandbox-person': tag },
      },
      { ...volume, name: 'other-volume' },
    ];
    const abandonedHelper = {
      id: 'abandoned-project-cleanup',
      imageId: 'test',
      state: 'running',
      names: ['verity-query-8f72ff36-f077-4e88-83d2-c091b03f0def'],
      labels: {
        'verity.project-id': id,
        'verity.component': 'storage-maintenance',
        'verity.cleanup-kind': 'project-runner',
      },
    };
    const stoppedSandbox = {
      id: 'unstarted-project-sandbox',
      imageId: 'test',
      state: 'created',
      names: ['dev-cleanup'],
      labels: { 'verity.project-id': id },
    };
    const containerGeneration = 'old-generation';
    const oldRelay = {
      id: 'old-relay',
      imageId: 'test',
      state: 'running',
      names: [projectRelayContainerName({ projectId: id, containerGeneration })],
      labels: {
        'verity.project-id': id,
        'verity.component': 'project-broker-relay',
        'verity.container-generation': containerGeneration,
      },
    };
    const unrelatedRelay = {
      ...oldRelay,
      id: 'unrelated-relay',
      labels: { ...oldRelay.labels, 'verity.project-id': 'another-project' },
    };
    let signalVolumeRemoval: () => void = () => undefined;
    let resumeScan: () => void = () => undefined;
    const scanReachedVolume = new Promise<void>((resolve) => {
      signalVolumeRemoval = resolve;
    });
    const scanGate = new Promise<void>((resolve) => {
      resumeScan = resolve;
    });
    const removeContainer = vi.fn<(id: string) => Promise<void>>(async () => {});
    let busy = true;
    let staged = 0;
    const removeVolume = vi.fn(async (volumeName: string) => {
      if (busy) {
        signalVolumeRemoval();
        await scanGate;
        throw new Error('volume is in use');
      }
      volumes = volumes.filter((entry) => entry.name !== volumeName);
    });
    const { client: docker, calls } = fakeDocker({
      listContainers: async () =>
        [abandonedHelper, stoppedSandbox, oldRelay, unrelatedRelay].filter(
          (entry) => !removeContainer.mock.calls.some(([id]) => id === entry.id),
        ),
      removeContainer,
      listVolumes: async () => volumes,
      removeVolume,
      inspectContainer: async (container) => ({
        id: container,
        running: true,
        imageId: `sha256:${'a'.repeat(64)}`,
      }),
      waitContainer: async () => {
        await chmod(protectedDirectory, 0o700);
        await rm(protectedDirectory, { recursive: true });
        return 0;
      },
    });
    const warn = vi.fn();
    const options = {
      root,
      db: ctx.db,
      docker,
      warn,
      dataVolume: 'test-data',
      purgeProject: (projectId: string, createdAt: Date) =>
        ctx.store.purgeDeletedProject(projectId, createdAt),
    };
    const cleanup = createPendingProjectCleanup(options);
    const deprovisioner = new DeprovisionerImpl(
      ctx.store,
      ctx.db,
      docker,
      root,
      undefined,
      undefined,
      undefined,
      join(root, 'runners'),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async (project, tags) => {
        staged++;
        if (staged === 1) {
          expect(calls.some((call) => call.method === 'stopContainer')).toBe(false);
        }
        await cleanup.stage(project, tags);
      },
      cleanup.canRestore,
    );
    const a = buildServer({ eventStore: ctx.store, bus, conductor, deprovisioner });
    const pending = join(root, 'pending-project-cleanup', `${id}.json`);
    try {
      await ctx.store.upsertProject({
        id,
        owner: 'org',
        repo: 'durable-cleanup',
        containerName: 'dev-cleanup',
        state: 'active',
      });
      await mkdir(protectedDirectory, { recursive: true });
      await ctx.db
        .insertInto('users')
        .values({ id: 'cleanup-member', role: 'member', status: 'active' })
        .execute();
      await ctx.store.projectSandboxes.ensure(id, 'cleanup-member');
      await mkdir(personalRunner, { recursive: true });
      await mkdir(unrelated);
      await writeFile(join(protectedDirectory, 'runner-state'), 'fixture');
      await chmod(protectedDirectory, 0);
      const sessionId = 's-durable-cleanup';
      await ctx.store.createSession({
        sessionId,
        worktree: '/wt/cleanup',
        model: 'm',
        projectId: id,
      });
      const listSessions = ctx.store.listSessions.bind(ctx.store);
      const interrupted = vi.spyOn(ctx.store, 'listSessions').mockImplementation(async () => {
        if ((await ctx.store.getProject(id))?.hiddenAt) throw new Error('interrupted after hiding');
        return listSessions();
      });
      try {
        expect((await a.inject({ method: 'DELETE', url: `/projects/${id}` })).statusCode).toBe(500);
        expect(await ctx.store.getSession(sessionId)).toBeDefined();
      } finally {
        interrupted.mockRestore();
      }
      expect(await stat(runner)).toBeDefined();
      expect(removeVolume).not.toHaveBeenCalled();

      const readded = await a.inject({
        method: 'POST',
        url: '/projects',
        payload: { repo: 'org/durable-cleanup' },
      });
      expect(readded.statusCode).toBe(201);
      expect(readded.json<{ project: ProjectRecord }>().project.id).not.toBe(id);
      expect((await ctx.store.getProject(id))?.hiddenAt).toBeInstanceOf(Date);

      const scan = cleanup.scan();
      try {
        await Promise.race([scanReachedVolume, scan]);
        const competingWorker = createPendingProjectCleanup(options);
        await competingWorker.scan();
        expect(removeVolume).toHaveBeenCalledTimes(1);
        const unavailable = vi
          .spyOn(ctx.store, 'listSessions')
          .mockRejectedValueOnce(new Error('session store unavailable'));
        try {
          expect((await a.inject({ method: 'DELETE', url: `/projects/${id}` })).statusCode).toBe(
            500,
          );
          expect(staged).toBe(1);
        } finally {
          unavailable.mockRestore();
        }
      } finally {
        resumeScan();
        await scan;
      }
      expect(removeContainer).toHaveBeenCalledWith(oldRelay.id);
      expect(removeContainer).not.toHaveBeenCalledWith(unrelatedRelay.id);
      expect(removeContainer).toHaveBeenCalledWith(abandonedHelper.id);
      expect(removeContainer).toHaveBeenCalledWith(stoppedSandbox.id);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          failures: 1,
          reason: expect.stringContaining('Volume could not be removed'),
        }),
        expect.any(String),
      );
      expect(await readFile(pending, 'utf8')).toContain('"failures":1');
      expect(calls.filter((call) => call.method === 'createContainer')).toEqual(
        process.getuid?.() === 0
          ? []
          : [
              expect.objectContaining({
                payload: expect.objectContaining({
                  network: 'none',
                  capAdd: ['DAC_OVERRIDE', 'FOWNER'],
                  volumeMounts: [
                    { volume: 'test-data', subpath: `runners/${id}`, target: '/runner' },
                  ],
                }),
              }),
            ],
      );
      await expect(stat(runner)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(stat(personalRunner)).rejects.toMatchObject({ code: 'ENOENT' });

      busy = false;
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
      try {
        const restarted = createPendingProjectCleanup(options);
        await restarted.scan();
        expect(await readFile(pending, 'utf8')).toContain('"resourcesRemoved":true');
        expect(await cleanup.canRestore(id, null)).toBe(false);
        expect((await a.inject({ method: 'DELETE', url: `/projects/${id}` })).statusCode).toBe(200);
        expect(await ctx.store.getSession(sessionId)).toBeUndefined();
        expect(staged).toBe(1);
        await restarted.scan();
        await expect(stat(pending)).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        clock.mockRestore();
      }
      expect(await stat(unrelated)).toBeDefined();
      expect(volumes.map((entry) => entry.name)).toEqual(['other-volume']);
    } finally {
      await a.close();
      await chmod(protectedDirectory, 0o700).catch(() => undefined);
      await rm(root, { recursive: true, force: true });
    }
  });

  // The worker hands leftover sessions back to the delete route. For a project
  // that is already hidden the route only reaps sessions: it neither hides the
  // project again (which would restart the worker's clocks) nor deprovisions,
  // audits or touches the cleanup record.
  it('reaps sessions a delete left behind through the route without re-deleting', async () => {
    const id = 'p-reaped-later';
    const root = await mkdtemp(join(tmpdir(), 'verity-project-reap-'));
    const { client: docker } = fakeDocker({
      listContainers: async () => [],
      listVolumes: async () => [],
      removeVolume: async () => undefined,
    });
    const cleanup = createPendingProjectCleanup({
      root,
      db: ctx.db,
      docker,
      warn: vi.fn(),
      purgeProject: (projectId, createdAt) => ctx.store.purgeDeletedProject(projectId, createdAt),
    });
    const d = absentDeprovisioner();
    const projectDeleted = vi.fn(async () => undefined);
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      deprovisioner: d,
      projectCleanup: cleanup,
      audit: { recorder: { projectDeleted } as unknown as AuditRecorder, log: {} as AuditLog },
    });
    try {
      await ctx.store.upsertProject({
        id,
        owner: 'org',
        repo: 'reaped-later',
        containerName: 'dev-reaped-later',
        state: 'absent',
      });
      await ctx.store.createSession({
        sessionId: 's-left-behind',
        worktree: '/wt/left-behind',
        model: 'm',
        projectId: id,
      });
      await ctx.store.hideProject(id);
      const hiddenAt = new Date(Date.now() - 3_600_000);
      await ctx.db
        .updateTable('projects')
        .set({ hidden_at: hiddenAt.toISOString() })
        .where('id', '=', id)
        .execute();
      const hide = vi.spyOn(ctx.store, 'hideProject');

      await cleanup.scan();

      expect(await ctx.store.getSession('s-left-behind')).toBeUndefined();
      expect(await ctx.store.getProject(id)).toBeUndefined();
      expect(hide).not.toHaveBeenCalled();
      expect(d.deprovision).not.toHaveBeenCalled();
      expect(projectDeleted).not.toHaveBeenCalled();
      hide.mockRestore();
    } finally {
      await a.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('allows deletion during queue failure and fences storage left by the fallback', async () => {
    const id = 'p-cleanup-queue-full';
    const root = await mkdtemp(join(tmpdir(), 'verity-project-cleanup-'));
    const volume = {
      name: projectNodeModulesVolumeName(id),
      labels: { 'verity.project-id': id },
      createdAt: new Date(0).toISOString(),
    };
    const { client: docker } = fakeDocker({
      listVolumes: async () => [volume],
      removeVolume: async () => {
        throw new Error('volume is in use');
      },
    });
    const cleanup = createPendingProjectCleanup({
      root,
      db: ctx.db,
      docker,
      warn: vi.fn(),
      purgeProject: (projectId, createdAt) => ctx.store.purgeDeletedProject(projectId, createdAt),
    });
    const deprovisioner = new DeprovisionerImpl(
      ctx.store,
      ctx.db,
      docker,
      root,
      undefined,
      undefined,
      undefined,
      join(root, 'runners'),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async () => {
        throw new Error('ENOSPC');
      },
      cleanup.canRestore,
      cleanup.cleanWithoutRecord,
    );
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      deprovisioner,
      projectCleanup: cleanup,
    });
    try {
      await ctx.store.upsertProject({
        id,
        owner: 'org',
        repo: 'queue-full',
        containerName: 'dev-queue-full',
        state: 'active',
      });
      expect((await a.inject({ method: 'DELETE', url: `/projects/${id}` })).statusCode).toBe(200);
      const old = await ctx.store.getProject(id);
      expect(old?.hiddenAt).toBeInstanceOf(Date);
      expect(old?.provisionWarning).toContain('could not be fully removed or queued');
      const readded = await a.inject({
        method: 'POST',
        url: '/projects',
        payload: { repo: 'org/queue-full' },
      });
      expect(readded.statusCode).toBe(201);
      expect(readded.json<{ project: ProjectRecord }>().project.id).not.toBe(id);
    } finally {
      await a.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps restored Runner data and a volume without matching ownership', async () => {
    const id = 'p-cleanup-restored';
    const root = await mkdtemp(join(tmpdir(), 'verity-project-cleanup-'));
    const runner = join(root, 'runners', id);
    const volume = {
      name: projectNodeModulesVolumeName(id),
      labels: { 'verity.project-id': 'another-project' },
      createdAt: new Date(0).toISOString(),
    };
    const removeVolume = vi.fn(async () => {});
    const { client: docker } = fakeDocker({ listVolumes: async () => [volume], removeVolume });
    const cleanup = createPendingProjectCleanup({
      root,
      db: ctx.db,
      docker,
      warn: vi.fn(),
      purgeProject: (projectId, createdAt) => ctx.store.purgeDeletedProject(projectId, createdAt),
    });
    const pending = join(root, 'pending-project-cleanup', `${id}.json`);
    try {
      await ctx.store.upsertProject({
        id,
        owner: 'org',
        repo: 'restored',
        containerName: 'dev-restored',
        state: 'absent',
      });
      const project = await ctx.store.getProject(id);
      if (!project) throw new Error('missing fixture project');
      await cleanup.stage(project, []);
      await ctx.store.hideProject(id);
      await cleanup.scan();
      expect(await readFile(pending, 'utf8')).toContain('Volume ownership could not be confirmed');
      await ctx.db.updateTable('projects').set({ hidden_at: null }).where('id', '=', id).execute();
      await mkdir(runner, { recursive: true });

      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
      try {
        await cleanup.scan();
      } finally {
        clock.mockRestore();
      }
      expect(await stat(runner)).toBeDefined();
      expect(removeVolume).not.toHaveBeenCalled();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps new sessions when the project is restored during image cleanup', async () => {
    const id = 'p-restored-during-delete';
    const sessionId = 's-restored-during-delete';
    await ctx.store.upsertProject({
      id,
      owner: 'org',
      repo: 'restored-during-delete',
      containerName: 'dev-restored-during-delete',
      state: 'absent',
    });
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      onProjectHidden: async () => {
        await ctx.db
          .updateTable('projects')
          .set({ hidden_at: null })
          .where('id', '=', id)
          .execute();
        await ctx.store.createSession({
          sessionId,
          worktree: '/wt/restored',
          model: 'm',
          projectId: id,
        });
      },
    });
    try {
      expect((await a.inject({ method: 'DELETE', url: `/projects/${id}` })).statusCode).toBe(200);
      expect(await ctx.store.getSession(sessionId)).toBeDefined();
    } finally {
      await a.close();
    }
  });

  it.each([false, true])(
    'runs image cleanup only after hiding, without making cleanup failure undo deletion (%s)',
    async (fail) => {
      await ctx.store.upsertProject({
        id: 'p-image-delete',
        owner: 'org',
        repo: 'repo',
        containerName: 'dev-image-delete',
        state: 'active',
      });
      let hiddenAtCleanup: Date | null | undefined;
      const cleanup = vi.fn(async (id: string) => {
        hiddenAtCleanup = (await ctx.store.getProject(id))?.hiddenAt;
        if (fail) throw new Error('image busy');
      });
      const a = buildServer({
        eventStore: ctx.store,
        bus,
        conductor,
        deprovisioner: fakeDeprovisioner(),
        onProjectHidden: cleanup,
      });
      try {
        const res = await a.inject({ method: 'DELETE', url: '/projects/p-image-delete' });
        expect(res.statusCode).toBe(200);
        expect(cleanup).toHaveBeenCalledExactlyOnceWith('p-image-delete');
        expect(hiddenAtCleanup).toBeInstanceOf(Date);
        expect((await ctx.store.getProject('p-image-delete'))?.hiddenAt).toBeInstanceOf(Date);
      } finally {
        await a.close();
      }
    },
  );

  it('records the deletion in the audit trail before the image cleanup', async () => {
    await ctx.store.upsertProject({
      id: 'p-audit-delete',
      owner: 'org',
      repo: 'repo',
      containerName: 'dev-audit-delete',
      state: 'active',
    });
    const order: string[] = [];
    const projectDeleted = vi.fn(async () => void order.push('audit'));
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      deprovisioner: fakeDeprovisioner(),
      onProjectHidden: async () => void order.push('cleanup'),
      audit: {
        recorder: { projectDeleted } as unknown as AuditRecorder,
        log: {} as AuditLog,
      },
    });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/projects/p-audit-delete' });
      expect(res.statusCode).toBe(200);
      expect(projectDeleted).toHaveBeenCalledExactlyOnceWith({
        projectId: 'p-audit-delete',
        projectLabel: 'org/repo',
        initiator: { kind: 'user', userId: null },
      });
      expect(order).toEqual(['audit', 'cleanup']);
    } finally {
      await a.close();
    }
  });

  it('purges the container and removes the store row with what cascades from it', async () => {
    await ctx.store.upsertProject({
      id: 'p-delete',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createDevServer({ projectId: 'p-delete', name: 'Web' });
    const d = absentDeprovisioner();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, deprovisioner: d });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/projects/p-delete' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ projectId: 'p-delete' });
      expect(d.deprovision).toHaveBeenCalledWith('p-delete', { purge: true, deleting: true });
      // Without a cleanup queue nothing else is left to remove: the row goes now.
      expect(await ctx.store.getProject('p-delete')).toBeUndefined();
      expect(await ctx.store.listProjects({ includeHidden: true })).toHaveLength(0);
      const devServers = await ctx.db
        .selectFrom('dev_servers')
        .select('project_id')
        .where('project_id', '=', 'p-delete')
        .execute();
      expect(devServers).toHaveLength(0);
    } finally {
      await a.close();
    }
  });

  // The project's sessions used to outlive it: they stayed bound to the hidden
  // row, so `GET /sessions` kept returning them while `GET /projects` did not,
  // and the overview parked them under a permanent "Inactive project" group.
  it("deletes the project's own sessions and leaves every other session alone", async () => {
    await ctx.store.upsertProject({
      id: 'p-session-delete',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.upsertProject({
      id: 'p-session-keep',
      owner: 'heey-global',
      repo: 'other',
      containerName: 'dev-heey-global-other',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-doomed',
      worktree: '/wt/doomed',
      model: 'm',
      projectId: 'p-session-delete',
    });
    await ctx.store.createSession({
      sessionId: 's-neighbour',
      worktree: '/wt/neighbour',
      model: 'm',
      projectId: 'p-session-keep',
    });
    await ctx.store.createSession({ sessionId: 's-default', worktree: '/wt/default', model: 'm' });
    const d = fakeDeprovisioner();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, deprovisioner: d });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/projects/p-session-delete' });
      expect(res.statusCode).toBe(200);
      expect((await ctx.store.listSessions()).map((s) => s.sessionId).sort()).toEqual([
        's-default',
        's-neighbour',
      ]);
    } finally {
      await a.close();
    }
  });

  it('spends one transcript-purge budget across the whole project, not one per session', async () => {
    // The per-session bound multiplies: fifty sessions on a wedged data volume would be
    // fifty ten-second waits inside a single request, which is the stall the bound was
    // added to prevent. Both purges are still ATTEMPTED — what a used-up budget gives up
    // is the waiting, and the files it leaves are the startup sweep's to collect.
    await ctx.store.upsertProject({
      id: 'p-purge-budget',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    for (const sessionId of ['s-purge-a', 's-purge-b']) {
      await ctx.store.createSession({
        sessionId,
        worktree: `/wt/${sessionId}`,
        model: 'm',
        projectId: 'p-purge-budget',
      });
    }
    const purged: string[] = [];
    const purge = vi.fn((sessionId: string) => {
      purged.push(sessionId);
      return new Promise<void>(() => undefined);
    });
    const d = fakeDeprovisioner();
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      deprovisioner: d,
      purgeSessionArtifacts: purge,
    });
    isBusy.mockReturnValue(false);
    const startedAt = Date.now();
    try {
      const res = await a.inject({ method: 'DELETE', url: '/projects/p-purge-budget' });
      expect(res.statusCode).toBe(200);
      expect([...purged].sort()).toEqual(['s-purge-a', 's-purge-b']);
      expect(await ctx.store.listSessions()).toHaveLength(0);
      // One budget of 10 s, not two: the margin between the two readings is the whole
      // assertion, so this stays far away from both.
      expect(Date.now() - startedAt).toBeLessThan(16_000);
    } finally {
      await a.close();
    }
  }, 30_000);

  // `purge: true` deletes the clone root and every session worktree under it, so
  // a turn still in flight would be writing into a directory being removed. The
  // rows outlive the purge on purpose — see the failed-deprovision test below.
  it('stops the sessions before the purge removes their worktrees', async () => {
    await ctx.store.upsertProject({
      id: 'p-session-order',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-busy',
      worktree: '/wt/busy',
      model: 'm',
      projectId: 'p-session-order',
    });
    isBusy.mockImplementation((id) => id === 's-busy');
    const base = fakeDeprovisioner();
    let stoppedAtPurge: string[] | undefined;
    const d = {
      deprovision: vi.fn(async (projectId: string): Promise<ProjectRecord> => {
        stoppedAtPurge = closeSession.mock.calls.map(([sessionId]) => sessionId);
        return base.deprovision(projectId);
      }),
    };
    const a = buildServer({ eventStore: ctx.store, bus, conductor, deprovisioner: d });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/projects/p-session-order' });
      expect(res.statusCode).toBe(200);
      // A busy session is force-settled rather than refused: there is nothing
      // left to finish the turn against once the sandbox goes. Its backlog goes
      // first, so the cancelled turn's settle cannot drain a queued successor
      // into the worktree the purge is about to remove.
      expect(stoppedAtPurge).toEqual(['s-busy']);
      expect(clearQueue).toHaveBeenCalledWith('s-busy');
      expect(cancelTurn).toHaveBeenCalledWith('s-busy');
      expect(await ctx.store.listSessions()).toEqual([]);
    } finally {
      isBusy.mockImplementation(() => false);
      await a.close();
    }
  });

  // The rows are the transcripts. Destroying them before the deprovision is
  // known to have worked would burn the history for a delete that then failed
  // and stayed retryable — so the delete only quiesces first, and deletes once
  // the teardown is through.
  it('keeps the sessions when the deprovision fails, having only stopped them', async () => {
    await ctx.store.upsertProject({
      id: 'p-session-teardown-fail',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-survivor',
      worktree: '/wt/survivor',
      model: 'm',
      projectId: 'p-session-teardown-fail',
    });
    const d = {
      deprovision: vi.fn(async (): Promise<ProjectRecord> => {
        throw new Error('could not revoke the project credential');
      }),
    };
    const a = buildServer({ eventStore: ctx.store, bus, conductor, deprovisioner: d });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/projects/p-session-teardown-fail' });
      expect(res.statusCode).toBe(500);
      expect((await ctx.store.listSessions()).map((s) => s.sessionId)).toEqual(['s-survivor']);
      expect((await ctx.store.getProject('p-session-teardown-fail'))?.hiddenAt).toBeNull();
      // Quiesced all the same: the turn had to stop before the purge could run,
      // and the retry finishes the job.
      expect(closeSession).toHaveBeenCalledWith('s-survivor');
    } finally {
      await a.close();
      await ctx.store.deleteSession('s-survivor');
    }
  });

  // One wedged step must not silently skip the others: a session whose queue
  // cannot be cleared still has a running turn and an open backend. Its row then
  // stays — the transcript is the only durable trace of an agent nobody managed
  // to stop, and a stray session beats destroying that history.
  it('cancels and closes a session even when clearing its queue fails', async () => {
    await ctx.store.upsertProject({
      id: 'p-session-step-fail',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-wedged',
      worktree: '/wt/wedged',
      model: 'm',
      projectId: 'p-session-step-fail',
    });
    isBusy.mockImplementation((id) => id === 's-wedged');
    clearQueue.mockRejectedValue(new Error('queue store unavailable'));
    const d = fakeDeprovisioner();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, deprovisioner: d });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/projects/p-session-step-fail' });
      expect(res.statusCode).toBe(200);
      expect(cancelTurn).toHaveBeenCalledWith('s-wedged');
      expect(closeSession).toHaveBeenCalledWith('s-wedged');
      // Kept, deliberately: the queue could not be dropped, so the backlog may
      // still drain into a turn, and deleting the row would take the transcript
      // with it. The project itself is gone all the same.
      expect((await ctx.store.listSessions()).map((s) => s.sessionId)).toEqual(['s-wedged']);
      expect((await ctx.store.getProject('p-session-step-fail'))?.hiddenAt).toBeInstanceOf(Date);
    } finally {
      isBusy.mockImplementation(() => false);
      clearQueue.mockResolvedValue([]);
      await a.close();
    }
  });

  // A spawn that raced the deprovision lands after the first pass listed the
  // sessions; the pass after the hide catches it, and from then on the spawn
  // path refuses the hidden project.
  it('reaps a session that appeared while the project was being deprovisioned', async () => {
    await ctx.store.upsertProject({
      id: 'p-session-race',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    const base = fakeDeprovisioner();
    const d = {
      deprovision: vi.fn(async (projectId: string): Promise<ProjectRecord> => {
        await ctx.store.createSession({
          sessionId: 's-raced',
          worktree: '/wt/raced',
          model: 'm',
          projectId: 'p-session-race',
        });
        return base.deprovision(projectId);
      }),
    };
    const a = buildServer({ eventStore: ctx.store, bus, conductor, deprovisioner: d });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/projects/p-session-race' });
      expect(res.statusCode).toBe(200);
      expect(await ctx.store.listSessions()).toEqual([]);
    } finally {
      await a.close();
    }
  });

  // The window between the first quiesce pass and the purge is the dangerous
  // one: the project row is still visible and still `active`, so nothing in the
  // store would stop a turn from being dispatched into a worktree the purge is
  // about to remove.
  it('refuses a turn for one of its sessions while the teardown is running', async () => {
    await ctx.store.upsertProject({
      id: 'p-turn-race',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-turn-race',
      worktree: '/wt/turn-race',
      model: 'm',
      projectId: 'p-turn-race',
    });
    const base = fakeDeprovisioner();
    let turnDuringTeardown: { statusCode: number; body: unknown } | undefined;
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      deprovisioner: {
        deprovision: vi.fn(async (projectId: string): Promise<ProjectRecord> => {
          const res = await a.inject({
            method: 'POST',
            url: '/sessions/s-turn-race/turns',
            payload: { prompt: 'keep going' },
          });
          turnDuringTeardown = { statusCode: res.statusCode, body: res.json() };
          return base.deprovision(projectId);
        }),
      },
    });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/projects/p-turn-race' });
      expect(res.statusCode).toBe(200);
      expect(turnDuringTeardown).toEqual({
        statusCode: 409,
        body: { error: 'session is being deleted with its project' },
      });
      expect(dispatchTurn).not.toHaveBeenCalled();
      expect(await ctx.store.listSessions()).toEqual([]);
    } finally {
      await a.close();
    }
  });

  // An accepted plan is also a turn: it must respect the deletion fence.
  it('refuses plan implementation while the project teardown is running', async () => {
    await ctx.store.upsertProject({
      id: 'p-plan-race',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-plan-race',
      worktree: '/wt/plan-race',
      model: 'm',
      projectId: 'p-plan-race',
    });
    await ctx.store.setSessionPlanning('s-plan-race', 'active');
    await ctx.store.presentSessionPlan('s-plan-race', 'Delete fence plan');
    const base = fakeDeprovisioner();
    let turnDuringTeardown: { statusCode: number; body: unknown } | undefined;
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      deprovisioner: {
        deprovision: vi.fn(async (projectId: string): Promise<ProjectRecord> => {
          const res = await a.inject({
            method: 'POST',
            url: '/sessions/s-plan-race/planning',
            payload: { action: 'implement', planningRevision: 1 },
          });
          turnDuringTeardown = { statusCode: res.statusCode, body: res.json() };
          return base.deprovision(projectId);
        }),
      },
    });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/projects/p-plan-race' });
      expect(res.statusCode).toBe(200);
      expect(turnDuringTeardown).toEqual({
        statusCode: 409,
        body: { error: 'invalid request' },
      });
      expect(dispatchTurn).not.toHaveBeenCalled();
      expect(await ctx.store.listSessions()).toEqual([]);
    } finally {
      await a.close();
    }
  });

  // Same window, from the other side: `hiddenAt` is only set after the
  // deprovision, so a spawn admitted before it would build its worktree inside
  // the clone root being purged.
  it('refuses a spawn for the project while the teardown is running', async () => {
    await ctx.store.upsertProject({
      id: 'p-spawn-race',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    const base = fakeDeprovisioner();
    // The guard fires before the spawn reaches any of these; they exist only so
    // the route gets past its "multi-repo provisioning is not configured" 503.
    const p = {
      provision: vi.fn(async (projectId: string): Promise<ProjectRecord> => ({
        ...(await base.deprovision(projectId)),
        state: 'active',
      })),
    };
    let spawnDuringTeardown: { statusCode: number; body: unknown } | undefined;
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      provisioner: p,
      projectCloneRoot: '/data/dev',
      projectBackend: (_project: unknown, selected: Backend) => selected,
      deprovisioner: {
        deprovision: vi.fn(async (projectId: string): Promise<ProjectRecord> => {
          const res = await a.inject({
            method: 'POST',
            url: '/sessions',
            payload: { projectId: 'p-spawn-race' },
          });
          spawnDuringTeardown = { statusCode: res.statusCode, body: res.json() };
          return base.deprovision(projectId);
        }),
      },
    });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/projects/p-spawn-race' });
      expect(res.statusCode).toBe(200);
      expect(spawnDuringTeardown).toEqual({
        statusCode: 404,
        body: { error: 'project p-spawn-race is not in the fleet registry' },
      });
      expect(p.provision).not.toHaveBeenCalled();
      expect(await ctx.store.listSessions()).toEqual([]);
    } finally {
      await a.close();
    }
  });

  // The guard only turns NEW spawns away. One already past it is creating a
  // worktree inside the clone root `purge: true` is about to remove, and the
  // store lock that keeps its session row out covers the row, not the
  // filesystem — so the teardown waits for it.
  it('waits for a spawn admitted just before it', async () => {
    await ctx.store.upsertProject({
      id: 'p-spawn-wait',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    const order: string[] = [];
    let inWorktreeAdd: () => void = () => undefined;
    let releaseWorktreeAdd: () => void = () => undefined;
    const spawnParked = new Promise<void>((resolve) => {
      inWorktreeAdd = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseWorktreeAdd = resolve;
    });
    const projectWorktrees = {
      add: vi.fn(async () => {
        inWorktreeAdd();
        await gate;
        order.push('worktree-added');
        return '/data/dev/heey-global-verity/.verity-sessions/agent-waited';
      }),
      remove: vi.fn(async () => undefined),
    };
    const base = fakeDeprovisioner();
    const d = {
      deprovision: vi.fn(async (projectId: string): Promise<ProjectRecord> => {
        order.push('deprovisioned');
        return base.deprovision(projectId);
      }),
    };
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      deprovisioner: d,
      provisioner: {
        provision: vi.fn(async (projectId: string): Promise<ProjectRecord> => ({
          ...(await base.deprovision(projectId)),
          state: 'active',
        })),
      },
      projectCloneRoot: '/data/dev/',
      projectBackend: (_project: unknown, selected: Backend) => selected,
      projectWorktrees: () => projectWorktrees,
      worktrees: { add: vi.fn(async () => '/wt/waited'), remove: vi.fn(async () => undefined) },
    });
    try {
      const spawn = a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'go', projectId: 'p-spawn-wait' },
      });
      await spawnParked;
      const del = a.inject({ method: 'DELETE', url: '/projects/p-spawn-wait' });
      // Give the delete every chance to run ahead of the parked spawn.
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(d.deprovision).not.toHaveBeenCalled();
      releaseWorktreeAdd();
      const [spawned, deleted] = await Promise.all([spawn, del]);
      expect(spawned.statusCode).toBe(201);
      expect(deleted.statusCode).toBe(200);
      // The worktree existed before the purge could remove the clone root, and
      // the session it belongs to is reaped with the project.
      expect(order).toEqual(['worktree-added', 'deprovisioned']);
      expect(await ctx.store.listSessions()).toEqual([]);
    } finally {
      await a.close();
    }
  });

  // The wait above is bounded, and what it is waiting for is an HTTP handler
  // creating a worktree — so blowing the budget means something is wedged. The
  // purge must not go ahead then: unlike a session that will not quiesce, a
  // spawn writing into the clone root has no backstop that stops it.
  it('gives up instead of purging under a spawn that will not settle', async () => {
    await ctx.store.upsertProject({
      id: 'p-spawn-wedged',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    let inWorktreeAdd: () => void = () => undefined;
    let releaseWorktreeAdd: () => void = () => undefined;
    const spawnParked = new Promise<void>((resolve) => {
      inWorktreeAdd = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseWorktreeAdd = resolve;
    });
    const base = fakeDeprovisioner();
    const d = fakeDeprovisioner();
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      deprovisioner: d,
      provisioner: {
        provision: vi.fn(async (projectId: string): Promise<ProjectRecord> => ({
          ...(await base.deprovision(projectId)),
          state: 'active',
        })),
      },
      projectCloneRoot: '/data/dev/',
      projectBackend: (_project: unknown, selected: Backend) => selected,
      projectWorktrees: () => ({
        add: vi.fn(async () => {
          inWorktreeAdd();
          await gate;
          return '/data/dev/heey-global-verity/.verity-sessions/agent-wedged';
        }),
        remove: vi.fn(async () => undefined),
      }),
      worktrees: { add: vi.fn(async () => '/wt/wedged'), remove: vi.fn(async () => undefined) },
      projectDeleteSpawnWaitMs: 20,
    });
    try {
      const spawn = a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'go', projectId: 'p-spawn-wedged' },
      });
      await spawnParked;
      const deleted = await a.inject({ method: 'DELETE', url: '/projects/p-spawn-wedged' });
      expect(deleted.statusCode).toBe(409);
      expect(deleted.json()).toEqual({
        error: 'project p-spawn-wedged still has a session spawn in flight; try again',
      });
      // Nothing was torn down, so the project is simply still there — the
      // operator can delete it again once the spawn has landed.
      expect(d.deprovision).not.toHaveBeenCalled();
      expect((await ctx.store.getProject('p-spawn-wedged'))?.hiddenAt).toBeNull();
      releaseWorktreeAdd();
      expect((await spawn).statusCode).toBe(201);
    } finally {
      releaseWorktreeAdd();
      await a.close();
    }
  });

  // Provisioning outlives the request that starts it (`202` + a background
  // clone and build), and the delete deliberately does not wait for it. So the
  // provision has to check on the way out: without that, it would finish into a
  // hidden project and leave a live container behind a row nobody can see.
  it('tears down a project that finished provisioning after it was deleted', async () => {
    await ctx.store.upsertProject({
      id: 'p-late-provision',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'absent',
    });
    let releaseProvision: () => void = () => undefined;
    const provisionGate = new Promise<void>((resolve) => {
      releaseProvision = resolve;
    });
    const base = fakeDeprovisioner();
    const d = fakeDeprovisioner();
    const p = {
      provision: vi.fn(async (projectId: string): Promise<ProjectRecord> => {
        await provisionGate;
        return { ...(await base.deprovision(projectId)), state: 'active' };
      }),
    };
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      deprovisioner: d,
      provisioner: p,
      projectCloneRoot: '/data/dev/',
      projectBackend: (_project: unknown, selected: Backend) => selected,
    });
    try {
      const spawn = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'go', projectId: 'p-late-provision' },
      });
      expect(spawn.statusCode).toBe(202);
      expect(p.provision).toHaveBeenCalledTimes(1);
      // The delete does not wait for the clone and the image build — that would
      // hold the request open for minutes.
      const deleted = await a.inject({ method: 'DELETE', url: '/projects/p-late-provision' });
      expect(deleted.statusCode).toBe(200);
      expect(d.deprovision).toHaveBeenCalledTimes(1);
      releaseProvision();
      await vi.waitFor(() => expect(d.deprovision).toHaveBeenCalledTimes(2));
      expect(d.deprovision).toHaveBeenLastCalledWith('p-late-provision', { purge: true });
    } finally {
      releaseProvision();
      await a.close();
    }
  });

  // The compensating teardown above removes a container and a clone, so it may
  // only run on a project that was actually read as gone. A store that is
  // briefly unreachable must not look like a deleted project.
  it('keeps a freshly provisioned project when it cannot check whether it was deleted', async () => {
    await ctx.store.upsertProject({
      id: 'p-check-fails',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'absent',
    });
    let releaseProvision: () => void = () => undefined;
    const provisionGate = new Promise<void>((resolve) => {
      releaseProvision = resolve;
    });
    const base = fakeDeprovisioner();
    const d = fakeDeprovisioner();
    const p = {
      provision: vi.fn(async (projectId: string): Promise<ProjectRecord> => {
        await provisionGate;
        return { ...(await base.deprovision(projectId)), state: 'active' };
      }),
    };
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      deprovisioner: d,
      provisioner: p,
      projectCloneRoot: '/data/dev/',
      projectBackend: (_project: unknown, selected: Backend) => selected,
    });
    const getProject = vi.spyOn(ctx.store, 'getProject');
    try {
      const spawn = await a.inject({
        method: 'POST',
        url: '/sessions',
        payload: { prompt: 'go', projectId: 'p-check-fails' },
      });
      expect(spawn.statusCode).toBe(202);
      getProject.mockRejectedValue(new Error('store unreachable'));
      releaseProvision();
      await vi.waitFor(() => expect(getProject).toHaveBeenCalledWith('p-check-fails'));
      // Nothing else is coming; give a wrong teardown time to happen.
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(d.deprovision).not.toHaveBeenCalled();
    } finally {
      getProject.mockRestore();
      releaseProvision();
      await a.close();
    }
  });

  // Two deletes of one project would race over the same container and clone
  // root, and — because the teardown flags are keyed by project id — whichever
  // finished first would clear the other's mid-purge and reopen the window.
  it('joins a concurrent delete of the same project instead of tearing it down twice', async () => {
    await ctx.store.upsertProject({
      id: 'p-double-tap',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-double-tap',
      worktree: '/wt/double-tap',
      model: 'm',
      projectId: 'p-double-tap',
    });
    const base = fakeDeprovisioner();
    let started: () => void = () => undefined;
    let release: () => void = () => undefined;
    const inDeprovision = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const d = {
      deprovision: vi.fn(async (projectId: string): Promise<ProjectRecord> => {
        started();
        await gate;
        return base.deprovision(projectId);
      }),
    };
    const a = buildServer({ eventStore: ctx.store, bus, conductor, deprovisioner: d });
    try {
      const first = a.inject({ method: 'DELETE', url: '/projects/p-double-tap' });
      await inDeprovision;
      // Sent while the first is parked inside its deprovision.
      const second = a.inject({ method: 'DELETE', url: '/projects/p-double-tap' });
      release();
      const [one, two] = await Promise.all([first, second]);
      expect(one.statusCode).toBe(200);
      // The joiner replays the same answer, rather than getting a 404 for a
      // project the first request had just hidden.
      expect(two.statusCode).toBe(200);
      expect(two.json()).toEqual({ projectId: 'p-double-tap' });
      // One teardown, not two.
      expect(d.deprovision).toHaveBeenCalledTimes(1);
      expect(await ctx.store.listSessions()).toEqual([]);
    } finally {
      await a.close();
    }
  });

  // The flags cover the teardown window only. A delete that fails leaves the
  // project visible and retryable, so its sessions have to work again.
  it('lets its sessions take turns again after a failed teardown', async () => {
    await ctx.store.upsertProject({
      id: 'p-turn-restored',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-turn-restored',
      worktree: '/wt/turn-restored',
      model: 'm',
      projectId: 'p-turn-restored',
    });
    const a = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      deprovisioner: {
        deprovision: vi.fn(async (): Promise<ProjectRecord> => {
          throw new Error('could not revoke the project credential');
        }),
      },
    });
    try {
      expect(
        (await a.inject({ method: 'DELETE', url: '/projects/p-turn-restored' })).statusCode,
      ).toBe(500);
      const res = await a.inject({
        method: 'POST',
        url: '/sessions/s-turn-restored/turns',
        payload: { prompt: 'carry on' },
      });
      expect(res.statusCode).toBe(202);
      expect(dispatchTurn).toHaveBeenCalled();
    } finally {
      await a.close();
      await ctx.store.deleteSession('s-turn-restored');
    }
  });

  it('a session that cannot be deleted does not block the project delete', async () => {
    await ctx.store.upsertProject({
      id: 'p-session-stuck',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-stuck',
      worktree: '/wt/stuck',
      model: 'm',
      projectId: 'p-session-stuck',
    });
    const stuckStore = new Proxy(ctx.store, {
      get(target, prop, receiver) {
        if (prop === 'deleteSession') {
          return () => Promise.reject(new Error('session store unavailable'));
        }
        return Reflect.get(target, prop, receiver) as unknown;
      },
    });
    const d = fakeDeprovisioner();
    const a = buildServer({ eventStore: stuckStore, bus, conductor, deprovisioner: d });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/projects/p-session-stuck' });
      // The stray session is the symptom this reaping fixes — not a reason to
      // make the project undeletable again.
      expect(res.statusCode).toBe(200);
      expect((await ctx.store.getProject('p-session-stuck'))?.hiddenAt).toBeInstanceOf(Date);
      expect(d.deprovision).toHaveBeenCalledWith('p-session-stuck', {
        purge: true,
        deleting: true,
      });
    } finally {
      await a.close();
      await ctx.store.deleteSession('s-stuck');
    }
  });

  it('does not touch the sessions when the delete is refused with 503', async () => {
    await ctx.store.upsertProject({
      id: 'p-session-503',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-503',
      worktree: '/wt/503',
      model: 'm',
      projectId: 'p-session-503',
    });

    const res = await app.inject({ method: 'DELETE', url: '/projects/p-session-503' });

    expect(res.statusCode).toBe(503);
    expect((await ctx.store.listSessions()).map((s) => s.sessionId)).toContain('s-503');
  });

  it('a re-sync of the same repo does NOT resurrect a deleted project', async () => {
    await ctx.store.upsertProject({
      id: 'p-resurrect',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    const d = absentDeprovisioner();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, deprovisioner: d });
    try {
      await a.inject({ method: 'DELETE', url: '/projects/p-resurrect' });
      // The GitHub-installation sync re-upserts the still-installed repo
      // (state='absent', no restore). With the old row gone it finds nothing to
      // revive: it caches a picker row under a new id that is not on Home.
      await ctx.store.upsertProject({
        id: 'p-resurrect-picker',
        owner: 'heey-global',
        repo: 'verity',
        containerName: 'dev-heey-global-verity',
        state: 'absent',
      });
      expect(await ctx.store.getProject('p-resurrect')).toBeUndefined();
      const projects = await ctx.store.listProjects();
      expect(projects.map((project) => project.id)).toEqual(['p-resurrect-picker']);
      expect(projects.filter((project) => listedInProjectCollection(project))).toHaveLength(0);
    } finally {
      await a.close();
    }
  });

  it('404s unknown projects without cleanup', async () => {
    const d = fakeDeprovisioner();
    const a = buildServer({ eventStore: ctx.store, bus, conductor, deprovisioner: d });
    try {
      const res = await a.inject({ method: 'DELETE', url: '/projects/missing' });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'project missing not found' });
      expect(d.deprovision).not.toHaveBeenCalled();
    } finally {
      await a.close();
    }
  });

  it('removes absent projects without a deprovisioner or cleanup queue for good', async () => {
    await ctx.store.upsertProject({
      id: 'p-absent-delete',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'absent',
    });

    const res = await app.inject({ method: 'DELETE', url: '/projects/p-absent-delete' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ projectId: 'p-absent-delete' });
    expect(await ctx.store.getProject('p-absent-delete')).toBeUndefined();
    expect(await ctx.store.listProjects({ includeHidden: true })).toHaveLength(0);
  });

  it('503s active projects when no deprovisioner is configured', async () => {
    await ctx.store.upsertProject({
      id: 'p-active-delete',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });

    const res = await app.inject({ method: 'DELETE', url: '/projects/p-active-delete' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ error: 'multi-repo provisioning is not configured' });
    expect(await ctx.store.getProject('p-active-delete')).toBeDefined();
  });
});
