import { expect, it } from 'vitest';

import { VerityClient } from './api.js';

type Call = { url: string; init: RequestInit | undefined };
function fakeFetchSequence(...responses: Response[]): { fetch: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = ((input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
      init,
    });
    const response = responses.shift();
    if (!response) throw new Error('fakeFetchSequence exhausted');
    return Promise.resolve(response);
  }) as typeof fetch;
  return { fetch: fetchImpl, calls };
}
const json = (data: unknown) =>
  new Response(JSON.stringify(data), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

it('reads a project QA, sends a decision and its mode, bound to the project and issue', async () => {
  const state = {
    enabled: true,
    coding: true,
    mode: 'automatic',
    sessionId: 'qa',
    brakeAt: null,
    checkedAt: null,
    sources: { pullRequests: { readable: true, failing: 1 }, ci: { readable: false, failing: 0 } },
    issues: [],
    repairSessions: [],
  };
  const { fetch, calls } = fakeFetchSequence(
    json(state),
    json({ state }),
    new Response(null, { status: 204 }),
    json({ state }),
  );
  const client = new VerityClient({ baseUrl: 'http://host', fetch });
  expect((await client.projectQA.state('p')).sources.pullRequests.failing).toBe(1);
  await client.projectQA.decide('p', 'issue 1', 'another_round');
  await client.projectQA.setMode('p', 'paused');
  await client.projectQA.repairNow('p', 'issue 1');
  expect(calls.map((call) => [call.init?.method, call.url])).toEqual([
    ['GET', 'http://host/projects/p/qa'],
    ['POST', 'http://host/projects/p/qa/issues/issue%201/decision'],
    ['PUT', 'http://host/projects/p/repairs'],
    ['POST', 'http://host/projects/p/qa/issues/issue%201/repair-now'],
  ]);
  expect(JSON.parse(calls[1]!.init?.body as string)).toEqual({ decision: 'another_round' });
  expect(JSON.parse(calls[2]!.init?.body as string)).toEqual({ mode: 'paused' });
});

it('opens QA chat, reads and sets the system switch, releases the brake and skips unknown steps', async () => {
  const step = {
    id: 's1',
    at: '2026-11-29T10:00:00.000Z',
    kind: 'fixed',
    key: 'pr:85',
    title: 'Pin Node 24',
    issueId: null,
    sessionId: null,
    sessionName: null,
    detail: null,
  };
  const state = {
    enabled: true,
    coding: true,
    mode: 'monitor',
    sessionId: null,
    brakeAt: null,
    checkedAt: null,
    sources: { pullRequests: { readable: true, failing: 0 }, ci: { readable: true, failing: 0 } },
    issues: [],
    activity: [step, { ...step, id: 's2', kind: 'from_a_newer_server' }],
    repairSessions: [],
  };
  const { fetch, calls } = fakeFetchSequence(
    json(state),
    json({ sessionId: 'qa-session' }),
    json({ enabled: true, health: 'ok' }),
    json({ enabled: false, health: 'ok', brakeAt: null }),
    new Response(null, { status: 204 }),
  );
  const client = new VerityClient({ baseUrl: 'http://host', fetch });
  const read = await client.projectQA.state('p');
  expect(read.activity).toEqual([{ ...step, owned: false }]);
  expect(await client.projectQA.chat('p')).toBe('qa-session');
  expect(await client.projectQA.settings()).toEqual({ enabled: true, health: 'ok' });
  expect((await client.projectQA.settings(false)).enabled).toBe(false);
  await client.projectQA.releaseBrake();
  expect(calls.map((call) => [call.init?.method, call.url])).toEqual([
    ['GET', 'http://host/projects/p/qa'],
    ['POST', 'http://host/projects/p/qa/chat'],
    ['GET', 'http://host/settings/qa'],
    ['PUT', 'http://host/settings/qa'],
    ['POST', 'http://host/settings/qa/brake/release'],
  ]);
  expect(JSON.parse(calls[3]!.init?.body as string)).toEqual({ enabled: false });
});

it('reads the weekly numbers, null before the first collection', async () => {
  const { fetch, calls } = fakeFetchSequence(
    json({ collectedAt: null, limited: false, metrics: null }),
  );
  const client = new VerityClient({ baseUrl: 'http://host', fetch });
  // A server from before "Where time is lost" sends no field: nothing to judge.
  expect(await client.projectQA.metrics('a b')).toEqual({
    collectedAt: null,
    limited: false,
    metrics: null,
    timeLost: null,
  });
  expect(calls.map((call) => [call.init?.method, call.url])).toEqual([
    ['GET', 'http://host/projects/a%20b/qa/metrics'],
  ]);
});
