// A meeting in the assistant session answers from the project chosen for it, and
// only while the assistant holds a grant there. The silent failure: a revoked grant
// that keeps feeding the meeting, or a binding to a project nobody granted.
import Fastify from 'fastify';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import type { AssistantToolDeps } from './assistant-tool.js';
import { meetingKnowledgeProject, registerMeetingKnowledgeRoutes } from './live-meeting-project.js';

const ADMIN = '00000000-0000-4000-8000-000000000001';
let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  for (const id of ['a', 'b'])
    await ctx.store.upsertProject({
      id,
      owner: 'team',
      repo: id,
      containerName: id,
      state: 'active',
    });
  await ctx.store.createSession({ sessionId: 'assistant', worktree: '/w', model: 'm' });
  await ctx.store.createSession({ sessionId: 'work', worktree: '/v', model: 'm', projectId: 'b' });
  await ctx.store.assistant.configure(true, ADMIN);
  await ctx.store.assistant.session('assistant');
  await ctx.store.assistant.setGrant('a', ADMIN, 'tasks');
  for (const [id, sessionId] of [
    ['m1', 'assistant'],
    ['m2', 'work'],
  ] as const)
    await ctx.store.liveMeetings.putMeeting({
      id,
      sessionId,
      engine: 'fluid-nemotron',
      startedAt: 100,
      endedAt: null,
      state: 'active',
      transcript: '',
      captureStatus: 'listening',
      ownerTokenHash: 'owner-hash',
      revision: 1,
    });
});

const deps = (): Pick<AssistantToolDeps, 'eventStore' | 'permitted'> => ({
  eventStore: ctx.store,
  permitted: async () => true,
});

async function server() {
  const app = Fastify();
  app.decorateRequest('localUserId', null);
  registerMeetingKnowledgeRoutes(app, deps());
  await app.ready();
  return app;
}

it('binds an assistant meeting to a granted project only, and drops it when the grant goes', async () => {
  const app = await server();
  const choices = await app.inject({ url: '/sessions/assistant/live-meetings-knowledge' });
  expect(choices.json()).toEqual({ fixed: null, projects: [{ projectId: 'a', name: 'team/a' }] });
  const refused = await app.inject({
    method: 'PUT',
    url: '/sessions/assistant/live-meetings/m1/knowledge',
    payload: { projectId: 'b' },
  });
  expect(refused.statusCode).toBe(403);
  const bound = await app.inject({
    method: 'PUT',
    url: '/sessions/assistant/live-meetings/m1/knowledge',
    payload: { projectId: 'a' },
  });
  expect(bound.json()).toEqual({ project: { projectId: 'a', name: 'team/a' } });
  await ctx.store.assistant.setGrant('a', ADMIN, 'off');
  expect(await meetingKnowledgeProject(deps(), 'assistant', 'm1', ADMIN)).toBeNull();
  await app.close();
});

it('answers a project session meeting from its own project, without a choice', async () => {
  const app = await server();
  const choices = await app.inject({ url: '/sessions/work/live-meetings-knowledge' });
  expect(choices.json()).toEqual({ fixed: { projectId: 'b', name: 'team/b' }, projects: [] });
  expect(await meetingKnowledgeProject(deps(), 'work', 'm2', ADMIN)).toEqual({
    projectId: 'b',
    name: 'team/b',
  });
  const missing = await app.inject({ url: '/sessions/work/live-meetings/nope/knowledge' });
  expect(missing.statusCode).toBe(404);
  await app.close();
});
