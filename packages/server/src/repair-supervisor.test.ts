import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import {
  createRepairSupervisor,
  repairTurnTerminated,
  type RepairDiscovery,
  type RepairSupervisorDeps,
} from './repair-supervisor.js';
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
    id: 'a',
    owner: 'team',
    repo: 'app',
    containerName: 'app',
    state: 'active',
  });
});
function harness() {
  const observation: RepairDiscovery = {
    page: {
      pulls: [{ number: 42, branch: 'renovate/x', sha: 'sha1', fork: false }],
      runs: [],
      nextPage: null,
      workflowsSupported: true,
    },
    statuses: [
      {
        branch: 'renovate/x',
        status: {
          number: 42,
          title: 'Update',
          url: 'https://example.test/42',
          headSha: 'sha1',
          phase: 'open',
          pipeline: 'failure',
          mergeable: false,
          checks: { completed: 1, total: 1, successful: 0, failed: 1, pending: 0 },
        },
      },
    ],
  };
  const deps: RepairSupervisorDeps = {
    store: ctx.store,
    result: () => Promise.resolve(null),
    discover: vi.fn(async () => observation),
    authorized: vi.fn(async () => true),
    busy: vi.fn(() => false),
    terminated: vi.fn(async () => false),
    target: vi.fn(async () => ({ blocked: false })),
    spawn: vi.fn(async (projectId, sessionId) => {
      await ctx.store.createSession({
        sessionId,
        projectId,
        worktree: `/wt/${sessionId}`,
        model: 'm',
      });
    }),
    dispatch: vi.fn<RepairSupervisorDeps['dispatch']>(
      async (sessionId, prompt, dispatchId, validate) => {
        if (!(await validate())) return false;
        // Like the conductor's dispatch when idle: a turn the test reports as ended
        // no longer holds the session.
        if (await deps.terminated(sessionId, dispatchId))
          await ctx.db
            .updateTable('running_turns')
            .set({ settled: true })
            .where('session_id', '=', sessionId)
            .execute();
        return !!(await ctx.store.admitBackgroundDispatch(dispatchId, sessionId, {
          t: 'prompt',
          text: prompt,
        }));
      },
    ),
  };
  return { deps, observation, supervisor: createRepairSupervisor(deps) };
}
describe('repair supervision', () => {
  it('skips repository discovery while the forge quota is reserved for interactive reads', async () => {
    await ctx.store.repairs.configure('a', 'user', 'monitor');
    const h = harness();
    // Background monitoring spending the last quota left agents without CI status.
    const deferred = vi.fn(async () => true);
    await createRepairSupervisor({ ...h.deps, deferred }).sweep();
    expect(deferred).toHaveBeenCalledWith('a');
    expect(h.deps.discover).not.toHaveBeenCalled();
    deferred.mockResolvedValue(false);
    await createRepairSupervisor({ ...h.deps, deferred }).sweep();
    expect(h.deps.discover).toHaveBeenCalledTimes(1);
    // A failing quota check forgoes the deferral instead of aborting the sweep.
    deferred.mockRejectedValue(new Error('provider unavailable'));
    await createRepairSupervisor({ ...h.deps, deferred }).sweep();
    expect(h.deps.discover).toHaveBeenCalledTimes(2);
  });
  it('discovers a sessionless Renovate failure without running agents in monitor mode', async () => {
    await ctx.store.repairs.configure('a', 'user', 'monitor');
    const h = harness();
    await h.supervisor.sweep();
    await h.supervisor.sweep();
    expect(await ctx.store.repairs.incidents('a')).toHaveLength(1);
    expect(h.deps.spawn).not.toHaveBeenCalled();
  });
  it("repairs once in monitor mode on the user's Repair now, then only watches again", async () => {
    await ctx.store.repairs.configure('a', 'user', 'monitor');
    const h = harness();
    await h.supervisor.sweep();
    expect(h.deps.dispatch).not.toHaveBeenCalled();
    const [incident] = await ctx.store.repairs.incidents('a');
    expect(
      await ctx.store.repairs.projectQA.grantRepairNow(
        'a',
        incident!.issue_id!,
        incident!.revision,
      ),
    ).toBe(true);
    // The page offered the try; a supervisor still watching would let it lapse unseen.
    await h.supervisor.sweep();
    expect(h.deps.dispatch).toHaveBeenCalledTimes(1);
    vi.mocked(h.deps.terminated).mockResolvedValue(true);
    for (let n = 0; n < 4; n++) await h.supervisor.sweep();
    expect(h.deps.dispatch).toHaveBeenCalledTimes(1);
  });
  it('creates one worker and retains its claim until termination is confirmed', async () => {
    await ctx.store.repairs.configure('a', 'user', 'automatic');
    const h = harness();
    await h.supervisor.sweep();
    await h.supervisor.sweep();
    expect(h.deps.spawn).toHaveBeenCalledTimes(1);
    expect(h.deps.dispatch).toHaveBeenCalledTimes(1);
    expect((await ctx.store.repairs.incidents('a'))[0]?.state).toBe('working');
  });
  it('stops after two repair rounds and tells the user once', async () => {
    await ctx.store.repairs.configure('a', 'user', 'automatic');
    const h = harness();
    const stopped = vi.fn<NonNullable<RepairSupervisorDeps['stopped']>>();
    h.deps.stopped = stopped;
    // Every repair attempt ends, and the pull request keeps failing on the same head.
    vi.mocked(h.deps.terminated).mockResolvedValue(true);
    const supervisor = createRepairSupervisor(h.deps);
    for (let n = 0; n < 10; n++) await supervisor.sweep();
    expect(h.deps.dispatch).toHaveBeenCalledTimes(2);
    expect(stopped).toHaveBeenCalledTimes(1);
    const [projectId, issues] = stopped.mock.calls[0]!;
    expect(projectId).toBe('a');
    expect(issues).toEqual([
      expect.objectContaining({ key: 'pr:42', state: 'needs_you', reason: 'rounds-exhausted' }),
    ]);
    // Another round from the user lets exactly one more repair start.
    await ctx.store.repairs.projectQA.decide('a', issues[0]!.id, 'another_round');
    for (let n = 0; n < 4; n++) await supervisor.sweep();
    expect(h.deps.dispatch).toHaveBeenCalledTimes(3);
  });
  it('repairs a case in one session named after it, across tries and later failures', async () => {
    await ctx.store.repairs.configure('a', 'user', 'automatic');
    const h = harness();
    vi.mocked(h.deps.terminated).mockResolvedValue(true);
    const supervisor = createRepairSupervisor(h.deps);
    // Two tries on the failing head: each used to start a session of its own.
    for (let n = 0; n < 6; n++) await supervisor.sweep();
    expect(h.deps.dispatch).toHaveBeenCalledTimes(2);
    expect(h.deps.spawn).toHaveBeenCalledTimes(1);
    expect(h.deps.spawn).toHaveBeenCalledWith('a', expect.any(String), 'QA · Update');
    const [session] = vi.mocked(h.deps.spawn).mock.calls[0]!.slice(1);
    expect(new Set(vi.mocked(h.deps.dispatch).mock.calls.map((call) => call[0]))).toEqual(
      new Set([session]),
    );
    // Green on a new head resolves the case; two days later its session is archived.
    h.observation.statuses[0]!.status = {
      ...h.observation.statuses[0]!.status,
      headSha: 'sha2',
      pipeline: 'success',
      mergeState: 'clean',
      checks: { completed: 1, total: 1, successful: 1, failed: 0, pending: 0 },
    };
    await supervisor.sweep();
    const incidents = await ctx.store.repairs.incidents('a');
    expect(incidents.find((i) => i.revision === 'sha1')?.state).toBe('superseded');
    expect(incidents.find((i) => i.revision === 'sha2')?.state).toBe('resolved');
    const owned = async () => (await ctx.store.repairs.projectQA.repairSessions('a'))[0];
    expect(await owned()).toMatchObject({ session_id: session, owned: true, archived: false });
    await sql`update qa_issues set updated_at = now() - interval '3 days'`.execute(ctx.db);
    await supervisor.sweep();
    expect(await owned()).toMatchObject({ session_id: session, archived: true });
    // The case fails again: the archived session takes the repair, nothing new starts.
    h.observation.statuses[0]!.status = {
      ...h.observation.statuses[0]!.status,
      headSha: 'sha3',
      pipeline: 'failure',
      checks: { completed: 1, total: 1, successful: 0, failed: 1, pending: 0 },
    };
    await supervisor.sweep();
    expect(h.deps.spawn).toHaveBeenCalledTimes(1);
    expect(vi.mocked(h.deps.dispatch).mock.calls.at(-1)?.[0]).toBe(session);
    expect(await owned()).toMatchObject({ session_id: session, archived: false });
  });
  it("counts repair sessions from before cases kept one session as QA's own", async () => {
    await ctx.store.repairs.configure('a', 'user', 'automatic');
    const h = harness();
    await h.supervisor.sweep();
    const [session] = vi.mocked(h.deps.spawn).mock.calls[0]!.slice(1);
    // Earlier releases started one such session per try and recorded no case for it.
    await sql`delete from qa_case_sessions`.execute(ctx.db);
    await sql`update sessions set name = 'QA · CI repair' where session_id = ${session}`.execute(
      ctx.db,
    );
    expect((await ctx.store.repairs.projectQA.repairSessions('a'))[0]).toMatchObject({
      session_id: session,
      owned: true,
    });
  });
  it('repairs no pull request from a fork it cannot push to', async () => {
    // The QA page says "QA can't push here" for the same reason (qa-repair-blocker.ts).
    await ctx.store.repairs.configure('a', 'user', 'automatic');
    const h = harness();
    h.observation.page.pulls[0]!.fork = true;
    await h.supervisor.sweep();
    expect(h.deps.spawn).not.toHaveBeenCalled();
    expect(h.deps.dispatch).not.toHaveBeenCalled();
    expect((await ctx.store.repairs.incidents('a'))[0]?.state).toBe('open');
  });
  it('respects active project sessions and revoked grants', async () => {
    await ctx.store.repairs.configure('a', 'user', 'automatic');
    const h = harness();
    vi.mocked(h.deps.target).mockResolvedValue({ blocked: true });
    await h.supervisor.sweep();
    expect(h.deps.spawn).not.toHaveBeenCalled();
    vi.mocked(h.deps.authorized).mockResolvedValue(false);
    await h.supervisor.sweep();
    expect((await ctx.store.repairs.mandate('a'))?.health).toBe('access-revoked');
    expect(h.deps.discover).toHaveBeenCalledTimes(1);
  });
  it('never treats an API outage or a different green revision as repair proof', async () => {
    await ctx.store.repairs.configure('a', 'user', 'monitor');
    const h = harness();
    await h.supervisor.sweep();
    vi.mocked(h.deps.discover).mockRejectedValueOnce(new Error('offline'));
    await h.supervisor.sweep();
    expect((await ctx.store.repairs.incidents('a'))[0]?.state).toBe('open');
    h.observation.statuses[0]!.status = {
      ...h.observation.statuses[0]!.status,
      pipeline: 'success',
      mergeState: 'dirty',
      checks: { completed: 1, total: 1, successful: 1, failed: 0, pending: 0 },
    };
    await h.supervisor.sweep();
    expect((await ctx.store.repairs.incidents('a'))[0]?.state).toBe('open');
    h.observation.statuses[0]!.status = {
      ...h.observation.statuses[0]!.status,
      mergeState: 'clean',
      headSha: 'sha2',
      pipeline: 'success',
      checks: { completed: 1, total: 1, successful: 1, failed: 0, pending: 0 },
    };
    await h.supervisor.sweep();
    const incidents = await ctx.store.repairs.incidents('a');
    expect(incidents.find((i) => i.revision === 'sha1')?.state).toBe('superseded');
    expect(incidents.find((i) => i.revision === 'sha2')?.state).toBe('resolved');
  });
  it('records a failure and its fix once while the checks stay green', async () => {
    await ctx.store.repairs.configure('a', 'user', 'monitor');
    const h = harness();
    await h.supervisor.sweep();
    const green = {
      ...h.observation.statuses[0]!.status,
      pipeline: 'success' as const,
      mergeState: 'clean' as const,
      checks: { completed: 1, total: 1, successful: 1, failed: 0, pending: 0 },
    };
    h.observation.statuses[0]!.status = green;
    // Every sweep sees the same green head; each one used to reopen the resolved
    // incident and write "failed" and "green again" to the QA page.
    for (let n = 0; n < 4; n++) await h.supervisor.sweep();
    const kinds = (await ctx.store.repairs.activity('a')).map((step) => step.kind);
    expect(kinds.filter((kind) => kind === 'failed')).toHaveLength(1);
    expect(kinds.filter((kind) => kind === 'fixed')).toHaveLength(1);
    expect((await ctx.store.repairs.incidents('a'))[0]?.state).toBe('resolved');
    // A later green push after the fix is not a new failure either.
    h.observation.statuses[0]!.status = { ...green, headSha: 'sha3' };
    for (let n = 0; n < 2; n++) await h.supervisor.sweep();
    const later = (await ctx.store.repairs.activity('a')).map((step) => step.kind);
    expect(later.filter((kind) => kind === 'failed')).toHaveLength(1);
    expect(later.filter((kind) => kind === 'fixed')).toHaveLength(1);
  });
  it('files no new failure for a green push after a fix on a new head', async () => {
    const repairs = ctx.store.repairs;
    await repairs.observe('a', 'pr:42', 'sha1', '{}');
    await repairs.observePassing('a', 'pr:42', 'sha2', '{}');
    const fixed = (await repairs.incidents('a')).find((i) => i.revision === 'sha2')!;
    await repairs.resolve(fixed.id, 'sha2');
    // The superseded failure is now the most recently touched row; deciding by it
    // filed every later green push as a fresh case and wrote "fixed" again.
    await repairs.supersede('a', 'pr:42', 'sha2');
    await repairs.projectQA.reconcile('a');
    await repairs.observePassing('a', 'pr:42', 'sha3', '{}');
    expect((await repairs.incidents('a')).map((i) => i.revision).sort()).toEqual(['sha1', 'sha2']);
    // The case failing again and a green push superseding that failure still fixes it.
    await repairs.observe('a', 'pr:42', 'sha4', '{}');
    await repairs.supersede('a', 'pr:42', 'sha5');
    await repairs.observePassing('a', 'pr:42', 'sha5', '{}');
    expect((await repairs.incidents('a')).map((i) => i.revision)).toContain('sha5');
  });
  it('does not dispatch when consent is revoked during session creation', async () => {
    await ctx.store.repairs.configure('a', 'user', 'automatic');
    const h = harness();
    vi.mocked(h.deps.spawn).mockImplementation(async (projectId, sessionId) => {
      await ctx.store.createSession({
        sessionId,
        projectId,
        worktree: `/wt/${sessionId}`,
        model: 'm',
      });
      await ctx.store.repairs.configure('a', 'user', 'off');
    });
    await h.supervisor.sweep();
    expect(h.deps.dispatch).not.toHaveBeenCalled();
    expect((await ctx.store.repairs.incidents('a'))[0]?.state).toBe('open');
  });
  it('restores ownership after coordinator restart without dispatching twice', async () => {
    await ctx.store.repairs.configure('a', 'user', 'automatic');
    const h = harness();
    await h.supervisor.sweep();
    await ctx.store.repairs.health('a', 'healthy', '2');
    await createRepairSupervisor(h.deps).sweep();
    expect(vi.mocked(h.deps.discover).mock.calls.at(-1)?.[1]).toBe(2);
    expect(h.deps.dispatch).toHaveBeenCalledTimes(1);
  });
  it('does not revive an older workflow failure from a later discovery page', async () => {
    await ctx.store.repairs.configure('a', 'user', 'monitor');
    const h = harness();
    h.observation.page.pulls = [];
    h.observation.statuses = [];
    h.observation.page.runs = [
      {
        id: '20',
        workflow: 'build',
        sha: 'new',
        branch: 'main',
        conclusion: 'success',
        url: 'https://example.test/run/20',
      },
    ];
    await h.supervisor.sweep();
    h.observation.page.runs = [
      {
        id: '19',
        workflow: 'build',
        sha: 'old',
        branch: 'main',
        conclusion: 'failure',
        url: 'https://example.test/run/19',
      },
    ];
    await h.supervisor.sweep();
    expect(await ctx.store.repairs.incidents('a')).toEqual([]);
  });
  it('releases a confirmed finished worker while paused without reading the forge or dispatching', async () => {
    await ctx.store.repairs.configure('a', 'user', 'automatic');
    const h = harness();
    await h.supervisor.sweep();
    await ctx.store.repairs.configure('a', 'user', 'off');
    vi.mocked(h.deps.terminated).mockResolvedValue(true);
    await h.supervisor.sweep();
    expect(h.deps.discover).toHaveBeenCalledTimes(1);
    expect(h.deps.dispatch).toHaveBeenCalledTimes(1);
    expect((await ctx.store.repairs.incidents('a'))[0]?.owner_session_id).toBeNull();
  });
  it('uses the compatible project session instead of spawning a second worker', async () => {
    await ctx.store.repairs.configure('a', 'user', 'automatic');
    await ctx.store.createSession({
      sessionId: 'existing',
      projectId: 'a',
      worktree: '/wt/existing',
      model: 'm',
    });
    const h = harness();
    vi.mocked(h.deps.target).mockResolvedValue({ sessionId: 'existing', blocked: false });
    await h.supervisor.sweep();
    expect(h.deps.spawn).not.toHaveBeenCalled();
    expect(vi.mocked(h.deps.dispatch).mock.calls[0]?.[0]).toBe('existing');
  });
});

it('retains ownership after uncertain dispatch even without a local busy marker', async () => {
  await ctx.store.repairs.configure('a', 'user', 'automatic');
  const { deps } = harness();
  vi.mocked(deps.dispatch).mockImplementation(async (sessionId, prompt, dispatchId) => {
    await ctx.store.admitBackgroundDispatch(dispatchId, sessionId, { t: 'prompt', text: prompt });
    throw new Error('response lost');
  });
  const supervisor = createRepairSupervisor(deps);
  await supervisor.sweep();
  await supervisor.sweep();
  expect(deps.dispatch).toHaveBeenCalledTimes(1);
  expect((await ctx.store.repairs.incidents('a'))[0]?.owner_session_id).toBeTruthy();
});

it('recognizes cancellation without mistaking a previous interruption for the current turn', () => {
  expect(repairTurnTerminated([{ event: { t: 'interrupted' } }])).toBe(true);
  expect(
    repairTurnTerminated([
      { event: { t: 'interrupted' } },
      { event: { t: 'status', state: 'running' } },
    ]),
  ).toBe(false);
});

it('releases the worker claim on a persisted interruption', async () => {
  await ctx.store.repairs.configure('a', 'user', 'automatic');
  const { deps } = harness();
  deps.terminated = async (id) =>
    repairTurnTerminated(await ctx.store.listRecentSessionProjectionEvents(id, 20));
  const supervisor = createRepairSupervisor(deps);
  await supervisor.sweep();
  const owned = (await ctx.store.repairs.incidents('a'))[0]!;
  expect(owned.owner_session_id).toBeTruthy();
  await ctx.store.appendEvent(owned.owner_session_id!, { t: 'interrupted' });
  await supervisor.sweep();
  const finished = (await ctx.store.repairs.incidents('a'))[0]!;
  expect(finished.owner_session_id).toBeNull();
  expect(finished.state).toBe('verifying');
});

it('releases a repair claim if session creation fails before dispatch', async () => {
  await ctx.store.repairs.configure('a', 'user', 'automatic');
  const { deps, supervisor } = harness();
  vi.mocked(deps.spawn).mockRejectedValue(new Error('provisioning failed'));
  await supervisor.sweep();
  expect(deps.dispatch).not.toHaveBeenCalled();
  expect((await ctx.store.repairs.incidents('a'))[0]?.owner_session_id).toBeNull();
});

it.each(['unknown', 'pending'] as const)(
  'invalidates prior actionable evidence when PR becomes %s',
  async (pipeline) => {
    await ctx.store.repairs.configure('a', 'user', 'monitor');
    const { observation, supervisor } = harness();
    await supervisor.sweep();
    expect(JSON.parse((await ctx.store.repairs.incidents('a'))[0]!.evidence)).toHaveProperty(
      'observedAt',
      expect.any(String),
    );
    observation.statuses[0]!.status.pipeline = pipeline;
    await supervisor.sweep();
    expect(JSON.parse((await ctx.store.repairs.incidents('a'))[0]!.evidence)).toHaveProperty(
      'observedAt',
      null,
    );
  },
);

it('invalidates failed workflow evidence when a newer same-revision run is pending', async () => {
  await ctx.store.repairs.configure('a', 'user', 'monitor');
  const { observation, supervisor } = harness();
  observation.page.pulls = [];
  observation.statuses = [];
  observation.page.runs = [
    {
      id: '20',
      workflow: 'build',
      branch: 'main',
      sha: 'sha1',
      conclusion: 'failure',
      url: 'https://example.test/run/20',
    },
  ];
  await supervisor.sweep();
  observation.page.runs.unshift({ ...observation.page.runs[0]!, id: '21', conclusion: null });
  await supervisor.sweep();
  expect(JSON.parse((await ctx.store.repairs.incidents('a'))[0]!.evidence).observedAt).toBeNull();
});
it('retries a failed workflow repair but waits for a newer pending run', async () => {
  await ctx.store.repairs.configure('a', 'user', 'automatic');
  const { observation, supervisor, deps } = harness();
  observation.page.pulls = [];
  observation.statuses = [];
  observation.page.runs = [
    {
      id: '20',
      workflow: 'build',
      branch: 'main',
      sha: 'sha1',
      conclusion: 'failure',
      url: 'https://example.test/run/20',
    },
  ];
  await supervisor.sweep();
  vi.mocked(deps.terminated).mockResolvedValue(true);
  await supervisor.sweep();
  observation.page.runs.unshift({ ...observation.page.runs[0]!, id: '21', conclusion: null });
  await supervisor.sweep();
  expect((await ctx.store.repairs.incidents('a'))[0]!.state).toBe('verifying');
  observation.page.runs[0]!.conclusion = 'failure';
  await supervisor.sweep();
  expect((await ctx.store.repairs.incidents('a'))[0]!.state).toBe('open');
  await supervisor.sweep();
  expect(deps.dispatch).toHaveBeenCalledTimes(2);
});

it('releases a confirmed terminated worker even when forge discovery fails', async () => {
  await ctx.store.repairs.configure('a', 'user', 'automatic');
  const { deps, supervisor } = harness();
  await supervisor.sweep();
  vi.mocked(deps.terminated).mockResolvedValue(true);
  vi.mocked(deps.discover).mockRejectedValue(new Error('forge unavailable'));
  await supervisor.sweep();
  expect((await ctx.store.repairs.incidents('a'))[0]!.owner_session_id).toBeNull();
});

it('persists the event boundary before dispatch into a reused session', async () => {
  await ctx.store.repairs.configure('a', 'user', 'automatic');
  await ctx.store.createSession({
    sessionId: 'reused',
    projectId: 'a',
    worktree: '/wt/reused',
    model: 'm',
  });
  await ctx.store.appendEvent('reused', { t: 'status', state: 'completed' });
  const { deps, supervisor } = harness();
  vi.mocked(deps.target).mockResolvedValue({ sessionId: 'reused', blocked: false });
  await supervisor.sweep();
  const claim = (await ctx.store.repairs.incidents('a'))[0]!;
  const boundary = await ctx.store.repairs.attemptBoundary(claim.dispatch_id!);
  expect(boundary).toBeGreaterThan(0);
  const events = await ctx.store.listRecentSessionProjectionEvents('reused', 20);
  expect(repairTurnTerminated(events.filter((row) => row.seq > boundary!))).toBe(false);
  expect(vi.mocked(deps.dispatch).mock.calls[0]?.[5]).toBe('a');
});

it.each(['open', 'closed', 'merged', null] as const)(
  'reconciles a persisted workflow repair PR in state %s after restart',
  async (state) => {
    await ctx.store.repairs.configure('a', 'user', 'automatic');
    const { deps, observation, supervisor } = harness();
    observation.page.pulls = [];
    observation.statuses = [];
    observation.page.runs = [
      {
        id: '20',
        workflow: 'build',
        sha: 'sha1',
        branch: 'main',
        conclusion: 'failure',
        url: 'https://example.test/run/20',
      },
    ];
    const proposal = {
      number: 77,
      title: 'Fix',
      url: 'https://example.test/77',
      phase: 'open' as const,
      pipeline: 'pending' as const,
      mergeable: false,
      checks: { total: 0, completed: 0, successful: 0, failed: 0, pending: 0 },
    };
    deps.result = vi.fn(async () => proposal);
    deps.pullRequest = vi.fn(async () => (state ? { state } : null));
    await supervisor.sweep();
    vi.mocked(deps.terminated).mockResolvedValue(true);
    await supervisor.sweep();
    expect((await ctx.store.repairs.incidents('a'))[0]).toMatchObject({
      state: 'awaiting_merge',
      repair_pr: 77,
    });
    await createRepairSupervisor(deps).sweep();
    expect(deps.pullRequest).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'a', owner: 'team', repo: 'app' }),
      77,
    );
    expect((await ctx.store.repairs.incidents('a'))[0]?.state).toBe(
      state === 'closed' ? 'open' : 'awaiting_merge',
    );
    expect(deps.dispatch).toHaveBeenCalledTimes(1);
  },
);

it.each(['pending', 'off', 'revoked', 'exhausted'] as const)(
  'does not reopen an abandoned workflow repair when %s',
  async (guard) => {
    await ctx.store.repairs.configure('a', 'user', 'automatic');
    const { deps, observation, supervisor } = harness();
    observation.page.pulls = [];
    observation.statuses = [];
    observation.page.runs = [
      {
        id: '20',
        workflow: 'build',
        sha: 'sha1',
        branch: 'main',
        conclusion: 'failure',
        url: 'https://example.test/run/20',
      },
    ];
    deps.pullRequest = vi.fn(async () => ({ state: 'closed' as const }));
    await supervisor.sweep();
    const claim = (await ctx.store.repairs.incidents('a'))[0]!;
    await ctx.store.repairs.trackRepairPr(claim.id, 77);
    await ctx.store.repairs.finishAttempt(
      claim.id,
      claim.dispatch_id!,
      'awaiting_merge',
      claim.evidence,
    );
    if (guard === 'pending')
      observation.page.runs.unshift({ ...observation.page.runs[0]!, id: '21', conclusion: null });
    if (guard === 'off') await ctx.store.repairs.configure('a', 'user', 'off');
    if (guard === 'revoked') vi.mocked(deps.authorized).mockResolvedValue(false);
    if (guard === 'exhausted')
      await ctx.db.updateTable('repair_resource_budgets').set({ used: 2 }).execute();
    await supervisor.sweep();
    expect((await ctx.store.repairs.incidents('a'))[0]?.state).toBe('awaiting_merge');
    expect(deps.dispatch).toHaveBeenCalledTimes(1);
  },
);

it('recovers an unstarted reservation while globally disabled without launching work', async () => {
  await ctx.store.repairs.configure('a', 'user', 'automatic');
  const incident = await ctx.store.repairs.observe('a', 'pr:42', 'sha1', '{}');
  const claim = (await ctx.store.repairs.claim(incident.id, 'never-created', 1))!;
  const { deps } = harness();
  deps.enabled = async () => false;
  await createRepairSupervisor(deps).sweep();
  expect((await ctx.store.repairs.dispatchReceipt(claim.dispatch_id!))?.state).toBe('cancelled');
  expect(await ctx.store.repairs.budgetUsed('a', 'pr:42')).toBe(0);
  expect(deps.dispatch).not.toHaveBeenCalled();
});

it('does not recover a live reservation while delegated session provisioning is slow', async () => {
  await ctx.store.repairs.configure('a', 'user', 'automatic');
  const incident = await ctx.store.repairs.observe('a', 'pr:42', 'sha1', '{}');
  const { deps } = harness();
  const spawn = deps.spawn;
  let entered!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  deps.spawn = async (...args) => {
    entered();
    await gate;
    await spawn(...args);
  };
  const supervisor = createRepairSupervisor({ ...deps, coordinate: true });
  const admission = supervisor.delegate('a', incident.id, 'sha1');
  await started;
  try {
    await supervisor.sweep();
    const claim = (await ctx.store.repairs.incidents('a'))[0]!;
    expect(claim.owner_session_id).toBeTruthy();
    expect((await ctx.store.repairs.dispatchReceipt(claim.dispatch_id!))?.state).toBe('reserved');
  } finally {
    release();
    await admission;
  }
  expect(deps.dispatch).toHaveBeenCalledTimes(1);
  const claim = (await ctx.store.repairs.incidents('a'))[0]!;
  expect((await ctx.store.repairs.dispatchReceipt(claim.dispatch_id!))?.state).toBe('admitted');
});

it('retains PR incidents and safe diagnostics when Actions observation is unavailable', async () => {
  await ctx.store.repairs.configure('a', 'admin', 'monitor');
  const h = harness();
  h.observation.page.errors = [
    { category: 'forbidden', step: 'actions/runs', checkedAt: '2026-10-31T00:00:00Z' },
  ];
  await h.supervisor.sweep();
  expect((await ctx.store.repairs.incidents('a')).length).toBeGreaterThan(0);
  expect(await ctx.store.repairs.mandate('a')).toMatchObject({
    health: 'partial',
    observation_error: expect.stringContaining('actions/runs'),
  });
});

it.each(['absent', 'sleeping'] as const)(
  'respects project lifecycle %s during discovery',
  async (state) => {
    await ctx.store.repairs.configure('a', 'user', 'automatic');
    await ctx.store.updateProjectState('a', state);
    const { deps, supervisor } = harness();
    await supervisor.sweep();
    expect(deps.discover).toHaveBeenCalledTimes(state === 'absent' ? 0 : 1);
    expect(deps.dispatch).toHaveBeenCalledTimes(state === 'absent' ? 0 : 1);
  },
);

it('does not act on discovery that completed after the project was paused', async () => {
  await ctx.store.repairs.configure('a', 'user', 'automatic');
  const { deps, supervisor, observation } = harness();
  vi.mocked(deps.discover).mockImplementation(async () => {
    await ctx.store.updateProjectState('a', 'absent');
    return observation;
  });
  await supervisor.sweep();
  expect(deps.spawn).not.toHaveBeenCalled();
  expect(deps.dispatch).not.toHaveBeenCalled();
});

it('rechecks project pause at durable repair admission', async () => {
  await ctx.store.repairs.configure('a', 'user', 'automatic');
  const { deps, supervisor } = harness();
  vi.mocked(deps.dispatch).mockImplementation(async (_session, _prompt, _id, validate) => {
    await ctx.store.updateProjectState('a', 'absent');
    expect(await validate()).toBe(false);
    return false;
  });
  await supervisor.sweep();
  expect(deps.dispatch).toHaveBeenCalledTimes(1);
  expect(await ctx.store.repairs.reservedDispatches()).toHaveLength(0);
});
