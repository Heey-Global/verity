import { expect, it, vi } from 'vitest';

import { bus, conductor, ctx } from './server-fixture.test-helper.js';
import { buildServer } from './server.js';

it('records who started a session, so its requests are theirs', async () => {
  await ctx.db
    .insertInto('users')
    .values({ id: 'mara', role: 'administrator', status: 'active' })
    .execute();
  await ctx.store.upsertProject({
    id: 'p-mara',
    owner: 'heey-global',
    repo: 'verity',
    containerName: 'dev-heey-global-verity',
    state: 'active',
  });
  await ctx.db
    .insertInto('project_memberships')
    .values({
      project_id: 'p-mara',
      user_id: 'mara',
      can_read: true,
      can_execute: true,
      can_manage: false,
    })
    .execute();
  const asMara = buildServer({
    eventStore: ctx.store,
    bus,
    conductor,
    provisioner: { provision: vi.fn() },
    projectCloneRoot: '/data/dev',
    projectBackend: (_project, selected) => selected,
    projectWorktrees: () => ({
      add: vi.fn(async (branch: string) => `/wt/${branch.replace(/\//g, '-')}`),
      remove: vi.fn(async () => undefined),
    }),
  });
  asMara.addHook('onRequest', async (request) => {
    request.localUserId = 'mara';
  });
  try {
    const created = await asMara.inject({
      method: 'POST',
      url: '/sessions',
      payload: { projectId: 'p-mara' },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { sessionId } = created.json<{ sessionId: string }>();
    // Mara first, as the one who started it; the project's creator follows.
    expect((await ctx.store.sessionPeople.owners([sessionId])).get(sessionId)).toEqual([
      'mara',
      '00000000-0000-4000-8000-000000000001',
    ]);
  } finally {
    await asMara.close();
  }
});
