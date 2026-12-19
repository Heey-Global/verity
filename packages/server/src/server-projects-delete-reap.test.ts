import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ProjectRecord } from '@verity/store';
import { describe, expect, it, vi } from 'vitest';
import type { AuditLog } from './audit-log.js';
import type { AuditRecorder } from './audit-recorder.js';
import { bus, conductor, ctx } from './server-fixture.test-helper.js';
import { createPendingProjectCleanup } from './pending-project-cleanup.js';
import { fakeDocker } from './provisioner.test-helper.js';
import { buildServer } from './server.js';

describe('project cleanup and the delete route', () => {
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
      purgeProject: (projectId, createdAt) =>
        ctx.store.projectLifecycle.purgeDeletedProject(projectId, createdAt),
    });
    const d = {
      deprovision: vi.fn(async (projectId: string): Promise<ProjectRecord> => {
        const project = await ctx.store.updateProjectState(projectId, 'absent');
        if (project === undefined) throw new Error('missing fixture project');
        return project;
      }),
    };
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
});
