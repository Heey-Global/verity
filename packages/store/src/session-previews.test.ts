import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EventStore } from './store.js';
import { createTestDb, truncateAll, type TestDb } from './testing.js';

let ctx: TestDb;
let store: EventStore;
beforeAll(async () => {
  ctx = await createTestDb();
  store = new EventStore(ctx.db);
});
afterAll(async () => ctx.close());
beforeEach(async () => {
  await truncateAll(ctx.db);
  await store.upsertProject({
    id: 'p1',
    owner: 'local',
    repo: 'shop',
    containerName: 'shop',
    state: 'active',
  });
  for (const sessionId of ['s1', 's2'])
    await store.createSession({
      sessionId,
      projectId: 'p1',
      worktree: `/wt/${sessionId}`,
      model: 'test',
    });
});

const page = {
  sessionId: 's1',
  name: 'Report',
  kind: 'page' as const,
  path: 'out/report.html',
  serverId: null,
  startPage: '/',
};

describe('session previews', () => {
  it('updates a preview shown again under its name and keeps its id', async () => {
    const first = await store.sessionPreviews.show(page);
    const again = await store.sessionPreviews.show({ ...page, path: 'out/v2.html' });
    expect(again).toMatchObject({ id: first.id, path: 'out/v2.html' });
    expect(await store.sessionPreviews.list('s1')).toHaveLength(1);
  });

  it('leaves the server previews behind when the session moves to another project', async () => {
    const server = await store.managedDevServers.create({
      projectId: 'p1',
      name: 'Shop',
      command: 'npm run dev',
    });
    await store.sessionPreviews.show(page);
    await store.sessionPreviews.show({
      ...page,
      name: 'Shop',
      kind: 'website',
      path: null,
      serverId: server.id,
    });
    const names = async () => (await store.sessionPreviews.list('s1')).map(({ name }) => name);
    expect(await names()).toEqual(['Report', 'Shop']);
    await store.upsertProject({
      id: 'p2',
      owner: 'local',
      repo: 'other',
      containerName: 'other',
      state: 'active',
    });
    await ctx.db
      .updateTable('sessions')
      .set({ project_id: 'p2' })
      .where('session_id', '=', 's1')
      .execute();
    expect(await names()).toEqual(['Report']);
  });

  it('keeps previews to the session that made them', async () => {
    const shown = await store.sessionPreviews.show(page);
    expect(await store.sessionPreviews.list('s2')).toEqual([]);
    expect(await store.sessionPreviews.get('s2', shown.id)).toBeUndefined();
  });

  it('drops a preview with its server', async () => {
    const server = await store.managedDevServers.create({
      projectId: 'p1',
      name: 'Shop',
      command: 'npm run dev',
    });
    await store.sessionPreviews.show({
      ...page,
      name: 'Shop',
      kind: 'website',
      path: null,
      serverId: server.id,
    });
    await store.managedDevServers.delete(server.id);
    expect(await store.sessionPreviews.list('s1')).toEqual([]);
  });

  it('hands out the reminder for a server once per session', async () => {
    expect(await store.sessionPreviews.claimReminder('s1', 'port:3000')).toBe(true);
    expect(await store.sessionPreviews.claimReminder('s1', 'port:3000')).toBe(false);
    expect(await store.sessionPreviews.claimReminder('s2', 'port:3000')).toBe(true);
  });

  it('remembers the last use and forgets it with the target', async () => {
    const at = new Date('2030-01-01T10:00:00Z');
    await store.sessionPreviews.recordUsage('instance:1', 's1', new Date(0));
    await store.sessionPreviews.recordUsage('instance:1', 's1', at);
    expect((await store.sessionPreviews.listUsage()).get('instance:1')).toEqual(at);
    await store.sessionPreviews.forgetUsage('instance:1');
    expect((await store.sessionPreviews.listUsage()).size).toBe(0);
  });
});
