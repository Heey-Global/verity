import {
  CodeReviewAwaitingDecisionError,
  CodeReviewRunningError,
  type CodeReview,
} from '@verity/store';
import { describe, expect, it } from 'vitest';
import type { ContainerSpec } from '../docker.js';
import {
  CodeReviewService,
  sandboxEgress,
  type ReviewProjectContext,
  type ReviewServiceDeps,
} from './review-service.js';

const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const main = 'c'.repeat(40);
const caller = { projectId: 'p', userId: 'u', projectDefault: true, containerGeneration: 'g1' };

function result(value: unknown): string {
  return `VERITY_REVIEW_RESULT 1/1 ${Buffer.from(JSON.stringify(value)).toString('base64')}\n`;
}

/** An in-memory receipt store with the CodeReviewStore's round and running rules. */
function store() {
  const rows: CodeReview[] = [];
  return {
    rows,
    codeReviews: {
      start: async (start: {
        projectId: string;
        repositoryId: string;
        sessionId: string;
        branch: string;
        baseSha: string;
        headSha: string;
        backend: string;
        diffBytes: number;
      }) => {
        const running = rows.find(
          (row) => row.sessionId === start.sessionId && row.state === 'running',
        );
        if (running) throw new CodeReviewRunningError(running);
        const previous = rows
          .filter((row) => row.branch === start.branch && row.state !== 'failed')
          .at(-1);
        if (previous?.state === 'disputed' || previous?.state === 'round_limit')
          throw new CodeReviewAwaitingDecisionError(previous);
        const continues = previous && !['passed', 'overridden'].includes(previous.state);
        const review: CodeReview = {
          id: `r${String(rows.length + 1)}`,
          ...start,
          round: continues ? previous.round + 1 : 1,
          previousId: continues ? previous.id : null,
          state: 'running',
          secretFindings: [],
          findings: [],
          triage: [],
          model: null,
          error: null,
          overriddenBy: null,
          overrideReason: null,
          startedAt: new Date(),
          finishedAt: null,
        };
        rows.push(review);
        return review;
      },
      finish: async (id: string, outcome: Partial<CodeReview> & { state: CodeReview['state'] }) => {
        const row = rows.find((entry) => entry.id === id && entry.state === 'running');
        if (row) Object.assign(row, outcome);
        return row;
      },
      triage: async (id: string, triage: CodeReview['triage']) => {
        const row = rows.find((entry) => entry.id === id);
        // Like the store: only a review the agent can still answer takes triage.
        if (!row || !['passed', 'changes_requested'].includes(row.state)) return undefined;
        row.triage = triage;
        return row;
      },
      get: async (id: string) => rows.find((row) => row.id === id),
      awaitingDecision: async (_project: string, _repository: string, branch: string) => {
        const last = rows.filter((row) => row.branch === branch && row.state !== 'failed').at(-1);
        return last?.state === 'disputed' || last?.state === 'round_limit' ? last : undefined;
      },
      latestForSession: async (sessionId: string) =>
        rows.filter((row) => row.sessionId === sessionId).at(-1),
    },
  };
}

function context(over: Partial<ReviewProjectContext> = {}): ReviewProjectContext {
  return {
    worktree: '/data/workspaces/p/.verity-sessions/s',
    withQueryGit: async (operation) =>
      operation(async (args) => {
        const command = args.join(' ');
        if (command.includes('symbolic-ref')) return 'refs/heads/feat/x\n';
        if (command.includes('rev-parse')) return `${head}\n`;
        if (command.includes('merge-base')) return `${base}\n`;
        throw new Error(`unexpected git ${command}`);
      }),
    base: { image: 'sandbox@sha256:1' },
    clone: { kind: 'bind', hostRoot: '/data/workspaces/p' },
    containerWorktree: '/work/.verity-sessions/s',
    seedHostDir: '/srv/verity/agent-seed',
    repositoryId: 'default:p',
    defaultBranch: async () => 'main',
    branchHead: async () => main,
    sandboxContainer: 'verity-p',
    gateway: {
      relayHost: 'verity-relay-p',
      relay: { user: '65532:65532' },
      sockets: [
        { kind: 'claude', source: { kind: 'volume', volume: 'data', subpath: 'relay/claude/x' } },
      ],
    },
    backend: 'claude',
    reviewerEnv: ['VERITY_REVIEW_CLAUDE_TOKEN=placeholder'],
    locked: false,
    ...over,
  };
}

function service(
  outputs: { exporter: unknown; reviewer?: unknown },
  over: Partial<ReviewProjectContext> = {},
  lock?: ReviewServiceDeps['lock'],
  now?: () => number,
) {
  const receipts = store();
  const created: ContainerSpec[] = [];
  const removed: string[] = [];
  let pending: Promise<void> = Promise.resolve();
  const deps: ReviewServiceDeps = {
    store: receipts,
    docker: {
      createContainer: async (spec) => {
        created.push(spec);
        return { id: spec.name } as never;
      },
      startContainer: async () => undefined,
      removeContainer: async (id) => {
        removed.push(id);
      },
      waitContainer: async () => 0,
      containerLogs: async (id) =>
        result(id.includes('export') ? outputs.exporter : outputs.reviewer),
      ensureVolume: async () => ({ mountpoint: undefined }),
      removeVolume: async () => undefined,
      createReviewNetwork: async () => ({ id: 'e'.repeat(64) }),
      inspectNetwork: async () => undefined,
      removeNetwork: async () => undefined,
      inspectContainer: async (id) => {
        const relay = created.find((spec) => spec.name === id && spec.command?.[0] === 'forward');
        if (relay)
          return { id, running: true, networks: { [relay.network!]: { ipAddress: '172.30.0.2' } } };
        return {
          env: [
            'VERITY_CLAUDE_EGRESS_URL=https://verity-relay-p:8443',
            'VERITY_RUNNER_RUNTIME_UID=1101',
            'GITHUB_TOKEN=placeholder',
          ],
          mounts: [
            {
              type: 'bind',
              source: '/secrets/ca.crt',
              destination: '/run/verity/claude-egress/ca.crt',
            },
          ],
        } as never;
      },
    },
    context: async (sessionId) =>
      sessionId === 'other' ? { refusal: 'not your session' } : context(over),
    timeoutMs: 60_000,
    lock,
    ...(now ? { now } : {}),
    schedule: (work) => {
      pending = work();
    },
  };
  return { svc: new CodeReviewService(deps), receipts, created, removed, settled: () => pending };
}

const clean = { ok: true, scan: 0, secretFindings: [], diffBytes: 321 };

describe('CodeReviewService', () => {
  it('pins the state from the code host and the query container, then records the outcome', async () => {
    const { svc, receipts, created, settled } = service({
      exporter: clean,
      reviewer: { ok: true, model: 'opus', findings: [{ id: 'F1', severity: 'HIGH', text: 'x' }] },
    });
    const started = await svc.start('s', caller);
    expect(started).toMatchObject({
      ok: true,
      review: { headSha: head, baseSha: base, branch: 'feat/x', state: 'running' },
    });
    await settled();
    expect(receipts.rows[0]).toMatchObject({
      state: 'changes_requested',
      diffBytes: 321,
      model: 'opus',
    });
    // The export scans against the code host's commit, never a ref of the clone.
    expect(created[0]?.command).toContain(main);
    // The reviewer gets the sandbox's egress settings and nothing else from it.
    expect(created[1]?.env).toContain('VERITY_CLAUDE_EGRESS_URL=https://verity-relay-p:8443');
    expect(created[1]?.env).not.toContain('GITHUB_TOKEN=placeholder');
  });

  it('carries the previous round to the reviewer and turns an upheld decline into a dispute', async () => {
    const high = { ok: true, model: 'opus', findings: [{ id: 'F1', severity: 'HIGH', text: 'x' }] };
    const { svc, receipts, created, settled } = service({ exporter: clean, reviewer: high });
    const first = await svc.start('s', caller);
    await settled();
    await svc.mark('s', first.ok ? first.review.id : '', [
      { findingId: 'F1', verdict: 'declined', reason: 'bounded' },
    ]);
    await svc.start('s', caller);
    await settled();
    expect(receipts.rows[1]).toMatchObject({ round: 2, state: 'disputed' });
    expect(created.at(-1)?.env?.some((entry) => entry.startsWith('VERITY_REVIEW_PRIOR='))).toBe(
      true,
    );
  });

  it('under the review lock, waits for a relay that is down and exempts only a head it can never review', async () => {
    const exempted: string[] = [];
    const lock = { exempt: (_project: string, sha: string) => exempted.push(sha) };
    // A relay that is down comes back: the sandbox's own review would only end
    // in a refused push, so the agent is told to retry instead.
    const waiting = await service(
      { exporter: clean },
      { gateway: undefined, locked: true },
      lock,
    ).svc.start('s', caller);
    expect(waiting).toMatchObject({ ok: false, status: 503 });
    expect(waiting).not.toHaveProperty('fallback');
    expect(exempted).toEqual([]);
    // A relay this sandbox generation never gets must not hold its pushes for
    // good: after a while the sandbox's own review stands in, exempted.
    let clock = 0;
    const down = service(
      { exporter: clean },
      { gateway: undefined, locked: true },
      lock,
      () => clock,
    ).svc;
    expect(await down.start('s', caller)).not.toHaveProperty('fallback');
    clock = 4 * 60_000;
    expect(await down.start('s', caller)).not.toHaveProperty('fallback');
    expect(exempted).toEqual([]);
    clock = 5 * 60_000;
    expect(await down.start('s', caller)).toMatchObject({ status: 503, fallback: true });
    expect(exempted).toEqual([head]);
    exempted.length = 0;
    // A relay that came back ends the outage: the next one waits afresh.
    clock = 0;
    const relay: Partial<ReviewProjectContext> = { gateway: undefined, locked: true };
    const flaky = service(
      { exporter: clean, reviewer: { ok: true, model: 'opus', findings: [] } },
      relay,
      lock,
      () => clock,
    );
    expect(await flaky.svc.start('s', caller)).not.toHaveProperty('fallback');
    clock = 4 * 60_000;
    delete relay.gateway;
    expect(await flaky.svc.start('s', caller)).toMatchObject({ ok: true });
    await flaky.settled();
    relay.gateway = undefined;
    clock = 6 * 60_000;
    expect(await flaky.svc.start('s', caller)).not.toHaveProperty('fallback');
    expect(exempted).toEqual([]);
    // An image that cannot be checked waits the same way, never for good.
    clock = 0;
    const image = service(
      { exporter: clean },
      { transient: 'The sandbox image cannot be checked', locked: true },
      lock,
      () => clock,
    ).svc;
    expect(await image.start('s', caller)).toMatchObject({
      status: 503,
      error: 'The sandbox image cannot be checked; retry shortly.',
    });
    clock = 5 * 60_000;
    expect(await image.start('s', caller)).toMatchObject({ fallback: true });
    expect(exempted).toEqual([head]);
    exempted.length = 0;
    // An outage nobody saw for a whole wait ended unseen: the next one waits afresh.
    clock = 0;
    const gap = service(
      { exporter: clean },
      { gateway: undefined, locked: true },
      lock,
      () => clock,
    ).svc;
    expect(await gap.start('s', caller)).not.toHaveProperty('fallback');
    clock = 60 * 60_000;
    expect(await gap.start('s', caller)).not.toHaveProperty('fallback');
    expect(exempted).toEqual([]);
    // No reviewer account: this Server can never review here, so the sandbox's
    // review stands for exactly the pinned head.
    expect(
      await service(
        { exporter: clean },
        { unavailable: 'no reviewer account', locked: true },
        lock,
      ).svc.start('s', caller),
    ).toMatchObject({ ok: false, status: 503, fallback: true });
    expect(exempted).toEqual([head]);
    // Without the lock nothing is exempted: nothing is locked either.
    await service({ exporter: clean }, { unavailable: 'no reviewer account' }, lock).svc.start(
      's',
      caller,
    );
    expect(exempted).toEqual([head]);
    // Without the lock a missing gateway falls back at once and says so.
    expect(
      await service({ exporter: clean }, { gateway: undefined }, lock).svc.start('s', caller),
    ).toMatchObject({
      status: 503,
      fallback: true,
      error: 'This server holds no egress gateway for the sandbox.',
    });
  });

  it('refuses without a running sandbox, a review twice at once, and another session', async () => {
    expect(
      await service({ exporter: clean }, { gateway: undefined }).svc.start('s', caller),
    ).toMatchObject({ ok: false, status: 503, fallback: true });
    const { svc } = service({ exporter: clean });
    await svc.start('s', caller);
    expect(await svc.start('s', caller)).toMatchObject({ ok: false, status: 409 });
    expect(await svc.start('other', caller)).toEqual({
      ok: false,
      status: 409,
      error: 'not your session',
    });
  });

  it('refuses a branch without a change, and reports a code host outage', async () => {
    const same = service(
      { exporter: clean },
      {
        withQueryGit: async (operation) =>
          operation(async (args) =>
            args.join(' ').includes('symbolic-ref') ? 'refs/heads/feat/x\n' : `${head}\n`,
          ),
      },
    );
    expect(await same.svc.start('s', caller)).toMatchObject({ ok: false, status: 409 });
    const down = service(
      { exporter: clean },
      { defaultBranch: async () => Promise.reject(new Error('502')) },
    );
    expect(await down.svc.start('s', caller)).toMatchObject({ ok: false, status: 503 });
  });

  it('starts no further round while a person has to decide', async () => {
    const high = { ok: true, model: 'opus', findings: [{ id: 'F1', severity: 'HIGH', text: 'x' }] };
    const { svc, receipts, settled } = service({ exporter: clean, reviewer: high });
    const first = await svc.start('s', caller);
    await settled();
    await svc.mark('s', first.ok ? first.review.id : '', [
      { findingId: 'F1', verdict: 'declined', reason: 'bounded' },
    ]);
    await svc.start('s', caller);
    await settled();
    expect(receipts.rows[1]?.state).toBe('disputed');
    const refused = await svc.start('s', caller);
    expect(refused).toMatchObject({ ok: false, status: 409 });
    expect(refused).not.toHaveProperty('fallback');
    expect(receipts.rows).toHaveLength(2);
    // Not even when the server could not review here anyway, nor for another session.
    const deps = (svc as unknown as { deps: ReviewServiceDeps }).deps;
    const reachable = await deps.context('s', caller);
    if ('refusal' in reachable) throw new Error(reachable.refusal);
    deps.context = async () => ({ ...reachable, gateway: undefined });
    expect(await svc.start('other-session', caller)).toEqual(refused);
    deps.context = async () => ({ refusal: 'no query container', fallback: true });
    expect(await svc.start('s', caller)).toEqual(refused);
  });

  it('ends a receipt whose outcome was never saved and starts anew', async () => {
    const { svc, receipts, removed, settled } = service({
      exporter: clean,
      reviewer: { ok: true, model: null, findings: [] },
    });
    await svc.start('s', caller);
    // The background run never finished it: an hour later it still says running.
    const stuck = receipts.rows[0]!;
    stuck.startedAt = new Date(Date.now() - 3_600_000);
    const started = await svc.start('s', caller);
    await settled();
    expect(started).toMatchObject({ ok: true });
    expect(stuck).toMatchObject({ state: 'failed', error: 'The review ended without a result.' });
    // Its containers and volumes go with it, not only at the next restart.
    expect(removed).toEqual(expect.arrayContaining([`verity-review-export-${stuck.id}`]));
  });

  it('ends the receipt when the review cannot be prepared after it opened', async () => {
    const { svc, receipts } = service({ exporter: clean });
    (svc as unknown as { deps: ReviewServiceDeps }).deps.docker.inspectContainer = async () =>
      Promise.reject(new Error('gone'));
    await expect(svc.start('s', caller)).rejects.toThrow('gone');
    expect(receipts.rows[0]).toMatchObject({ state: 'failed' });
  });

  it('records a failed review instead of leaving it running when the containers fail', async () => {
    const { svc, receipts, settled } = service({ exporter: { ok: false, error: 'no history' } });
    await svc.start('s', caller);
    await settled();
    expect(receipts.rows[0]).toMatchObject({ state: 'failed', error: 'no history' });
  });

  it('shows a review only to its own session and takes triage only for its findings', async () => {
    const { svc, receipts, settled } = service({
      exporter: clean,
      reviewer: { ok: true, model: null, findings: [{ id: 'F1', severity: 'MEDIUM', text: 'x' }] },
    });
    const started = await svc.start('s', caller);
    await settled();
    const id = started.ok ? started.review.id : '';
    expect(await svc.status('another', id)).toBeUndefined();
    await svc.mark('s', id, [
      { findingId: 'F1', verdict: 'accepted' },
      { findingId: 'F9', verdict: 'declined' },
    ]);
    expect(receipts.rows[0]?.triage).toEqual([{ findingId: 'F1', verdict: 'accepted' }]);
    // A review a person passed takes no triage, yet mark still answers with it.
    const passedRow = receipts.rows[0]!;
    const before = passedRow.state;
    passedRow.state = 'overridden';
    expect(await svc.mark('s', id, [])).toMatchObject({ state: 'overridden' });
    passedRow.state = before;
    // A later mark adds to the triage and never erases what was reported.
    await svc.mark('s', id, []);
    expect(receipts.rows[0]?.triage).toEqual([{ findingId: 'F1', verdict: 'accepted' }]);
  });
});

describe('sandboxEgress', () => {
  it('takes the connector settings and egress material only', () => {
    expect(
      sandboxEgress({
        env: ['VERITY_CLAUDE_CONNECTOR_PORT=7443', 'VERITY_SESSION_ID=s', 'ANTHROPIC_API_KEY=x'],
        mounts: [
          {
            type: 'volume',
            name: 'data',
            subpath: 'secrets/claude-egress/ca',
            destination: '/run/verity/claude-egress/ca.crt',
          },
          { type: 'bind', source: '/var/run/docker.sock', destination: '/var/run/docker.sock' },
          // No subpath: the whole volume, never handed on.
          { type: 'volume', name: 'data', destination: '/run/verity/claude-egress/key' },
        ],
      } as never),
    ).toEqual({
      env: ['VERITY_CLAUDE_CONNECTOR_PORT=7443'],
      mounts: [
        {
          source: { kind: 'volume', volume: 'data', subpath: 'secrets/claude-egress/ca' },
          target: '/run/verity/claude-egress/ca.crt',
        },
      ],
    });
  });
});

describe('sweepCodeReviews', () => {
  it('fails what the last process left running and removes only finished reviews’ containers', async () => {
    const { sweepCodeReviews } = await import('./review-install.js');
    const removed: string[] = [];
    const states: Record<string, CodeReview['state']> = { old: 'failed', live: 'running' };
    const failRunning = async () => 1;
    await sweepCodeReviews(
      {
        failRunning,
        get: async (id: string) =>
          id in states ? ({ id, state: states[id] } as CodeReview) : undefined,
      },
      {
        listContainers: async () => [
          {
            id: 'c-old',
            imageId: 'i',
            labels: { 'verity.component': 'code-review', 'verity.code-review': 'old' },
          },
          {
            id: 'c-live',
            imageId: 'i',
            labels: { 'verity.component': 'code-review', 'verity.code-review': 'live' },
          },
          { id: 'c-other', imageId: 'i', labels: { 'verity.component': 'relay' } },
        ],
        listVolumes: async () => [
          {
            name: 'v-gone',
            labels: { 'verity.component': 'code-review', 'verity.code-review': 'gone' },
          },
        ],
        removeContainer: async (id) => {
          removed.push(id);
        },
        removeVolume: async (name) => {
          removed.push(name);
        },
        // The review's relay network outlives a restart like its containers.
        listNetworks: async () =>
          [
            ['a', { 'verity.component': 'code-review', 'verity.code-review': 'old' }],
            ['b', { 'verity.component': 'code-review', 'verity.code-review': 'live' }],
            ['c', { 'verity.component': 'project-network', 'verity.project-id': 'p' }],
          ].map(([digit, labels]) => ({
            Id: (digit as string).repeat(64),
            Name: `n-${digit as string}`,
            Driver: 'bridge' as const,
            Labels: labels as Record<string, string>,
            Options: null,
            Containers: {},
          })),
        removeNetwork: async (id) => {
          removed.push(`network ${id.slice(0, 1)}`);
        },
      },
      new Date(),
    );
    // Containers before their network: Docker keeps a network with an endpoint.
    expect(removed).toEqual(['c-old', 'network a', 'v-gone']);
  });
});
