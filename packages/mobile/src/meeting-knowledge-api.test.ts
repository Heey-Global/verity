import { expect, it, vi } from 'vitest';
import { meetingKnowledgeClient } from './meeting-knowledge-api.js';

const json = (body: unknown) => new Response(JSON.stringify(body));
const project = { projectId: 'p1', name: 'team/app' };

it('reads the choices and the bound project from the session-scoped routes', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(json({ fixed: null, projects: [project] }))
    .mockResolvedValueOnce(json({ project }));
  const client = meetingKnowledgeClient(request);
  await expect(client.choices('s/1')).resolves.toEqual({ fixed: null, projects: [project] });
  await expect(client.project('s/1', 'm 1')).resolves.toEqual(project);
  expect(request.mock.calls).toEqual([
    ['/sessions/s%2F1/live-meetings-knowledge', { method: 'GET' }],
    ['/sessions/s%2F1/live-meetings/m%201/knowledge', { method: 'GET' }],
  ]);
});

it('binds a meeting to a project or to none', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(json({ project }))
    .mockResolvedValueOnce(json({ project: null }));
  const client = meetingKnowledgeClient(request);
  await expect(client.setProject('s1', 'm1', 'p1')).resolves.toEqual(project);
  await expect(client.setProject('s1', 'm1', null)).resolves.toBeNull();
  expect(request.mock.calls[0]).toEqual([
    '/sessions/s1/live-meetings/m1/knowledge',
    {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'p1' }),
    },
  ]);
  expect(request.mock.calls[1]?.[1]).toMatchObject({ body: JSON.stringify({ projectId: null }) });
});

it('refuses an answer that does not have the expected shape', async () => {
  const client = meetingKnowledgeClient(vi.fn().mockResolvedValue(json({ project: 'p1' })));
  await expect(client.project('s1', 'm1')).rejects.toThrow();
});
