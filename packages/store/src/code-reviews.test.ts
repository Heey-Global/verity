import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import {
  CodeReviewAwaitingDecisionError,
  CodeReviewRunningError,
  type CodeReviewStart,
} from './code-reviews.js';
import { EventStore } from './store.js';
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
  await ctx.store.createProject({
    id: 'p',
    owner: 'team',
    repo: 'p',
    containerName: 'p',
    state: 'active',
  });
  await ctx.store.createSession({ sessionId: 's', worktree: '/wt/s', model: 'test' });
  await ctx.store.createSession({ sessionId: 't', worktree: '/wt/t', model: 'test' });
});

const start = (over: Partial<CodeReviewStart> = {}): CodeReviewStart => ({
  projectId: 'p',
  repositoryId: 'default:p',
  sessionId: 's',
  branch: 'feat/filters',
  baseSha: 'b'.repeat(40),
  headSha: 'a'.repeat(40),
  backend: 'claude',
  diffBytes: 1200,
  ...over,
});

const high = {
  id: 'F1',
  severity: 'HIGH' as const,
  file: 'src/auth.ts',
  line: 42,
  text: 'Expiry unchecked',
};

it('numbers rounds per branch until a review clears, then starts again', async () => {
  const reviews = ctx.store.codeReviews;
  const first = await reviews.start(start());
  expect(first).toMatchObject({ round: 1, previousId: null, state: 'running' });
  await reviews.finish(first.id, { state: 'changes_requested', findings: [high] });

  const second = await reviews.start(start({ headSha: 'c'.repeat(40) }));
  expect(second).toMatchObject({ round: 2, previousId: first.id });
  await reviews.finish(second.id, { state: 'passed' });

  // Passing ends the count: the branch's next change starts at round 1.
  const third = await reviews.start(start({ headSha: 'd'.repeat(40) }));
  expect(third).toMatchObject({ round: 1, previousId: null });

  // Another branch counts on its own.
  await reviews.finish(third.id, { state: 'changes_requested' });
  const other = await reviews.start(start({ branch: 'feat/other', sessionId: 't' }));
  expect(other.round).toBe(1);
});

it('runs one review per session at a time', async () => {
  const running = await ctx.store.codeReviews.start(start());
  await expect(ctx.store.codeReviews.start(start())).rejects.toBeInstanceOf(CodeReviewRunningError);
  // Two starts at once: exactly one wins, the other sees it running.
  await ctx.store.codeReviews.finish(running.id, { state: 'failed', error: 'stopped' });
  const results = await Promise.allSettled([
    ctx.store.codeReviews.start(start()),
    ctx.store.codeReviews.start(start()),
  ]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
});

it('keeps findings, triage and secret places, and survives a restart', async () => {
  const review = await ctx.store.codeReviews.start(start());
  await ctx.store.codeReviews.finish(review.id, {
    state: 'changes_requested',
    findings: [high],
    model: 'opus',
  });
  await ctx.store.codeReviews.triage(review.id, [
    { findingId: 'F1', verdict: 'declined', reason: 'Checked by the caller' },
  ]);
  const reopened = new EventStore(ctx.db);
  expect(await reopened.codeReviews.get(review.id)).toMatchObject({
    findings: [high],
    triage: [{ findingId: 'F1', verdict: 'declined', reason: 'Checked by the caller' }],
    model: 'opus',
  });
  expect(
    await reopened.codeReviews.latestForRange('p', 'default:p', 'b'.repeat(40), 'a'.repeat(40)),
  ).toMatchObject({
    id: review.id,
  });
  expect(await reopened.codeReviews.latestForSession('s')).toMatchObject({ id: review.id });
});

it('never lets a person pass over a secret-scan finding', async () => {
  const review = await ctx.store.codeReviews.start(start());
  await ctx.store.codeReviews.finish(review.id, {
    state: 'secrets_found',
    secretFindings: [{ rule: 'github-pat', file: '.env', line: 1, commit: 'a'.repeat(40) }],
  });
  expect(
    await ctx.store.codeReviews.override(review.id, { userId: 'u', reason: 'ok' }),
  ).toBeUndefined();
  // The agent's triage cannot touch it either.
  expect(await ctx.store.codeReviews.triage(review.id, [])).toBeUndefined();
  expect((await ctx.store.codeReviews.get(review.id))?.state).toBe('secrets_found');
});

it('never lets a person pass a dispute that also matched a secret', async () => {
  const review = await ctx.store.codeReviews.start(start());
  await ctx.store.codeReviews.finish(review.id, {
    state: 'disputed',
    findings: [high],
    secretFindings: [{ rule: 'github-pat', file: '.env', line: 1, commit: 'a'.repeat(40) }],
  });
  expect(
    await ctx.store.codeReviews.override(review.id, { userId: 'u', reason: 'ok' }),
  ).toBeUndefined();
});

it('records who passed a disputed review and why', async () => {
  const review = await ctx.store.codeReviews.start(start());
  await ctx.store.codeReviews.finish(review.id, { state: 'disputed', findings: [high] });
  expect(
    await ctx.store.codeReviews.override(review.id, { userId: 'u', reason: 'Agent is right' }),
  ).toMatchObject({
    state: 'overridden',
    overriddenBy: 'u',
    overrideReason: 'Agent is right',
  });
  // An overridden review clears the branch: the next one starts at round 1.
  expect((await ctx.store.codeReviews.start(start({ headSha: 'e'.repeat(40) }))).round).toBe(1);
});

it('never lets the triage of the agent change the state of a review', async () => {
  const review = await ctx.store.codeReviews.start(start());
  await ctx.store.codeReviews.finish(review.id, { state: 'disputed', findings: [high] });
  // A dispute is a person's to decide; the agent's triage does not reach it.
  expect(
    await ctx.store.codeReviews.triage(review.id, [{ findingId: 'F1', verdict: 'declined' }]),
  ).toBeUndefined();
  expect((await ctx.store.codeReviews.get(review.id))?.state).toBe('disputed');
});

it('finds a review only for the exact range it saw', async () => {
  const review = await ctx.store.codeReviews.start(start());
  await ctx.store.codeReviews.finish(review.id, { state: 'passed' });
  expect(
    await ctx.store.codeReviews.latestForRange('p', 'default:p', 'c'.repeat(40), 'a'.repeat(40)),
  ).toBeUndefined();
});

it('lets a person pass a review that failed, but takes no triage for it', async () => {
  const failed = await ctx.store.codeReviews.start(start());
  await ctx.store.codeReviews.finish(failed.id, { state: 'failed', error: 'provider down' });
  expect(await ctx.store.codeReviews.triage(failed.id, [])).toBeUndefined();
  // A review this Server cannot complete would hold the head for good otherwise.
  expect(
    await ctx.store.codeReviews.override(failed.id, { userId: 'u', reason: 'Passed' }),
  ).toMatchObject({ state: 'overridden', overriddenBy: 'u' });
  expect(await ctx.store.codeReviews.clearedHeads('p', 'default:p', [failed.headSha])).toEqual(
    new Set([failed.headSha]),
  );
});

it('passes a failed review only while no later review of its commit exists', async () => {
  const reviews = ctx.store.codeReviews;
  const failed = await reviews.start(start());
  await reviews.finish(failed.id, { state: 'failed', error: 'export failed' });
  // The agent ran it again, and this time the secret scan matched.
  const later = await reviews.start(start());
  await reviews.finish(later.id, {
    state: 'secrets_found',
    secretFindings: [{ rule: 'github-pat', file: '.env', line: 1, commit: later.headSha }],
  });
  // A card still showing the failed run must not clear the commit.
  expect(await reviews.override(failed.id, { userId: 'u', reason: 'Passed' })).toBeUndefined();
  expect(await reviews.clearedHeads('p', 'default:p', [failed.headSha])).toEqual(new Set());
});

it('clears no commit a later review found a secret in', async () => {
  const reviews = ctx.store.codeReviews;
  const passed = await reviews.start(start());
  await reviews.finish(passed.id, { state: 'passed' });
  expect(await reviews.clearedHeads('p', 'default:p', [passed.headSha])).toEqual(
    new Set([passed.headSha]),
  );
  const later = await reviews.start(start());
  await reviews.finish(later.id, {
    state: 'secrets_found',
    secretFindings: [{ rule: 'github-pat', file: '.env', line: 1, commit: later.headSha }],
  });
  expect(await reviews.clearedHeads('p', 'default:p', [passed.headSha])).toEqual(new Set());
});

it('lets no person pass plain changes', async () => {
  const changes = await ctx.store.codeReviews.start(start({ headSha: 'f'.repeat(40) }));
  await ctx.store.codeReviews.finish(changes.id, { state: 'changes_requested', findings: [high] });
  // Requested changes are the agent's to fix or decline, not a person's to wave through.
  expect(
    await ctx.store.codeReviews.override(changes.id, { userId: 'u', reason: 'skip' }),
  ).toBeUndefined();
});

it('counts rounds once when two sessions start on the same branch at once', async () => {
  const first = await ctx.store.codeReviews.start(start());
  await ctx.store.codeReviews.finish(first.id, { state: 'changes_requested' });
  const both = await Promise.all([
    ctx.store.codeReviews.start(start({ headSha: '1'.repeat(40) })),
    ctx.store.codeReviews.start(start({ sessionId: 't', headSha: '2'.repeat(40) })),
  ]);
  expect(both.map((review) => review.round).sort()).toEqual([2, 3]);
});

it('keeps the receipt when its session is deleted', async () => {
  const review = await ctx.store.codeReviews.start(start({ sessionId: 't' }));
  await ctx.store.codeReviews.finish(review.id, { state: 'disputed', findings: [high] });
  await ctx.store.codeReviews.override(review.id, { userId: 'u', reason: 'Agent is right' });
  await ctx.store.deleteSession('t');
  expect(await ctx.store.codeReviews.get(review.id)).toMatchObject({
    sessionId: null,
    state: 'overridden',
    overriddenBy: 'u',
  });
});

it('refuses a cleared receipt that carries a secret-scan match', async () => {
  const review = await ctx.store.codeReviews.start(start());
  await expect(
    ctx.store.codeReviews.finish(review.id, {
      state: 'passed',
      secretFindings: [{ rule: 'github-pat', file: '.env', line: 1, commit: 'a'.repeat(40) }],
    }),
  ).rejects.toThrow();
});

it('does not change a review that already ended', async () => {
  const review = await ctx.store.codeReviews.start(start());
  await ctx.store.codeReviews.finish(review.id, { state: 'passed' });
  expect(await ctx.store.codeReviews.finish(review.id, { state: 'failed' })).toBeUndefined();
  expect((await ctx.store.codeReviews.get(review.id))?.state).toBe('passed');
});

it('ends reviews a stopped Server left running', async () => {
  const review = await ctx.store.codeReviews.start(start());
  // A review started after this Server came up is another process's, still live.
  expect(await ctx.store.codeReviews.failRunning('Server restarted', new Date(0))).toBe(0);
  expect(
    await ctx.store.codeReviews.failRunning('Server restarted', new Date(Date.now() + 60_000)),
  ).toBe(1);
  expect(await ctx.store.codeReviews.get(review.id)).toMatchObject({
    state: 'failed',
    error: 'Server restarted',
  });
  // The session can review again, and the review that could not run used up no round.
  await expect(ctx.store.codeReviews.start(start())).resolves.toMatchObject({ round: 1 });
});

it('starts no further round while a person has to decide', async () => {
  for (const state of ['disputed', 'round_limit'] as const) {
    const review = await ctx.store.codeReviews.start(start({ branch: `feat/${state}` }));
    await ctx.store.codeReviews.finish(review.id, { state, findings: [high] });
    await expect(
      ctx.store.codeReviews.start(start({ branch: `feat/${state}`, headSha: 'f'.repeat(40) })),
    ).rejects.toBeInstanceOf(CodeReviewAwaitingDecisionError);
  }
});

it('reports a branch that waits for a person until a person decided', async () => {
  const reviews = ctx.store.codeReviews;
  const branch = {
    projectId: start().projectId,
    repositoryId: start().repositoryId,
    branch: 'feat/wait',
  };
  const review = await reviews.start(start({ branch: 'feat/wait' }));
  await reviews.finish(review.id, { state: 'disputed', findings: [high] });
  // Neither another session on the branch starts a further round.
  await expect(
    reviews.start(start({ branch: 'feat/wait', sessionId: 't' })),
  ).rejects.toBeInstanceOf(CodeReviewAwaitingDecisionError);
  expect(
    await reviews.awaitingDecision(branch.projectId, branch.repositoryId, branch.branch),
  ).toMatchObject({
    id: review.id,
  });
  await reviews.override(review.id, { userId: 'u', reason: 'Agent is right' });
  expect(
    await reviews.awaitingDecision(branch.projectId, branch.repositoryId, branch.branch),
  ).toBeUndefined();
  expect((await reviews.start(start({ branch: 'feat/wait', headSha: 'e'.repeat(40) }))).round).toBe(
    1,
  );
});

it('keeps the diff size a review reports, and leaves it when none is given', async () => {
  const reviews = ctx.store.codeReviews;
  const sized = await reviews.start(start({ branch: 'feat/size' }));
  await reviews.finish(sized.id, { state: 'passed', diffBytes: 4096 });
  expect((await reviews.get(sized.id))?.diffBytes).toBe(4096);
  const unsized = await reviews.start(
    start({ branch: 'feat/unsized', sessionId: 't', diffBytes: 7 }),
  );
  await reviews.finish(unsized.id, { state: 'failed', error: 'x' });
  expect((await reviews.get(unsized.id))?.diffBytes).toBe(7);
});

it('sends a waiting review back for another round, recorded with the person', async () => {
  const reviews = ctx.store.codeReviews;
  const review = await reviews.start(start({ branch: 'feat/back' }));
  await reviews.finish(review.id, {
    state: 'round_limit',
    findings: [high],
  });
  expect(await reviews.reopen(review.id, { userId: 'u' })).toMatchObject({
    state: 'changes_requested',
    overriddenBy: 'u',
    triage: [],
  });
  // The branch continues with the next round, past the limit that stopped it.
  const next = await reviews.start(start({ branch: 'feat/back', headSha: 'e'.repeat(40) }));
  expect(next).toMatchObject({ round: 2, previousId: review.id });
  // Only a review that waits for a person can be sent back.
  await reviews.finish(next.id, { state: 'passed' });
  expect(await reviews.reopen(next.id, { userId: 'u' })).toBeUndefined();
});

it('clears a head only by a passed or overridden receipt of the same repository', async () => {
  const reviews = ctx.store.codeReviews;
  const [passedHead, overriddenHead, disputedHead, runningHead] = ['1', '2', '3', '4'].map((c) =>
    c.repeat(40),
  ) as [string, string, string, string];
  const passed = await reviews.start(start({ headSha: passedHead }));
  await reviews.finish(passed.id, { state: 'passed' });
  const disputed = await reviews.start(start({ headSha: overriddenHead }));
  await reviews.finish(disputed.id, { state: 'disputed', findings: [high] });
  await reviews.override(disputed.id, { userId: 'u', reason: 'false positive' });
  const pending = await reviews.start(
    start({ sessionId: 't', branch: 'b2', headSha: disputedHead }),
  );
  await reviews.finish(pending.id, { state: 'disputed', findings: [high] });
  await reviews.start(start({ branch: 'b3', headSha: runningHead }));

  const cleared = await reviews.clearedHeads('p', 'default:p', [
    passedHead,
    overriddenHead,
    disputedHead,
    runningHead,
  ]);
  // A dispute nobody decided and a review still running clear nothing.
  expect([...cleared].sort()).toEqual([passedHead, overriddenHead]);
  // A receipt of another repository of the project says nothing about this one.
  expect(await reviews.clearedHeads('p', 'repo:other', [passedHead])).toEqual(new Set());
  expect(await reviews.clearedHeads('p', 'default:p', [])).toEqual(new Set());
});
