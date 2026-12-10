import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';

import { bus, conductor, ctx } from './server-fixture.test-helper.js';
import { buildServer } from './server.js';

async function waitingProject() {
  const id = randomUUID();
  await ctx.store.upsertProject({
    id,
    owner: 'heey-global',
    repo: 'sellfast',
    containerName: `dev-${id}`,
    state: 'active',
  });
  await ctx.db
    .updateTable('projects')
    .set({ github_repository_id: '4242' })
    .where('id', '=', id)
    .execute();
  await ctx.store.githubRepositories.replaceDeletedRepository({
    owner: 'heey-global',
    repo: 'sellfast',
    previousId: '4242',
    id: '5555',
  });
  await ctx.store.githubRepositories.awaitCheckoutDecision(id);
  return id;
}

function server(syncProjectCheckout = vi.fn(() => Promise.resolve())) {
  const app = buildServer({
    eventStore: ctx.store,
    bus,
    conductor,
    provisioner: { provision: vi.fn(), syncProjectCheckout },
  });
  return { app, syncProjectCheckout };
}

describe('/projects/:id/replaced-repository', () => {
  it('reports a pending decision and settles it through the checkout', async () => {
    const id = await waitingProject();
    const { app, syncProjectCheckout } = server();
    try {
      const before = await app.inject({
        method: 'GET',
        url: `/projects/${id}/replaced-repository`,
      });
      expect(before.json()).toEqual({ repository: 'heey-global/sellfast', awaitingDecision: true });

      const decided = await app.inject({
        method: 'POST',
        url: `/projects/${id}/replaced-repository`,
        payload: { action: 'start-empty' },
      });

      expect(decided.statusCode).toBe(200);
      expect(syncProjectCheckout).toHaveBeenCalledWith(id);
      expect(await ctx.store.githubRepositories.checkoutReplacement(id)).toMatchObject({
        decision: 'start_empty',
      });
      const after = await app.inject({ method: 'GET', url: `/projects/${id}/replaced-repository` });
      expect(after.json()).toMatchObject({ awaitingDecision: false });
    } finally {
      await app.close();
    }
  });

  // Without a pending question there is nothing to push: a stray or replayed
  // request must never trigger an upload of whatever history the clone holds.
  it('refuses a decision nobody was asked for', async () => {
    const id = randomUUID();
    await ctx.store.upsertProject({
      id,
      owner: 'heey-global',
      repo: 'other',
      containerName: `dev-${id}`,
      state: 'active',
    });
    const { app, syncProjectCheckout } = server();
    try {
      const response = await app.inject({
        method: 'POST',
        url: `/projects/${id}/replaced-repository`,
        payload: { action: 'push' },
      });
      expect(response.statusCode).toBe(409);
      expect(syncProjectCheckout).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('rejects an unknown action', async () => {
    const id = await waitingProject();
    const { app } = server();
    try {
      const response = await app.inject({
        method: 'POST',
        url: `/projects/${id}/replaced-repository`,
        payload: { action: 'force' },
      });
      expect(response.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });
});
