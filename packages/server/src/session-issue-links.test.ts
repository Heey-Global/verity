import Fastify from 'fastify';
import type { ProjectRecord, ProjectRepositoryRecord, SessionRecord } from '@verity/store';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ISSUE_STATE_TTL_MS,
  LIST_ISSUE_STATE_TTL_MS,
  branchIssueNumber,
  createSessionIssueLinks,
  registerSessionIssueLinkRoute,
  type IssueLookup,
} from './session-issue-links.js';

let db: TestDb;
beforeAll(async () => {
  db = await createTestDb();
});
afterAll(async () => {
  await db.close();
});

const project = { id: 'p', owner: 'northwind', repo: 'app', kind: 'github' } as ProjectRecord;
const repository = (
  id: string,
  repo: string,
  extra: Partial<ProjectRepositoryRecord> = {},
): ProjectRepositoryRecord => ({
  id,
  projectId: 'p',
  name: repo,
  kind: 'github',
  owner: 'northwind',
  repo,
  forgeConnectionId: null,
  defaultBranch: null,
  isDefault: false,
  removedAt: null,
  ...extra,
});
const app = repository('default:p', 'app', { isDefault: true });
const api = repository('r-api', 'api');
const forgejo = repository('r-forge', 'docs', { kind: 'forgejo' });
const session = { sessionId: 's', projectId: 'p' };

/** The code host: issue states by `repo#number`; anything absent is open. */
let issues: Map<string, IssueLookup | 'unavailable'>;
let clock: number;
let changed: string[];
let repositories: ProjectRepositoryRecord[];

const hostRead = async (bound: ProjectRecord, number: number): Promise<IssueLookup | null> => {
  const known = issues.get(`${bound.repo}#${String(number)}`);
  if (known === 'unavailable') throw new Error('host down');
  return known ?? { state: 'open' as const, title: `${bound.repo} ${String(number)}` };
};
const viewIssue = vi.fn(hostRead);

function links() {
  return createSessionIssueLinks({
    store: {
      sessionIssueLinks: db.store.sessionIssueLinks,
      getProject: async () => project,
      listProjectRepositories: async () => repositories,
    },
    viewIssue,
    onChange: (sessionId) => changed.push(sessionId),
    log: { warn: () => undefined },
    now: () => clock,
  });
}

/** Lets background state reads finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(async () => {
  await truncateAll(db.db);
  await db.store.createSession({ sessionId: 's', worktree: '/wt/s', model: 'test' });
  issues = new Map();
  clock = 1_000_000;
  changed = [];
  repositories = [app, api, forgejo];
  viewIssue.mockReset();
  viewIssue.mockImplementation(hostRead);
});

describe('branchIssueNumber', () => {
  it('reads the issue as the app always has', () => {
    expect(branchIssueNumber('fix/123-login')).toBe(123);
    expect(branchIssueNumber('agent/d0626bd8')).toBeNull();
    expect(branchIssueNumber('feat/122')).toBeNull();
    expect(branchIssueNumber(undefined)).toBeNull();
  });
});

describe('automatic links', () => {
  it('follows the branch, naming the default repository', async () => {
    const service = links();
    expect(await service.issueFor(session, 'fix/123-login')).toEqual({
      number: 123,
      source: 'branch',
      repositoryId: 'default:p',
      kind: 'github',
      owner: 'northwind',
      repo: 'app',
    });
    expect(await service.issueFor(session, 'fix/131-help')).toMatchObject({ number: 131 });
    expect(await service.issueFor(session, 'main')).toBeNull();
    // Branch not read yet and nothing picked: the row leaves the field out.
    expect(await service.issueFor(session, undefined)).toBeUndefined();
  });

  it('hides a closed issue once the host says so, and shows it again when reopened', async () => {
    issues.set('app#123', { state: 'closed', title: 'Login' });
    const service = links();
    // Unknown yet: shown, as before this existed.
    expect(await service.issueFor(session, 'fix/123-login')).toMatchObject({ number: 123 });
    await settle();
    expect(changed).toEqual(['s']);
    expect(await service.issueFor(session, 'fix/123-login')).toBeNull();

    issues.set('app#123', { state: 'open', title: 'Login' });
    // Within its age the state is not read again: the host is asked at most
    // once per issue per LIST_ISSUE_STATE_TTL_MS, however often rows are built.
    await service.issueFor(session, 'fix/123-login');
    await settle();
    expect(viewIssue).toHaveBeenCalledTimes(1);
    clock += LIST_ISSUE_STATE_TTL_MS;
    await service.issueFor(session, 'fix/123-login');
    await settle();
    expect(await service.issueFor(session, 'fix/123-login')).toMatchObject({
      number: 123,
      title: 'Login',
    });
    expect(changed).toEqual(['s', 's']);
  });

  it('keeps the issue of an open session more current than overview rows', async () => {
    const service = links();
    await service.issueFor(session, 'fix/123-login');
    await settle();
    issues.set('app#123', { state: 'closed', title: 'Login' });
    clock += ISSUE_STATE_TTL_MS;
    await service.issueFor(session, 'fix/123-login');
    await settle();
    expect(viewIssue).toHaveBeenCalledTimes(1);
    await service.issueFor(session, 'fix/123-login', { viewing: true });
    await settle();
    expect(await service.issueFor(session, 'fix/123-login')).toBeNull();
  });

  it('asks the host about a few issues at a time', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let running = 0;
    let most = 0;
    viewIssue.mockImplementation(async (bound, number) => {
      most = Math.max(most, ++running);
      await held;
      running--;
      return { state: 'open' as const, title: `${bound.repo} ${String(number)}` };
    });
    const service = links();
    for (let number = 1; number <= 10; number++)
      await service.issueFor(session, `fix/${String(number)}-x`);
    release();
    for (let i = 0; i < 20; i++) await settle();
    expect(most).toBe(4);
    expect(viewIssue).toHaveBeenCalledTimes(10);
  });

  it('hands a finished read its slot to a waiting one, before any new read can take it', async () => {
    const pending: (() => void)[] = [];
    let running = 0;
    let most = 0;
    viewIssue.mockImplementation(async (bound, number) => {
      most = Math.max(most, ++running);
      await new Promise<void>((resolve) => pending.push(resolve));
      running--;
      return { state: 'open' as const, title: `${bound.repo} ${String(number)}` };
    });
    const service = links();
    for (let number = 1; number <= 5; number++)
      await service.issueFor(session, `fix/${String(number)}-x`);
    expect(pending).toHaveLength(4);
    // One read finishes. New issues are asked about at every step after it,
    // so one lands between the freed slot and the waiting fifth read starting.
    pending.shift()!();
    for (let number = 100; number < 120; number++) {
      void service.issueFor(session, `fix/${String(number)}-x`);
      await Promise.resolve();
    }
    for (let i = 0; i < 10; i++) await settle();
    expect(most).toBe(4);
    while (pending.length > 0) {
      pending.shift()!();
      for (let i = 0; i < 5; i++) await settle();
    }
    expect(viewIssue).toHaveBeenCalledTimes(25);
  });

  it('keeps the last known state while the host cannot be asked', async () => {
    const service = links();
    await service.issueFor(session, 'fix/123-login');
    await settle();
    issues.set('app#123', 'unavailable');
    clock += LIST_ISSUE_STATE_TTL_MS;
    await service.issueFor(session, 'fix/123-login');
    await settle();
    expect(await service.issueFor(session, 'fix/123-login')).toMatchObject({ number: 123 });
    expect(changed).toEqual([]);
  });

  it('reads the state again right after a merge of the session', async () => {
    const service = links();
    await service.issueFor(session, 'fix/123-login');
    await settle();
    issues.set('app#123', { state: 'closed', title: 'Login' });
    service.observePullRequest('s', 'open');
    service.observePullRequest('s', 'merged');
    await service.issueFor(session, 'fix/123-login');
    await settle();
    expect(await service.issueFor(session, 'fix/123-login')).toBeNull();
    // Every later poll reports the pull request merged again: no new reads.
    service.observePullRequest('s', 'merged');
    await service.issueFor(session, 'fix/123-login');
    await settle();
    expect(viewIssue).toHaveBeenCalledTimes(2);
  });

  it('keeps the plain number for a session without a project', async () => {
    const service = links();
    expect(await service.issueFor({ sessionId: 's', projectId: null }, 'fix/9-x')).toEqual({
      number: 9,
      source: 'branch',
    });
    expect(viewIssue).not.toHaveBeenCalled();
  });
});

describe('changing the link', () => {
  it('removing keeps the branch from linking that issue again, even after switching back', async () => {
    const service = links();
    expect(await service.change(session, 'fix/123-login', { action: 'remove' })).toEqual({
      ok: true,
      issue: null,
    });
    expect(changed).toEqual(['s']);
    expect(await service.issueFor(session, 'fix/131-help')).toMatchObject({ number: 131 });
    expect(await service.issueFor(session, 'feat/123-other-slug')).toBeNull();
    // A new service reads the stored state: it survives a restart.
    expect(await links().issueFor(session, 'fix/123-login')).toBeNull();
  });

  it('a picked issue wins over the branch and survives a branch switch', async () => {
    const service = links();
    const result = await service.change(session, 'fix/123-login', {
      action: 'choose',
      repositoryId: 'r-api',
      number: 123,
    });
    // The same number in another repository is another issue.
    expect(result).toEqual({
      ok: true,
      issue: {
        number: 123,
        source: 'chosen',
        repositoryId: 'r-api',
        kind: 'github',
        owner: 'northwind',
        repo: 'api',
        title: 'api 123',
      },
    });
    expect(await service.issueFor(session, 'fix/131-help')).toMatchObject({
      repositoryId: 'r-api',
      number: 123,
    });
    expect(await service.issueFor(session, undefined)).toMatchObject({ repositoryId: 'r-api' });
  });

  it('a picked issue that closes ends its link for good and the branch takes over', async () => {
    const service = links();
    await service.change(session, 'fix/131-help', {
      action: 'choose',
      repositoryId: 'r-api',
      number: 5,
    });
    issues.set('api#5', { state: 'closed', title: 'Done' });
    clock += LIST_ISSUE_STATE_TTL_MS;
    await service.issueFor(session, 'fix/131-help');
    await settle();
    expect(await service.issueFor(session, 'fix/131-help')).toMatchObject({
      source: 'branch',
      number: 131,
    });
    // The link ends in the background with a database write, which can take
    // longer than one tick on a busy runner.
    await vi.waitFor(
      async () =>
        expect(await db.store.sessionIssueLinks.get('s')).toEqual({ chosen: null, removed: [] }),
      { timeout: 5_000 },
    );
    // Reopening does not bring the choice back: it has to be picked again.
    issues.set('api#5', { state: 'open', title: 'Again' });
    clock += LIST_ISSUE_STATE_TTL_MS;
    expect(await links().issueFor(session, 'fix/131-help')).toMatchObject({ number: 131 });
  });

  it("picking the branch's own issue hands the link back to the branch", async () => {
    const service = links();
    await service.change(session, 'fix/123-login', { action: 'remove' });
    expect(
      await service.change(session, 'fix/123-login', {
        action: 'choose',
        repositoryId: 'default:p',
        number: 123,
      }),
    ).toMatchObject({ ok: true, issue: { source: 'branch', number: 123 } });
    // Following the branch again: the next branch's issue shows.
    expect(await service.issueFor(session, 'fix/131-help')).toMatchObject({
      source: 'branch',
      number: 131,
    });
  });

  it('refuses to remove while the branch is unknown, instead of answering a removal that a read undoes', async () => {
    const service = links();
    expect(await service.change(session, undefined, { action: 'remove' })).toMatchObject({
      ok: false,
      status: 503,
    });
    expect(changed).toEqual([]);
    expect(await service.issueFor(session, 'fix/123-login')).toMatchObject({ number: 123 });

    // A hand-picked issue can still go: it does not depend on the branch.
    await service.change(session, 'fix/123-login', {
      action: 'choose',
      repositoryId: 'r-api',
      number: 5,
    });
    expect(await service.change(session, undefined, { action: 'remove' })).toEqual({
      ok: true,
      issue: null,
    });
    expect(await db.store.sessionIssueLinks.get('s')).toEqual({
      chosen: null,
      removed: [{ repositoryId: 'r-api', number: 5 }],
    });
  });

  it('removing a picked issue does not fall back to the branch issue', async () => {
    const service = links();
    await service.change(session, 'fix/123-login', {
      action: 'choose',
      repositoryId: 'r-api',
      number: 5,
    });
    expect(await service.change(session, 'fix/123-login', { action: 'remove' })).toEqual({
      ok: true,
      issue: null,
    });
  });

  it('refuses issues that cannot be linked, without changing the link', async () => {
    const service = links();
    issues.set('api#7', { state: 'closed', title: 'Old' });
    const choose = (repositoryId: string, number: number) =>
      service.change(session, 'fix/123-login', { action: 'choose', repositoryId, number });
    expect(await choose('r-api', 7)).toMatchObject({ ok: false, status: 409 });
    expect(await choose('r-gone', 7)).toMatchObject({ ok: false, status: 404 });
    expect(await choose('r-forge', 7)).toMatchObject({ ok: false, status: 409 });
    issues.set('api#8', 'unavailable');
    expect(await choose('r-api', 8)).toMatchObject({ ok: false, status: 502 });
    expect(
      await service.change({ sessionId: 's', projectId: null }, 'fix/1-x', { action: 'remove' }),
    ).toMatchObject({ ok: false, status: 409 });
    expect(await db.store.sessionIssueLinks.get('s')).toEqual({ chosen: null, removed: [] });
    expect(changed).toEqual([]);
  });

  it('ignores a picked issue whose repository left the project', async () => {
    const service = links();
    await service.change(session, 'fix/123-login', {
      action: 'choose',
      repositoryId: 'r-api',
      number: 5,
    });
    repositories = [app];
    clock += 60_000;
    expect(await service.issueFor(session, 'fix/123-login')).toMatchObject({
      source: 'branch',
      number: 123,
    });
  });
});

describe('PUT /sessions/:id/issue-link', () => {
  async function server() {
    const app = Fastify();
    const change = vi.fn(async () => ({ ok: true as const, issue: null }));
    registerSessionIssueLinkRoute(app, {
      getSession: async (id) =>
        id === 's'
          ? ({ sessionId: 's', projectId: 'p', worktree: '/wt/s' } as SessionRecord)
          : undefined,
      links: { change },
      currentBranch: async () => 'fix/123-login',
    });
    await app.ready();
    return { app, change };
  }

  it('passes the change with the current branch and answers the issue after it', async () => {
    const { app, change } = await server();
    const response = await app.inject({
      method: 'PUT',
      url: '/sessions/s/issue-link',
      payload: { action: 'choose', repositoryId: 'r-api', number: 5 },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ issue: null });
    expect(change).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's' }),
      'fix/123-login',
      {
        action: 'choose',
        repositoryId: 'r-api',
        number: 5,
      },
    );
  });

  it('refuses a malformed change and an unknown session', async () => {
    const { app, change } = await server();
    const put = (url: string, payload: object) => app.inject({ method: 'PUT', url, payload });
    expect((await put('/sessions/s/issue-link', { action: 'choose', number: 5 })).statusCode).toBe(
      400,
    );
    expect((await put('/sessions/x/issue-link', { action: 'remove' })).statusCode).toBe(404);
    expect(change).not.toHaveBeenCalled();
  });
});
