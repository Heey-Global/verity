import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { registerPreviewRoutes } from './preview-routes.js';

const pageId = '0b0f8a52-6d5b-4f0e-9a53-0c4d0c7f9f01';
const siteId = '0b0f8a52-6d5b-4f0e-9a53-0c4d0c7f9f02';
let app: FastifyInstance;
let worktree: string;
let allowed: boolean;

beforeEach(async () => {
  allowed = true;
  worktree = await mkdtemp(join(tmpdir(), 'preview-routes-'));
  await writeFile(join(worktree, 'report.html'), '<title>R</title><script>go()</script>');
  const base = { sessionId: 's1', startPage: '/', updatedAt: new Date(0) };
  const previews = [
    { ...base, id: pageId, name: 'Report', kind: 'page', path: 'report.html', serverId: null },
    { ...base, id: siteId, name: 'Shop', kind: 'website', path: null, serverId: 'server-1' },
    { ...base, id: 'x', name: 'API', kind: 'helper', path: null, serverId: 'server-2' },
  ];
  app = Fastify();
  registerPreviewRoutes(app, {
    eventStore: {
      getSession: async (id: string) => (id === 's1' ? { worktree } : undefined),
      sessionPreviews: {
        list: async () => previews,
        get: async (session: string, id: string) =>
          session === 's1' ? previews.find((preview) => preview.id === id) : undefined,
      },
    } as never,
    captureAccess: () => async () => allowed,
  });
});
afterEach(async () => {
  await app.close();
  await rm(worktree, { recursive: true, force: true });
});

const ticket = async () =>
  (await app.inject({ method: 'POST', url: `/sessions/s1/previews/${pageId}/document` })).json<{
    path: string;
  }>().path;

it('lists what was shown without the helpers behind it', async () => {
  const { previews } = (await app.inject('/sessions/s1/previews')).json<{
    previews: { name: string }[];
  }>();
  expect(previews.map((preview) => preview.name)).toEqual(['Report', 'Shop']);
  expect((await app.inject('/sessions/s2/previews')).statusCode).toBe(404);
});

it('puts the network policy before anything the page brings', async () => {
  const { document } = (await app.inject(`/sessions/s1/previews/${pageId}/document`)).json<{
    document: string;
  }>();
  expect(document.indexOf("connect-src 'none'")).toBeGreaterThan(0);
  expect(document.indexOf("connect-src 'none'")).toBeLessThan(document.indexOf('<title>R'));
  expect((await app.inject(`/sessions/s1/previews/${siteId}/document`)).statusCode).toBe(404);
});

it('opens a page address once, sandboxed away from the login', async () => {
  const path = await ticket();
  const opened = await app.inject(path);
  expect(opened.statusCode).toBe(200);
  const policy = String(opened.headers['content-security-policy']);
  expect(policy).toContain('sandbox allow-scripts;');
  expect(policy).not.toContain('allow-same-origin');
  expect((await app.inject(path)).statusCode).toBe(404);
});

it('refuses an address whose requester lost access meanwhile', async () => {
  const path = await ticket();
  allowed = false;
  expect((await app.inject(path)).statusCode).toBe(404);
});
