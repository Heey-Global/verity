import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { ProjectCompatibility } from './project-compatibility.js';
import { EventStore } from './store.js';
import { createTestDb, type TestDb } from './testing.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});

it('dispatches project and repository callbacks through inherited overrides', async () => {
  const project = await ctx.store.createProject({
    id: 'compatibility-project',
    owner: 'compatibility',
    repo: 'project',
    containerName: 'compatibility-project',
    state: 'absent',
  });
  class CustomStore extends EventStore {
    override async getProject() {
      return { ...project, name: 'override', repo: 'override-repo' };
    }
  }
  const store = new CustomStore(ctx.db);
  const read = vi.spyOn(store, 'getProject');
  const inherited = vi.spyOn(ProjectCompatibility.prototype, 'updateProjectState');
  try {
    expect(await store.updateProjectState(project.id, 'active')).toMatchObject({
      name: 'override',
    });
    expect(await store.getProjectRepository(project.id)).toMatchObject({ repo: 'override-repo' });
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenNthCalledWith(1, project.id);
    expect(read).toHaveBeenNthCalledWith(2, project.id);
    expect(inherited).toHaveBeenCalledOnce();
    expect(Object.hasOwn(EventStore.prototype, 'updateProjectState')).toBe(false);
    expect((await ctx.store.getProject(project.id))?.state).toBe('active');
  } finally {
    read.mockRestore();
    inherited.mockRestore();
  }
});
