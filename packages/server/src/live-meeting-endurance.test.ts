import Fastify from 'fastify';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { registerLiveMeetingRoutes, type MeetingInsightQuery } from './live-meeting-routes.js';

// Every other suite analyzes a transcript that stands still. A real meeting keeps talking
// while the model answers, and a finding that is dropped then leaves every other test green.
let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  for (const sessionId of ['session-1', 'session-2'])
    await ctx.store.createSession({ sessionId, worktree: `/${sessionId}`, model: 'm' });
});

const url = (session = 'session-1', meeting = 'meeting-1') =>
  `/sessions/${session}/live-meetings/${meeting}`;
const body = (revision: number, transcript: string, extra: Record<string, unknown> = {}) => ({
  engine: 'fluid-nemotron',
  startedAt: 100,
  endedAt: null,
  state: 'active',
  captureStatus: 'listening',
  ownerToken: 'a'.repeat(64),
  revision,
  transcript,
  ...extra,
});
const opening =
  'Welcome everyone to the planning meeting for the next release. Delivery is on Monday. ' +
  'Later somebody else says something different. Delivery is on Friday.';
const contradiction = {
  kind: 'contradiction',
  summary: 'The delivery dates disagree.',
  evidenceA: 'Delivery is on Monday.',
  evidenceB: 'Delivery is on Friday.',
};
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function server(query: MeetingInsightQuery) {
  const app = Fastify();
  registerLiveMeetingRoutes(app, ctx.store, { query, delayMs: 5, minIntervalMs: 5 });
  await app.ready();
  return app;
}
const isBatch = (prompt: string) => prompt.startsWith('Analyze this live meeting transcript');

it('shows a contradiction while people keep talking', async () => {
  const app = await server(async (_session, prompt) => {
    await wait(80);
    return isBatch(prompt)
      ? JSON.stringify({ insights: [contradiction] })
      : '{"questions":[],"resolvedIds":[]}';
  });
  try {
    let transcript = opening;
    for (let revision = 1; revision <= 40; revision += 1) {
      transcript += ` Sentence number ${revision} of the ongoing discussion.`;
      await app.inject({ method: 'PUT', url: url(), payload: body(revision, transcript) });
      await wait(15);
    }
    expect(await ctx.store.liveMeetings.insights('session-1', 'meeting-1')).toEqual([
      expect.objectContaining({ kind: 'contradiction' }),
    ]);
  } finally {
    await app.close();
  }
});

it('drops a finding whose quotes were corrected away during analysis', async () => {
  let release!: (value: string) => void;
  const query = vi.fn((_session: string, prompt: string) =>
    isBatch(prompt) && !release
      ? new Promise<string>((resolve) => {
          release = resolve;
        })
      : Promise.resolve('{"insights":[],"questions":[]}'),
  );
  const app = await server(query);
  try {
    await app.inject({ method: 'PUT', url: url(), payload: body(1, opening) });
    await vi.waitFor(() => expect(release).toBeDefined());
    await app.inject({
      method: 'PUT',
      url: url(),
      payload: body(2, opening.replace('on Friday', 'on Monday')),
    });
    release(JSON.stringify({ insights: [contradiction] }));
    await wait(100);
    expect(await ctx.store.liveMeetings.insights('session-1', 'meeting-1')).toEqual([]);
  } finally {
    await app.close();
  }
});

it('reads findings the model wrapped in a code fence and keeps the valid ones', async () => {
  const app = await server(async (_session, prompt) =>
    isBatch(prompt)
      ? '```json\n' +
        JSON.stringify({
          insights: [
            { ...contradiction, summary: 'x'.repeat(900), evidenceB: 'short' },
            contradiction,
          ],
        }) +
        '\n```'
      : '{"questions":[]}',
  );
  try {
    await app.inject({ method: 'PUT', url: url(), payload: body(1, opening) });
    await vi.waitFor(async () =>
      expect(await ctx.store.liveMeetings.insights('session-1', 'meeting-1')).toHaveLength(1),
    );
  } finally {
    await app.close();
  }
});

it('analyzes one meeting while the model hangs on another', async () => {
  const app = await server((session, prompt) =>
    session === 'session-1'
      ? new Promise<string>(() => undefined)
      : Promise.resolve(
          isBatch(prompt) ? JSON.stringify({ insights: [contradiction] }) : '{"questions":[]}',
        ),
  );
  try {
    await app.inject({ method: 'PUT', url: url(), payload: body(1, opening) });
    await wait(50);
    await app.inject({
      method: 'PUT',
      url: url('session-2', 'meeting-2'),
      payload: body(1, opening),
    });
    await vi.waitFor(async () =>
      expect(await ctx.store.liveMeetings.insights('session-2', 'meeting-2')).toHaveLength(1),
    );
  } finally {
    await app.close();
  }
});

it('summarizes a finished meeting when the model fences its answer', async () => {
  const app = await server(async (_session, prompt) =>
    prompt.startsWith('Write a meeting result')
      ? '```json\n{"title":"Plan","summary":"Dates.","decisions":[],"tasks":[],"openQuestions":[]}\n```'
      : '{"insights":[],"questions":[]}',
  );
  try {
    await app.inject({
      method: 'PUT',
      url: url(),
      payload: body(1, opening, { state: 'ended', endedAt: 200 }),
    });
    // Filing is not configured here, so ask for the stored job as a restart would.
    const again = await server(
      async () =>
        '```json\n{"title":"Plan","summary":"Dates.","decisions":[],"tasks":[],"openQuestions":[]}\n```',
    );
    await vi.waitFor(async () =>
      expect(await ctx.store.liveMeetings.result('session-1', 'meeting-1')).toMatchObject({
        status: 'ready',
        summary: 'Dates.',
      }),
    );
    await again.close();
  } finally {
    await app.close();
  }
});

it('stores a three-hour recording with word timings', async () => {
  const app = await server(() => Promise.resolve('{"insights":[],"questions":[]}'));
  try {
    // 150 words a minute with the unrounded times a recorder sends.
    const timedWords = Array.from({ length: 27_000 }, (_, index) => ({
      text: 'Besprechung ',
      start: index * 0.4 + 0.123456789,
      end: index * 0.4 + 0.387654321,
    }));
    const transcript = timedWords.map((word) => word.text).join('');
    const response = await app.inject({
      method: 'PUT',
      url: url(),
      payload: body(1, transcript, { timedWords, state: 'ended', endedAt: 200 }),
    });
    expect({ status: response.statusCode, bytes: JSON.stringify(timedWords).length > 1 }).toEqual({
      status: 200,
      bytes: true,
    });
  } finally {
    await app.close();
  }
});
