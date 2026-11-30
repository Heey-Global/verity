import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { registerIntegrationRoutes } from './routes.js';
import { BINDINGS_WAIT_HEADER } from './matrix-wait.js';

let ctx: TestDb;
let app: FastifyInstance;
const projectId = randomUUID();
const sessionId = randomUUID();
const accountId = '@verity:example.test';
const roomId = '!room:example.test';
const endpoint = 'https://matrix.example.test';
const token = 'a-test-connector-token-long-enough-for-auth';
const authorization = { authorization: `Bearer ${token}` };
const url = (wait?: number) =>
  `/internal/integrations/matrix/bindings?accountId=${encodeURIComponent(accountId)}` +
  (wait === undefined ? '' : `&wait=${wait}`);

beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  await ctx.store.upsertProject({
    id: projectId,
    owner: 'example',
    repo: 'matrix',
    containerName: 'matrix-test',
    state: 'absent',
  });
  await ctx.store.createSession({ sessionId, projectId, worktree: '/tmp/matrix', model: 'test' });
  await ctx.store.integrations.saveMatrixConfig({
    endpoint,
    username: accountId,
    password: 'test-password',
  });
  await ctx.store.integrations.upsertAccount({
    id: accountId,
    provider: 'matrix',
    endpoint,
    displayName: 'Matrix',
    status: 'online',
  });
  await ctx.store.integrations.discoverSource({ accountId, sourceId: roomId, displayName: 'Room' });
  await ctx.store.integrations.setSourceBinding(accountId, roomId, projectId);
  app = Fastify();
  registerIntegrationRoutes(app, { store: ctx.store.integrations, connectorToken: token });
  await app.ready();
});
afterEach(async () => {
  await app.close();
});

/** The tag of the list as it is now: the connector's starting point. */
async function currentTag(): Promise<string> {
  const response = await app.inject({ method: 'GET', url: url(), headers: authorization });
  expect(response.statusCode).toBe(200);
  return String(response.headers.etag);
}

/** Starts a held read and reports whether it has answered yet. */
function hold(tag: string, wait = 55) {
  let answered = false;
  const response = app
    .inject({ method: 'GET', url: url(wait), headers: { ...authorization, 'if-none-match': tag } })
    .finally(() => {
      answered = true;
    });
  return { response, answered: () => answered };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150));

const enqueue = async () => {
  const snapshot = await ctx.store.integrations.outbound.prepare(
    projectId,
    accountId,
    roomId,
    'Hello',
  );
  await ctx.store.integrations.outbound.enqueue({
    projectId,
    sessionId,
    invocationId: randomUUID(),
    approvedByCard: true,
    snapshot,
  });
};

it('holds an unchanged read until the room binding changes, then answers it in full', async () => {
  const read = hold(await currentTag());
  await settle();
  // Without the hold, the connector would ask again every ten seconds.
  expect(read.answered()).toBe(false);
  await ctx.store.integrations.setSourcePaused(accountId, roomId, true);
  const response = await read.response;
  expect(response.statusCode).toBe(200);
  expect(response.headers[BINDINGS_WAIT_HEADER]).toBe('55');
  expect(response.json<{ sources: { status: string }[] }>().sources).toEqual([
    expect.objectContaining({ status: 'paused' }),
  ]);
});

it('ignores changes of other accounts', async () => {
  await ctx.store.integrations.upsertAccount({
    id: '@other:example.test',
    provider: 'matrix',
    endpoint,
    displayName: 'Other',
    status: 'online',
  });
  const read = hold(await currentTag());
  await ctx.store.integrations.discoverSource({
    accountId: '@other:example.test',
    sourceId: '!other:example.test',
    displayName: 'Other',
  });
  await settle();
  expect(read.answered()).toBe(false);
  await ctx.store.integrations.deleteSource(accountId, roomId);
  expect((await read.response).statusCode).toBe(200);
});

it('keeps holding after an announcement that left the list unchanged', async () => {
  const read = hold(await currentTag());
  // The connector reports joined rooms again; the binding stays as it was.
  await ctx.store.integrations.discoverSource({ accountId, sourceId: roomId, displayName: 'Room' });
  await settle();
  // An early 304 here would cost the connector its next ten seconds.
  expect(read.answered()).toBe(false);
  await ctx.store.integrations.setSourcePaused(accountId, roomId, true);
  expect((await read.response).statusCode).toBe(200);
});

it('wakes the connector for an approved message, and answers at once while one is due', async () => {
  const tag = await currentTag();
  const read = hold(tag);
  await settle();
  expect(read.answered()).toBe(false);
  await enqueue();
  // The bindings did not change: the empty answer only tells the connector to claim.
  expect((await read.response).statusCode).toBe(304);
  const due = hold(tag);
  expect((await due.response).statusCode).toBe(304);
  const job = (await ctx.store.integrations.outbound.claim(accountId))!;
  // A claimed message is due again only once its lease runs out.
  const leased = await ctx.store.integrations.outbound.nextClaimAt(accountId);
  expect(leased!.getTime()).toBeGreaterThan(Date.now() + 170_000);
  await ctx.store.integrations.outbound.finish(accountId, job.invocationId, job.leaseId, {
    error: 'send_failed',
    retryAfterMs: 20_000,
  });
  const retry = await ctx.store.integrations.outbound.nextClaimAt(accountId);
  expect(retry!.getTime()).toBeGreaterThan(Date.now() + 15_000);
  expect(retry!.getTime()).toBeLessThan(Date.now() + 25_000);
});

it('answers 304 when the wait runs out, and a changed list without waiting', async () => {
  const tag = await currentTag();
  const started = Date.now();
  const expired = await hold(tag, 1).response;
  expect(expired.statusCode).toBe(304);
  expect(Date.now() - started).toBeGreaterThanOrEqual(900);
  await ctx.store.integrations.setSourcePaused(accountId, roomId, true);
  const changed = await hold(tag).response;
  expect(changed.statusCode).toBe(200);
});

it('keeps answering at once without wait, as older connectors expect', async () => {
  const response = await app.inject({
    method: 'GET',
    url: url(),
    headers: { ...authorization, 'if-none-match': await currentTag() },
  });
  expect(response.statusCode).toBe(304);
  expect(response.headers[BINDINGS_WAIT_HEADER]).toBeUndefined();
  const unbounded = await app.inject({ method: 'GET', url: url(600), headers: authorization });
  expect(unbounded.statusCode).toBe(400);
});

it('releases held reads on shutdown', async () => {
  const read = hold(await currentTag());
  await settle();
  const started = Date.now();
  await app.close();
  expect((await read.response).statusCode).toBe(304);
  expect(Date.now() - started).toBeLessThan(5_000);
});
