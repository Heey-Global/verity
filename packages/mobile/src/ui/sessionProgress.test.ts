import { describe, expect, it } from 'vitest';
import type { MockupReview } from '../api.js';
import type { PlanView } from './plan.js';
import type { Row } from './transcriptRows.js';
import {
  fixPrompt,
  openTaskList,
  reviewPrompt,
  pullRequestPhases,
  pullRequestProgressStatus,
  sessionProgress,
  type ProgressPhaseId,
  type ProgressPullRequest,
  type ProgressReview,
  type SessionProgressInput,
} from './sessionProgress.js';

const checks = (completed: number, total: number, failed = 0) => ({
  completed,
  total,
  successful: completed - failed,
  failed,
  pending: total - completed,
});

const pr = (over: Partial<ProgressPullRequest> = {}): ProgressPullRequest => ({
  number: 3583,
  title: 'Export reviews',
  url: 'https://github.com/o/r/pull/3583',
  phase: 'open',
  pipeline: 'success',
  mergeable: true,
  viewerCanMerge: true,
  checks: checks(41, 41),
  repository: { name: 'verity', isDefault: true },
  ...over,
});

const input = (
  over: Partial<SessionProgressInput<ProgressPullRequest>> = {},
): SessionProgressInput<ProgressPullRequest> => ({
  pullRequests: [],
  planning: undefined,
  planWaiting: false,
  mockups: undefined,
  todo: null,
  working: false,
  branchPullRequest: undefined,
  ...over,
});

const todo = {
  entries: [
    { content: 'Add the table', status: 'completed' as const },
    { content: 'Adding filters', status: 'in_progress' as const },
    { content: 'Write tests', status: 'pending' as const },
  ],
  completed: 1,
  current: 'Adding filters',
};

const mockups = (state: MockupReview['state'], verdicts: string[]): MockupReview => ({
  state,
  revision: 3,
  screens: verdicts.map((verdict, index) => ({
    name: `Screen ${String(index)}`,
    attachment: 'a',
    mediaType: 'image/png',
    width: 1,
    height: 1,
    verdict: verdict as MockupReview['screens'][number]['verdict'],
  })),
});

function lane(view: ReturnType<typeof sessionProgress>): Record<ProgressPhaseId, string> {
  return Object.fromEntries(view!.phases.map((phase) => [phase.id, phase.state])) as Record<
    ProgressPhaseId,
    string
  >;
}

describe('sessionProgress', () => {
  it('shows nothing for a conversation without plan, task list or pull request', () => {
    expect(sessionProgress(input())).toBeNull();
    // Answering a question is work, but not a change worth a progress bar.
    expect(sessionProgress(input({ working: true }))).toBeNull();
  });

  it('follows the task list while there is no pull request yet', () => {
    const view = sessionProgress(input({ working: true, todo }))!;
    expect(view.title).toBe('Adding filters');
    expect(view.meta).toBe('Task 2 of 3');
    expect(lane(view)).toMatchObject({ plan: 'skipped', code: 'active', review: 'pending' });
    expect(view.needs).toEqual([]);
  });

  it('waits on the plan phase while mockups are presented', () => {
    const view = sessionProgress(
      input({ planning: 'active', mockups: mockups('pending', ['open', 'approved']) }),
    )!;
    expect(view.title).toBe('Mockups ready');
    expect(lane(view).plan).toBe('waiting');
    expect(view.needs).toEqual([
      { kind: 'mockups', title: 'Mockups · 2 screens', subtitle: '1 approved · 1 to review' },
    ]);
  });

  it('keeps the mockups line once every screen is marked', () => {
    const view = sessionProgress(input({ mockups: mockups('pending', ['approved']) }))!;
    expect(view.needs).toEqual([
      { kind: 'mockups', title: 'Mockups · 1 screen', subtitle: '1 approved' },
    ]);
  });

  it('keeps revising mockups in the lane but asks nothing of the person', () => {
    const view = sessionProgress(input({ mockups: mockups('revising', ['discarded']) }))!;
    expect(view.title).toBe('Revising mockups');
    expect(view.needs).toEqual([]);
  });

  describe('a plan with mockups stays in Plan until their review ends', () => {
    // "Build mockups" accepts the plan, but no code is written yet: a lane that
    // moved on to Code here would promise work that only "Implement plan" starts.
    const accepted = { planning: 'implemented' as const, planMockups: 3 };

    it('is active in Plan while the agent builds the mockups', () => {
      const view = sessionProgress(input({ ...accepted, working: true }))!;
      expect(lane(view)).toMatchObject({ plan: 'active', code: 'pending' });
      expect([view.title, view.meta, view.tone]).toEqual(['Building mockups', '3 screens', 'busy']);
    });

    it('stays in Plan, quiet, when the agent stopped before presenting them', () => {
      const view = sessionProgress(input(accepted))!;
      expect(lane(view)).toMatchObject({ plan: 'active', code: 'pending' });
      expect([view.title, view.tone]).toEqual(['Mockups planned', 'muted']);
    });

    it('waits in Plan during review and revision', () => {
      for (const state of ['pending', 'revising'] as const) {
        const view = sessionProgress(input({ ...accepted, mockups: mockups(state, ['open']) }))!;
        expect(lane(view)).toMatchObject({ plan: 'waiting', code: 'pending' });
      }
    });

    it('hands over to Code once the review ended', () => {
      const view = sessionProgress(
        input({ ...accepted, mockups: mockups('approved', ['approved']), working: true, todo }),
      )!;
      expect(lane(view)).toMatchObject({ plan: 'done', code: 'active' });
      expect(view.title).toBe('Adding filters');
    });

    it('leaves Plan once a pull request exists, even without a closed review', () => {
      const view = sessionProgress(input({ ...accepted, pullRequests: [pr()] }))!;
      expect(lane(view).plan).toBe('done');
    });

    it('treats an accepted plan without mockups as implemented right away', () => {
      const view = sessionProgress(input({ planning: 'implemented', working: true, todo }))!;
      expect(lane(view)).toMatchObject({ plan: 'done', code: 'active' });
    });
  });

  it('puts the merge button only in the line above, never in the lane', () => {
    const ready = pr();
    const view = sessionProgress(input({ pullRequests: [ready], planning: 'implemented' }))!;
    expect(view.title).toBe('Ready to merge');
    expect(lane(view)).toEqual({
      plan: 'done',
      code: 'done',
      review: 'done',
      ci: 'done',
      merge: 'ready',
      release: 'pending',
    });
    expect(view.needs).toEqual([{ kind: 'merge', pullRequest: ready }]);
  });

  it('marks CI red and offers the agent the fix while it is idle', () => {
    const failing = pr({ pipeline: 'failure', mergeable: false, checks: checks(41, 41, 2) });
    const view = sessionProgress(input({ pullRequests: [failing] }))!;
    expect(view.title).toBe('CI failed');
    expect(view.meta).toBe('#3583 · 2 failed');
    expect(lane(view).ci).toBe('failed');
    expect(view.needs).toEqual([{ kind: 'fix', pullRequest: failing, reason: 'ci_failed' }]);
  });

  it('keeps the last round faint while the agent works on the same pull request again', () => {
    const failing = pr({ pipeline: 'failure', mergeable: false, checks: checks(41, 41, 2) });
    const view = sessionProgress(
      input({ pullRequests: [failing], working: true, todo, branchPullRequest: 3583 }),
    )!;
    expect(lane(view)).toMatchObject({
      code: 'active',
      review: 'pending',
      ci: 'earlier-failed',
      merge: 'pending',
    });
    expect(view.meta).toBe('Task 2 of 3 · #3583');
    // The agent is on it: no "Fix" for the person.
    expect(view.needs).toEqual([]);
  });

  it('shows CI running while checks run, even while the agent works', () => {
    const running = pr({ pipeline: 'running', mergeable: null, checks: checks(26, 41) });
    const view = sessionProgress(
      input({ pullRequests: [running], working: true, todo, branchPullRequest: 3583 }),
    )!;
    expect(view.title).toBe('CI running');
    expect(view.meta).toBe('#3583 · 26/41');
    expect(lane(view).ci).toBe('active');
  });

  it('reads a conflict as a red merge phase naming the base branch', () => {
    const conflict = pr({
      pipeline: 'unknown',
      mergeable: false,
      mergeState: 'dirty',
      baseRef: 'main',
      checks: checks(0, 0),
    });
    const view = sessionProgress(input({ pullRequests: [conflict] }))!;
    expect(view.title).toBe('Merge conflict');
    expect(view.meta).toBe('#3583 · main');
    expect(lane(view).merge).toBe('failed');
    expect(view.needs).toEqual([{ kind: 'fix', pullRequest: conflict, reason: 'conflict' }]);
  });

  it('follows a merge through its release', () => {
    const merged = pr({ phase: 'merged', pipeline: 'running', checks: checks(2, 3) });
    const running = sessionProgress(input({ pullRequests: [merged] }))!;
    expect(running.title).toBe('Release running');
    expect(lane(running)).toMatchObject({ ci: 'done', merge: 'done', release: 'active' });

    const none = sessionProgress(
      input({ pullRequests: [pr({ phase: 'merged', pipeline: 'unknown', checks: checks(0, 0) })] }),
    )!;
    expect(none.title).toBe('Merged');
    expect(lane(none).release).toBe('skipped');
  });

  it('puts a failed release first, ahead of every other need', () => {
    const released = pr({
      number: 3581,
      phase: 'merged',
      pipeline: 'failure',
      checks: checks(3, 3, 1),
    });
    const ready = pr({ number: 3583 });
    const view = sessionProgress(
      input({
        pullRequests: [ready, released],
        mockups: mockups('pending', ['open']),
        working: true,
        todo,
      }),
    )!;
    expect(view.needs.map((need) => need.kind)).toEqual(['release', 'mockups', 'merge']);
  });

  it("does not mistake an earlier open pull request for the agent's new work", () => {
    // The session's branch has no pull request yet: the agent works on something
    // new, and the conflict on the earlier pull request is the person's to hand over.
    const conflict = pr({
      number: 3584,
      pipeline: 'unknown',
      mergeable: false,
      mergeState: 'dirty',
    });
    const view = sessionProgress(input({ pullRequests: [conflict], working: true, todo }))!;
    expect(view.pullRequest).toBeUndefined();
    expect(view.title).toBe('Adding filters');
    expect(view.needs).toEqual([{ kind: 'fix', pullRequest: conflict, reason: 'conflict' }]);
  });

  it('leaves the finished pull request out of the lane once the agent starts something new', () => {
    const merged = pr({ phase: 'merged', pipeline: 'success' });
    const view = sessionProgress(input({ pullRequests: [merged], working: true, todo }))!;
    expect(view.pullRequest).toBeUndefined();
    expect(view.title).toBe('Adding filters');
  });

  it('follows the newest open pull request of the project repository', () => {
    const older = pr({ number: 3582, pipeline: 'running', mergeable: null });
    const newer = pr({ number: 3585, pipeline: 'running', mergeable: null });
    const other = pr({ number: 99, repository: { name: 'api', isDefault: false } });
    const view = sessionProgress(input({ pullRequests: [other, older, newer] }))!;
    expect(view.pullRequest).toBe(newer);
  });

  it('groups pull requests by who has to act', () => {
    const view = sessionProgress(
      input({
        pullRequests: [
          pr({ number: 1, phase: 'merged', pipeline: 'failure', checks: checks(1, 1, 1) }),
          pr({ number: 2, mergeState: 'dirty', mergeable: false, pipeline: 'unknown' }),
          pr({ number: 3 }),
          pr({ number: 4, phase: 'merged', pipeline: 'running', checks: checks(1, 3) }),
          pr({ number: 5, phase: 'merged', pipeline: 'success' }),
        ],
      }),
    )!;
    expect(view.groups.map((group) => [group.id, group.pullRequests.map((p) => p.number)])).toEqual(
      [
        ['for-you', [3, 1]],
        ['needs-fixing', [2]],
        ['running', [4]],
        ['done', [5]],
      ],
    );
  });
});

describe('sessionProgress keeps what the person must do', () => {
  it('does not start a round on the branch pull request for a question', () => {
    const ready = pr();
    const view = sessionProgress(
      input({ pullRequests: [ready], working: true, branchPullRequest: 3583 }),
    )!;
    expect(view.title).toBe('Ready to merge');
    expect(lane(view)).toMatchObject({ code: 'done', ci: 'done', merge: 'ready' });
  });

  it('shows nothing once a plan is done and nothing else is left', () => {
    expect(sessionProgress(input({ planning: 'implemented' }))).toBeNull();
    expect(sessionProgress(input({ mockups: mockups('approved', ['approved']) }))).toBeNull();
  });

  it('keeps the bar and its merge while the agent answers a question', () => {
    // No task list, no plan: the agent is not on new work, so the lane keeps the
    // pull request and the merge stays reachable instead of the bar vanishing.
    const ready = pr();
    const idle = sessionProgress(input({ pullRequests: [ready] }))!;
    const busy = sessionProgress(input({ pullRequests: [ready], working: true }))!;
    expect(busy.needs).toEqual([{ kind: 'merge', pullRequest: ready }]);
    // Starting or ending a turn does not move the lane.
    expect(busy.pullRequest).toBe(idle.pullRequest);
    expect(busy.title).toBe(idle.title);
  });

  it('shows a held merge instead of an endless check', () => {
    const maintainer = pr({ viewerCanMerge: false });
    const protectedPr = pr({ number: 3584, mergeable: false, mergeState: 'blocked' });
    const unreadable = pr({ number: 3585, pipeline: 'unknown', mergeable: null });
    for (const [held, text] of [
      [maintainer, 'Maintainer must merge'],
      [protectedPr, 'Merge blocked'],
      [unreadable, 'Status unavailable'],
    ] as const) {
      const view = sessionProgress(input({ pullRequests: [held] }))!;
      expect(view.title).toBe(text);
      expect(pullRequestProgressStatus(held).text).toBe(text);
      // The line carries its control: No merge access, Blocked or Refresh.
      expect(view.needs).toEqual([{ kind: 'merge', pullRequest: held }]);
      expect(view.groups[0]?.id).toBe('for-you');
    }
  });

  it('keeps the pull request phases while mockups wait for review', () => {
    // The line above says "Ready to merge" for the same pull request; the lane
    // must not read pending beneath it.
    const ready = pr();
    const view = sessionProgress(
      input({
        pullRequests: [ready],
        branchPullRequest: 3583,
        mockups: mockups('pending', ['open']),
      }),
    )!;
    expect(view.title).toBe('Mockups ready');
    expect(lane(view)).toMatchObject({ plan: 'waiting', ci: 'done', merge: 'ready' });
    expect(view.needs.map((need) => need.kind)).toEqual(['mockups', 'merge']);
  });

  it('starts a new round only on the pull request of the session branch', () => {
    const earlier = pr({
      number: 3584,
      pipeline: 'failure',
      mergeable: false,
      checks: checks(1, 1, 1),
    });
    const view = sessionProgress(input({ pullRequests: [earlier], working: true }))!;
    expect(view.title).toBe('CI failed');
    expect(view.needs).toEqual([{ kind: 'fix', pullRequest: earlier, reason: 'ci_failed' }]);
  });
});

describe('openTaskList', () => {
  const plan = (plan: PlanView): Row => ({
    kind: 'plan',
    message: {} as never,
    plan,
    latest: true,
  });
  const user: Row = { kind: 'message', message: { kind: 'user-text' } as never };

  it("reads the open task list of the agent's latest turn", () => {
    expect(openTaskList([user, plan(todo)])).toBe(todo);
  });

  it("drops a list left unfinished before the person's last message", () => {
    // An abandoned list would otherwise hold the lane on old work for good.
    expect(openTaskList([plan(todo), user])).toBeNull();
  });

  it('drops a finished list', () => {
    const done = { ...todo, completed: 3, current: null };
    expect(openTaskList([user, plan(done)])).toBeNull();
  });
});

describe('a round on the branch pull request', () => {
  it('withholds merge and Fix only while the agent runs', () => {
    const failing = pr({ pipeline: 'failure', mergeable: false, checks: checks(41, 41, 2) });
    const base = { pullRequests: [failing], todo, branchPullRequest: 3583 };
    const running = sessionProgress(input({ ...base, working: true }))!;
    expect(lane(running)).toMatchObject({ code: 'active', ci: 'earlier-failed' });
    expect(running.needs).toEqual([]);
    // A task list left unfinished after the turn keeps nothing from the person.
    const idle = sessionProgress(input({ ...base, working: false }))!;
    expect(idle.title).toBe('CI failed');
    expect(idle.needs).toEqual([{ kind: 'fix', pullRequest: failing, reason: 'ci_failed' }]);
  });

  it('offers the merge again once the turn ended', () => {
    const ready = pr();
    const base = { pullRequests: [ready], todo, branchPullRequest: 3583 };
    expect(sessionProgress(input({ ...base, working: true }))!.needs).toEqual([]);
    expect(sessionProgress(input({ ...base, working: false }))!.needs).toEqual([
      { kind: 'merge', pullRequest: ready },
    ]);
  });
});

describe('one story per pull request', () => {
  it('offers no merge while the agent works on the branch pull request again', () => {
    const ready = pr();
    const view = sessionProgress(
      input({ pullRequests: [ready], todo, branchPullRequest: 3583, working: true }),
    )!;
    expect(lane(view).merge).toBe('pending');
    expect(view.needs).toEqual([]);
  });

  it('lets go of a merged branch pull request once new work starts', () => {
    const merged = pr({ phase: 'merged', pipeline: 'success' });
    const view = sessionProgress(
      input({ pullRequests: [merged], todo, branchPullRequest: 3583, working: true }),
    )!;
    expect(view.pullRequest).toBeUndefined();
    expect(view.title).toBe('Adding filters');
  });

  it('names a conflict first, in the lane and in the line alike', () => {
    const both = pr({
      pipeline: 'failure',
      mergeable: false,
      mergeState: 'dirty',
      checks: checks(41, 41, 2),
    });
    const view = sessionProgress(input({ pullRequests: [both] }))!;
    expect(view.title).toBe('Merge conflict');
    expect(pullRequestProgressStatus(both).text).toBe('Merge conflict');
    expect(view.needs).toEqual([{ kind: 'fix', pullRequest: both, reason: 'conflict' }]);
  });
});

describe('pullRequestPhases and status', () => {
  it('describes one pull request as CI · Merge · Release', () => {
    expect(pullRequestPhases(pr()).map((phase) => phase.label)).toEqual(['CI', 'Merge', 'Release']);
    expect(pullRequestProgressStatus(pr())).toEqual({ text: 'Ready to merge', tone: 'success' });
    expect(
      pullRequestProgressStatus(
        pr({ phase: 'merged', pipeline: 'failure', checks: checks(1, 1, 1) }),
      ),
    ).toEqual({ text: 'Release failed', tone: 'attention' });
  });

  it('names the pull request and what to do in the fix prompt', () => {
    expect(fixPrompt(pr({ baseRef: 'main' }), 'conflict')).toContain('#3583');
    expect(fixPrompt(pr({ baseRef: 'main' }), 'conflict')).toContain('conflicts with main');
    expect(fixPrompt(pr(), 'ci_failed')).toContain('CI failed');
  });
});

describe('the Server review in the bar', () => {
  const review = (
    state: NonNullable<SessionProgressInput<ProgressPullRequest>['review']>['state'],
    over: Partial<NonNullable<SessionProgressInput<ProgressPullRequest>['review']>> = {},
  ) => ({
    state,
    round: 2,
    roundLimit: 3,
    findings: [{ severity: 'HIGH' }, { severity: 'LOW' }],
    error: null,
    ...over,
  });

  it('shows a running review on the shield, before any pull request', () => {
    const view = sessionProgress(input({ review: review('running') }))!;
    expect(view).toMatchObject({
      glyph: 'review',
      tone: 'busy',
      title: 'Reviewing',
      meta: 'round 2 of 3',
    });
    expect(lane(view)).toMatchObject({ code: 'done', review: 'active' });
  });

  it('keeps a dispute in the bar, waiting for the person, even with nothing else to show', () => {
    const view = sessionProgress(input({ review: review('disputed') }))!;
    expect(view).toMatchObject({
      title: 'Review dispute',
      meta: 'round 2 of 3 · waiting for a decision',
      tone: 'muted',
    });
    expect(lane(view).review).toBe('waiting');
  });

  it('marks the round limit and the blocking points left', () => {
    const view = sessionProgress(input({ review: review('round_limit', { round: 3 }) }))!;
    expect(view).toMatchObject({
      title: 'Review limit reached',
      meta: '3 of 3 rounds · 1 blocking point open',
    });
    expect(
      sessionProgress(input({ review: review('changes_requested', { findings: [] }) }))!.meta,
    ).toBe('round 2 of 3');
    expect(sessionProgress(input({ review: review('round_limit', { round: 3 }) }))).toMatchObject({
      tone: 'attention',
    });
    expect(lane(view).review).toBe('failed');
  });

  it('reads findings the agent works on as its next round', () => {
    const view = sessionProgress(
      input({ review: review('changes_requested'), working: true, todo }),
    )!;
    expect(view).toMatchObject({ title: 'Adding filters', tone: 'busy', glyph: 'code' });
    expect(lane(view)).toMatchObject({ code: 'active', review: 'earlier-failed' });
  });

  it('counts a passed review done and leaves the pull request its line', () => {
    const view = sessionProgress(
      input({
        review: review('passed'),
        pullRequests: [pr({ pipeline: 'pending', checks: checks(3, 41) })],
      }),
    )!;
    expect(lane(view).review).toBe('done');
    expect(view.title).toBe('CI running');
    // A passed review alone, with nothing else going on, is no progress to show.
    expect(sessionProgress(input({ review: review('passed') }))).toBeNull();
  });

  it('keeps what the pull request asks of the person while the review decides the line', () => {
    const blocked = pr({ pipeline: 'failure', checks: checks(41, 41, 2) });
    const view = sessionProgress(
      input({ review: review('disputed'), pullRequests: [blocked], branchPullRequest: 3583 }),
    )!;
    expect(view.title).toBe('Review dispute');
    expect(view.needs.map((need) => need.kind)).toContain('fix');
  });

  it('reads a secret the agent removes as its next round', () => {
    const view = sessionProgress(input({ review: review('secrets_found'), working: true }))!;
    expect(view).toMatchObject({ title: 'Removing the secret', tone: 'busy' });
    expect(lane(view)).toMatchObject({ code: 'active', review: 'earlier-failed' });
  });
});

describe('a head without a Verity review', () => {
  const held = (over: Partial<ProgressPullRequest> = {}) =>
    pr({ headSha: 'd6e900ca392dc170a016f7944439aad2f9addd18', reviewHead: 'missing', ...over });
  const receipt = (state: 'running' | 'passed') => ({
    state,
    round: 1,
    roundLimit: 3,
    findings: [],
    error: null,
  });

  it('says Review missing instead of Ready to merge and asks the agent, not for a merge', () => {
    const missing = held();
    const view = sessionProgress(input({ pullRequests: [missing], planning: 'implemented' }))!;
    expect(view).toMatchObject({
      glyph: 'review',
      tone: 'attention',
      title: 'Review missing',
      meta: '#3583 · d6e900c has no Verity review',
    });
    expect(lane(view)).toMatchObject({ review: 'waiting', ci: 'done', merge: 'pending' });
    expect(view.needs).toEqual([{ kind: 'review', pullRequest: missing }]);
    expect(view.groups.map((group) => group.id)).toEqual(['for-you']);
  });

  it('offers Merge again once the head is cleared, and for an older server without the field', () => {
    for (const ready of [held({ reviewHead: 'cleared' }), held({ reviewHead: undefined })]) {
      const view = sessionProgress(input({ pullRequests: [ready] }))!;
      expect(view.title).toBe('Ready to merge');
      expect(view.needs).toEqual([{ kind: 'merge', pullRequest: ready }]);
    }
  });

  it('keeps the review phase open when an earlier head passed', () => {
    const view = sessionProgress(input({ pullRequests: [held()], review: receipt('passed') }))!;
    expect(view.title).toBe('Review missing');
    expect(lane(view).review).toBe('waiting');
  });

  it('shows the running review and asks nothing while it runs', () => {
    const view = sessionProgress(input({ pullRequests: [held()], review: receipt('running') }))!;
    expect(view.title).toBe('Reviewing');
    expect(view.needs).toEqual([]);
  });

  it("leaves a conflict or failed CI first: those are the agent's to fix", () => {
    const failing = held({ pipeline: 'failure', mergeable: false, checks: checks(41, 41, 2) });
    const view = sessionProgress(input({ pullRequests: [failing] }))!;
    expect(view.title).toBe('CI failed');
    expect(view.needs).toEqual([{ kind: 'fix', pullRequest: failing, reason: 'ci_failed' }]);
  });

  it('asks the agent to review exactly that head, with no command for the person to pass on', () => {
    const prompt = reviewPrompt(held());
    expect(prompt).toContain('#3583');
    expect(prompt).toContain('d6e900ca3');
    expect(prompt).toContain('verity review run');
  });
});

describe('the lane follows one branch', () => {
  const review = (over: Partial<ProgressReview> = {}): ProgressReview => ({
    state: 'running',
    round: 1,
    roundLimit: 3,
    findings: [],
    error: null,
    branch: 'feat/second',
    ...over,
  });
  const running = pr({
    number: 1,
    headRef: 'feat/first',
    pipeline: 'running',
    mergeable: null,
    checks: checks(3, 9),
  });
  const active = (view: ReturnType<typeof sessionProgress>) =>
    view!.phases.filter((phase) => phase.state === 'active').map((phase) => phase.id);

  it('marks only the review while CI of the same pull request still runs', () => {
    const view = sessionProgress(
      input({
        pullRequests: [running],
        branchPullRequest: 1,
        branch: 'feat/first',
        review: review({ branch: 'feat/first' }),
        working: true,
      }),
    );
    expect(view!.title).toBe('Reviewing');
    expect(view!.pullRequest).toBe(running);
    expect(active(view)).toEqual(['review']);
    // Gray would deny the CI the session list reports at the same time.
    expect(lane(view).ci).toBe('also-running');
    expect(view!.meta).toBe('round 1 of 3 · #1 CI running');
    const planning = sessionProgress(
      input({ pullRequests: [pr({ ...running, phase: 'merged' })], planning: 'active' }),
    )!;
    expect(lane(planning)).toMatchObject({ plan: 'active', release: 'also-running' });
    expect([planning.title, planning.meta]).toEqual(['Planning', '#1 Release running']);
  });

  describe('a review of the commit that replaces the head of the pull request', () => {
    const failed = pr({
      number: 1,
      headRef: 'feat/first',
      headSha: 'old',
      pipeline: 'failure',
      checks: checks(9, 9, 1),
    });
    const next = (over: Partial<ProgressReview> = {}, working = true, row = failed) =>
      sessionProgress(
        input({
          pullRequests: [row],
          branchPullRequest: 1,
          branch: 'feat/first',
          review: review({ branch: 'feat/first', headSha: 'new', ...over }),
          working,
        }),
      )!;

    it('keeps the failed CI of the old head faint and asks for no fix', () => {
      const view = next();
      expect(view.title).toBe('Reviewing');
      expect(lane(view)).toMatchObject({ code: 'done', review: 'active', ci: 'earlier-failed' });
      expect(view.needs).toEqual([]);
    });

    it('stays that way after the review passed, until the push', () => {
      const view = next({ state: 'passed' });
      expect(lane(view)).toMatchObject({ code: 'active', review: 'done', ci: 'earlier-failed' });
      expect(view.needs).toEqual([]);
    });

    it('offers the fix once the agent stopped, and for a review of the failed head itself', () => {
      for (const view of [
        next({}, false),
        next({ headSha: 'old' }),
        next({ headSha: undefined }),
      ]) {
        expect(lane(view).ci).toBe('failed');
        expect(view.needs.map((need) => need.kind)).toEqual(['fix']);
      }
    });

    it('offers the fix of a failed head that moved past its passed review', () => {
      const view = next({ state: 'passed' }, true, { ...failed, reviewHead: 'missing' });
      expect(lane(view).ci).toBe('failed');
      expect(view.needs.map((need) => need.kind)).toEqual(['fix']);
    });

    it('keeps the merge of a pull request that moved past its passed review', () => {
      const ready = pr({ number: 1, headRef: 'feat/first', headSha: 'old' });
      expect(next({ state: 'passed' }, true, ready).needs.map((need) => need.kind)).toEqual([
        'merge',
      ]);
      expect(next({}, true, ready).needs).toEqual([]);
    });
  });

  it('never marks two steps, whatever runs at once', () => {
    const merged = pr({ ...running, phase: 'merged' });
    for (const pullRequests of [[], [running], [merged]])
      for (const planning of [undefined, 'active' as const, 'implemented' as const])
        for (const state of ['running', 'changes_requested', 'passed'] as const)
          for (const branch of ['feat/first', 'feat/second'])
            for (const list of [null, todo]) {
              const view = sessionProgress(
                input({
                  pullRequests,
                  planning,
                  review: review({ state }),
                  branch,
                  todo: list,
                  working: true,
                  branchWork: true,
                }),
              );
              expect(active(view).length).toBeLessThanOrEqual(1);
            }
  });

  it('keeps the first pull request out of the review of a second branch', () => {
    const view = sessionProgress(
      input({
        pullRequests: [running],
        // The Server names the session's newest open pull request, on any branch.
        branchPullRequest: 1,
        branch: 'feat/second',
        review: review(),
      }),
    )!;
    expect(view.pullRequest).toBeUndefined();
    expect(lane(view)).toMatchObject({ review: 'active', ci: 'pending' });
    expect(view.groups.map((group) => group.id)).toEqual(['running']);
  });

  it('does not claim Released for a branch whose pull request is not known yet', () => {
    const released = pr({ number: 1, headRef: 'feat/first', phase: 'merged' });
    const view = sessionProgress(
      input({ pullRequests: [released], branch: 'feat/second', branchWork: true, working: true }),
    )!;
    expect(view.pullRequest).toBeUndefined();
    expect(view.meta).toBe('No pull request yet');
    expect(lane(view)).toMatchObject({ code: 'active', release: 'pending' });
    // Back on a branch without work, the last release stays visible.
    expect(sessionProgress(input({ pullRequests: [released], branch: 'main' }))!.title).toBe(
      'Released',
    );
  });

  it('shows the bar from the first commit through the review to the pull request', () => {
    const base = { branch: 'feat/second', branchWork: true, working: true };
    expect(active(sessionProgress(input(base)))).toEqual(['code']);
    const passed = sessionProgress(input({ ...base, review: review({ state: 'passed' }) }))!;
    expect(passed).toMatchObject({ title: 'Review passed', meta: 'No pull request yet' });
    expect(lane(passed)).toMatchObject({ code: 'done', review: 'done' });
  });

  it('keeps the review of new work on a branch whose pull request is finished', () => {
    const base = {
      pullRequests: [pr({ number: 1, headRef: 'feat/first', phase: 'merged' })],
      branch: 'feat/first',
    };
    const shown = (state: ProgressReview['state'], list: typeof todo | null) =>
      sessionProgress(
        input({ ...base, todo: list, review: review({ state, branch: 'feat/first' }) }),
      )!;
    expect(shown('running', null).title).toBe('Reviewing');
    expect(shown('running', todo).title).toBe('Reviewing');
    expect(shown('disputed', todo).title).toBe('Review dispute');
    expect(shown('disputed', todo).pullRequest).toBeUndefined();
    // Left open when its pull request was merged: over.
    expect(shown('disputed', null).title).toBe('Released');
    // An older server does not name the pull request's branch.
    const unnamed = sessionProgress(
      input({
        pullRequests: [pr({ number: 1, phase: 'merged' })],
        branchPullRequest: 1,
        branch: 'feat/first',
        review: review({ state: 'disputed', branch: 'feat/first' }),
      }),
    )!;
    expect(unnamed.title).toBe('Released');
    const second = sessionProgress(
      input({
        pullRequests: [pr({ number: 1 })],
        branchPullRequest: 1,
        branch: 'feat/first',
        review: review(),
      }),
    )!;
    expect([second.title, second.pullRequest]).toEqual(['Reviewing', undefined]);
  });

  it('ignores a review of another branch than the one it follows', () => {
    const own = pr({ number: 2, headRef: 'feat/first' });
    const view = sessionProgress(
      input({
        pullRequests: [own],
        branch: 'feat/first',
        review: review({ state: 'passed', branch: 'feat/old' }),
      }),
    )!;
    expect(view.review).toBeUndefined();
    expect(view.title).toBe('Ready to merge');
  });
});
