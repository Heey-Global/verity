import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { SessionProcessReport } from './session-process-reports.js';
import { createTestDb, truncateAll, type TestDb } from './testing.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  await ctx.store.upsertProject({
    id: 'p',
    owner: 'team',
    repo: 'p',
    containerName: 'p',
    state: 'active',
  });
  await ctx.store.createSession({ sessionId: 's', projectId: 'p', worktree: '/tmp/s', model: 'm' });
});

const reports = () => ctx.store.processReports;
const now = Date.now();
const daysAgo = (days: number) => new Date(now - days * 86_400_000).toISOString();

function report(overrides: Partial<SessionProcessReport> = {}): SessionProcessReport {
  return {
    sessionId: 's',
    projectId: 'p',
    outcome: 'merged',
    prNumber: 7,
    sessionStartedAt: daysAgo(2),
    prOpenedAt: daysAgo(1),
    endedAt: daysAgo(0.5),
    turns: 3,
    idleSeconds: 120.4,
    ciAsOf: daysAgo(0.4),
    ciRuns: 4,
    ciFailures: 1,
    failureKinds: { lint: 1, test: 0, build: 0, other: 0 },
    reworkRounds: 1,
    ciWaitSeconds: 600,
    ...overrides,
  };
}

describe('session process reports', () => {
  it('is written once: a later end never replaces a merge or close', async () => {
    expect(await reports().write(report())).toBe(true);
    expect(await reports().write(report({ outcome: 'closed', turns: 9 }))).toBe(false);
    expect(await reports().write(report({ outcome: 'deleted', turns: 9 }))).toBe(false);
    expect(await reports().settled('s')).toBe(true);
    expect(await reports().list('p', new Date(0))).toEqual([report({ idleSeconds: 120 })]);
  });

  it('lets the real end replace a report from a deletion that did not go through', async () => {
    expect(await reports().write(report({ outcome: 'deleted', prNumber: null }))).toBe(true);
    expect(await reports().settled('s')).toBe(false);
    // A later deletion attempt counts what happened until then.
    expect(await reports().write(report({ outcome: 'deleted', turns: 9 }))).toBe(true);
    expect(await reports().write(report({ outcome: 'merged' }))).toBe(true);
    expect((await reports().list('p', new Date(0))).map((r) => [r.outcome, r.prNumber])).toEqual([
      ['merged', 7],
    ]);
  });

  it('outlives its session but not its project', async () => {
    await reports().write(report());
    await sql`delete from sessions where session_id = 's'`.execute(ctx.db);
    expect(await reports().list('p', new Date(0))).toHaveLength(1);
    await sql`delete from projects where id = 'p'`.execute(ctx.db);
    expect(await reports().list('p', new Date(0))).toEqual([]);
  });

  it('names the reports whose CI was read before their end, and completes them', async () => {
    await reports().write(report({ ciAsOf: daysAgo(0.6) }));
    await reports().write(report({ sessionId: 'never', ciAsOf: null, prNumber: null }));
    await reports().write(report({ sessionId: 'done' }));
    expect((await reports().awaitingCi('p')).map((r) => [r.sessionId, r.prNumber])).toEqual([
      ['never', null],
      ['s', 7],
    ]);
    const [, waiting] = await reports().awaitingCi('p');
    // CI computed for an end the report no longer has is not written.
    await reports().updateCi(
      { ...waiting!, endedAt: daysAgo(3) },
      {
        prOpenedAt: null,
        ciAsOf: daysAgo(0.1),
        ciRuns: 99,
        ciFailures: 0,
        failureKinds: { lint: 0, test: 0, build: 0, other: 0 },
        reworkRounds: 0,
        ciWaitSeconds: null,
      },
    );
    expect((await reports().awaitingCi('p')).map((r) => r.sessionId)).toEqual(['never', 's']);
    await reports().updateCi(waiting!, {
      prOpenedAt: daysAgo(1),
      ciAsOf: daysAgo(0.1),
      ciRuns: 6,
      ciFailures: 2,
      failureKinds: { lint: 1, test: 1, build: 0, other: 0 },
      reworkRounds: 2,
      ciWaitSeconds: 900,
    });
    expect((await reports().awaitingCi('p')).map((r) => r.sessionId)).toEqual(['never']);
    const [stored] = (await reports().list('p', new Date(0))).filter((r) => r.sessionId === 's');
    expect(stored).toMatchObject({ outcome: 'merged', turns: 3, ciRuns: 6, reworkRounds: 2 });
  });

  it('keeps 90 days of reports', async () => {
    await reports().write(report({ sessionId: 'old', endedAt: daysAgo(91) }));
    await reports().write(report());
    expect((await reports().list('p', new Date(0))).map((r) => r.sessionId)).toEqual(['s']);
    await reports().prune();
    const { rows } = await sql`select session_id from session_process_reports`.execute(ctx.db);
    expect(rows).toEqual([{ session_id: 's' }]);
  });

  it('reads turn boundaries only, in order, and nothing once the session is gone', async () => {
    await ctx.store.appendEvent('s', { t: 'prompt', text: 'secret question' });
    await ctx.store.appendEvent('s', { t: 'prompt', text: 'also this', steered: true });
    await ctx.store.appendEvent('s', {
      t: 'result',
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 },
      stopReason: 'end_turn',
    } as never);
    const timeline = await reports().timeline('s');
    expect(timeline?.events.map((e) => [e.type, e.steered])).toEqual([
      ['prompt', false],
      ['prompt', true],
      ['result', false],
    ]);
    // Only times and kinds leave the event log, never the prompt text.
    expect(JSON.stringify(timeline)).not.toContain('secret');
    expect(await reports().timeline('missing')).toBeUndefined();
  });
});
