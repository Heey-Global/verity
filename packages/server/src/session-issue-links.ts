import type { FastifyInstance } from 'fastify';
import {
  projectForRepository,
  type EventStore,
  type ProjectRecord,
  type ProjectRepositoryRecord,
  type SessionIssueKey,
  type SessionIssueLinkState,
  type SessionRecord,
} from '@verity/store';
import { z } from 'zod';
import type { PullRequestStatus } from './forge-provider.js';
import type { ServerContext } from './server-context.js';
import type { ServerSessionOverview } from './server-session-overview.js';

/**
 * The issue a session works on, as the session header and the overview show
 * it (docs/session-issue-links.md).
 */
export interface SessionIssue {
  number: number;
  /** `branch`: read off `<type>/<issue>-<slug>`; `chosen`: picked by hand. */
  source: 'branch' | 'chosen';
  /** The project repository the issue belongs to. Absent for a session
   * without a code host, whose chip links nowhere, as before. */
  repositoryId?: string;
  kind?: 'github' | 'forgejo';
  owner?: string;
  repo?: string;
  /** Known once the code host has been asked. */
  title?: string;
}

/** What the code host said about one issue. */
export interface IssueLookup {
  state: 'open' | 'closed';
  title: string;
}

export type SessionIssueLinkChange =
  { action: 'choose'; repositoryId: string; number: number } | { action: 'remove' };

export type SessionIssueLinkResult =
  { ok: true; issue: SessionIssue | null } | { ok: false; status: number; error: string };

/** How long a read issue state counts as current for a session someone has
 * open, and how long a host that failed is left alone. A closed issue
 * disappears from an open session at most this long after. */
export const ISSUE_STATE_TTL_MS = 5 * 60_000;
/** The same for overview rows: every live session's issue is asked about,
 * so the code host's rate limit sets the pace, not the view. A merge of the
 * session reads its issues again at once either way. */
export const LIST_ISSUE_STATE_TTL_MS = 30 * 60_000;
/** Issue reads in flight at once; the rest wait their turn. */
const MAX_ISSUE_READS = 4;
/** How long a project's repository list is reused across session rows. */
const REPOSITORIES_TTL_MS = 30_000;
const MAX_ISSUE_STATES = 2_000;
const MAX_LINK_STATES = 5_000;

/**
 * The leading issue number of a `<type>/<issue>-<slug>` branch, as the app
 * has always read it (`parseBranchIssue` in `@verity/mobile`).
 */
export function branchIssueNumber(branch: string | undefined): number | null {
  if (branch === undefined) return null;
  const match = /^[a-z]+\/(\d+)-/.exec(branch);
  if (match === null) return null;
  const issue = Number(match[1]);
  return Number.isSafeInteger(issue) && issue > 0 ? issue : null;
}

export interface SessionIssueLinkDeps {
  store: Pick<EventStore, 'sessionIssueLinks' | 'getProject' | 'listProjectRepositories'>;
  /** Reads one issue from the code host of `project` (bound to the issue's
   * repository): null when the host has no such issue. Throws when the host
   * cannot be asked. Absent without code host credentials. */
  viewIssue?: ((project: ProjectRecord, number: number) => Promise<IssueLookup | null>) | undefined;
  /** Told a session whose issue may show differently now. */
  onChange: (sessionId: string) => void;
  log: { warn(obj: object, msg: string): void };
  now?: () => number;
}

interface IssueStateEntry {
  /** Undefined until the host answered once; null when it had no such issue. */
  value?: IssueLookup | null;
  at: number;
  reading: boolean;
  /** Sessions whose issue this is, told when its state changes. */
  sessions: Set<string>;
}

interface ProjectRepositories {
  project: ProjectRecord;
  repositories: ProjectRepositoryRecord[];
}

const sameKey = (a: SessionIssueKey, b: SessionIssueKey) =>
  a.repositoryId === b.repositoryId && a.number === b.number;

function remember<K, V>(map: Map<K, V>, key: K, value: V, max: number): V {
  map.delete(key);
  map.set(key, value);
  if (map.size > max) map.delete(map.keys().next().value!);
  return value;
}

/**
 * Decides which issue each session is linked to: the issue picked by hand,
 * else the one its branch names, unless someone removed that one. An issue the
 * code host reports closed ends the link — a hand-picked one for good, a
 * branch one while it stays closed. A host that cannot be asked changes
 * nothing: the last known state, or none, keeps the issue shown.
 */
export function createSessionIssueLinks(deps: SessionIssueLinkDeps) {
  const now = deps.now ?? Date.now;
  const states = new Map<string, IssueStateEntry>();
  const links = new Map<string, Promise<SessionIssueLinkState>>();
  const projects = new Map<string, { at: number; read: Promise<ProjectRepositories | null> }>();
  const ending = new Set<string>();
  let reads = 0;
  const waiting: (() => void)[] = [];

  const linksOf = (sessionId: string): Promise<SessionIssueLinkState> => {
    const cached = links.get(sessionId);
    if (cached) return cached;
    const read = deps.store.sessionIssueLinks.get(sessionId);
    // A failed read is not remembered: the next row asks again.
    read.catch(() => links.delete(sessionId));
    return remember(links, sessionId, read, MAX_LINK_STATES);
  };

  const repositoriesOf = (
    projectId: string,
    fresh = false,
  ): Promise<ProjectRepositories | null> => {
    const cached = projects.get(projectId);
    if (cached && !fresh && now() - cached.at < REPOSITORIES_TTL_MS) return cached.read;
    const read = (async () => {
      const project = await deps.store.getProject(projectId);
      if (!project) return null;
      return { project, repositories: await deps.store.listProjectRepositories(projectId) };
    })();
    read.catch(() => projects.delete(projectId));
    remember(projects, projectId, { at: now(), read }, MAX_LINK_STATES);
    return read;
  };

  const stateKey = (projectId: string, issue: SessionIssueKey) =>
    `${projectId}\n${issue.repositoryId}\n${String(issue.number)}`;

  const readState = (
    key: string,
    entry: IssueStateEntry,
    read: () => Promise<IssueLookup | null>,
  ) => {
    entry.reading = true;
    // A finished read hands its slot straight to the next waiting one, so a
    // read started in between cannot take it as well.
    let turn: Promise<IssueLookup | null>;
    if (reads < MAX_ISSUE_READS) {
      reads++;
      // Inside the chain, so a read that throws at once still frees its slot.
      turn = Promise.resolve().then(read);
    } else turn = new Promise<void>((resolve) => waiting.push(resolve)).then(read);
    void turn
      .then(
        (value) => {
          // Only whether the issue shows is announced; a new title waits for
          // the next row, so a first read of every issue costs no update.
          const closedBefore = entry.value?.state === 'closed';
          entry.value = value;
          if (closedBefore !== (value?.state === 'closed'))
            for (const sessionId of entry.sessions) deps.onChange(sessionId);
        },
        (err: unknown) => deps.log.warn({ err, issue: key }, 'verity: issue state unavailable'),
      )
      .finally(() => {
        entry.at = now();
        entry.reading = false;
        const next = waiting.shift();
        if (next) next();
        else reads--;
      });
  };

  /** The last known state of an issue; reads it again in the background
   * once it is older than `maxAge`. */
  const peekState = (
    sessionId: string,
    project: ProjectRecord,
    repository: ProjectRepositoryRecord,
    number: number,
    maxAge: number,
  ): IssueLookup | null | undefined => {
    const view = deps.viewIssue;
    if (!view || repository.kind === 'local') return undefined;
    const key = stateKey(project.id, { repositoryId: repository.id, number });
    // Remembered again on every use: the issues rows show stay, the
    // longest unused go first.
    const entry = remember(
      states,
      key,
      states.get(key) ?? { at: 0, reading: false, sessions: new Set<string>() },
      MAX_ISSUE_STATES,
    );
    entry.sessions.add(sessionId);
    if (!entry.reading && (entry.at === 0 || now() - entry.at >= maxAge)) {
      readState(key, entry, () => view(projectForRepository(project, repository), number));
    }
    return entry.value;
  };

  const describe = (
    repository: ProjectRepositoryRecord,
    number: number,
    source: SessionIssue['source'],
    state: IssueLookup | null | undefined,
  ): SessionIssue => ({
    number,
    source,
    repositoryId: repository.id,
    ...(repository.kind === 'github' || repository.kind === 'forgejo'
      ? { kind: repository.kind }
      : {}),
    owner: repository.owner,
    repo: repository.repo,
    ...(state ? { title: state.title } : {}),
  });

  /** A hand-picked issue that was closed: the link ends, once. */
  const endChosen = (sessionId: string, chosen: SessionIssueKey): void => {
    const key = `${sessionId}\n${chosen.repositoryId}\n${String(chosen.number)}`;
    if (ending.has(key)) return;
    ending.add(key);
    void deps.store.sessionIssueLinks
      .endChosen(sessionId, chosen)
      .then((ended) => {
        links.delete(sessionId);
        if (ended) deps.onChange(sessionId);
      })
      .catch((err: unknown) =>
        deps.log.warn({ err, sessionId }, 'verity: closed issue link not ended'),
      )
      .finally(() => ending.delete(key));
  };

  const defaultRepository = (repositories: readonly ProjectRepositoryRecord[]) =>
    repositories.find((repository) => repository.isDefault);

  /**
   * The issue `session` is linked to while `branch` is checked out. Null:
   * none. Undefined: nothing can be said yet — the branch is not known and
   * nothing was picked by hand — so a row leaves the field out. `viewing`:
   * someone has the session open, whose issue is kept more current.
   */
  const issueFor = async (
    session: Pick<SessionRecord, 'sessionId' | 'projectId'>,
    branch: string | undefined,
    { viewing = false }: { viewing?: boolean } = {},
  ): Promise<SessionIssue | null | undefined> => {
    const maxAge = viewing ? ISSUE_STATE_TTL_MS : LIST_ISSUE_STATE_TTL_MS;
    const number = branchIssueNumber(branch);
    if (session.projectId === null)
      return branch === undefined
        ? undefined
        : number === null
          ? null
          : { number, source: 'branch' };
    const [state, known] = await Promise.all([
      linksOf(session.sessionId),
      repositoriesOf(session.projectId),
    ]);
    if (!known) return branch === undefined ? undefined : null;
    const { project, repositories } = known;
    const chosen = state.chosen;
    const chosenRepository = chosen
      ? repositories.find((repository) => repository.id === chosen.repositoryId)
      : undefined;
    if (chosen && chosenRepository) {
      const issue = peekState(session.sessionId, project, chosenRepository, chosen.number, maxAge);
      if (issue?.state !== 'closed')
        return describe(chosenRepository, chosen.number, 'chosen', issue);
      endChosen(session.sessionId, chosen);
    }
    if (branch === undefined) return chosen ? null : undefined;
    if (number === null) return null;
    const repository = defaultRepository(repositories);
    if (!repository || repository.kind === 'local') return { number, source: 'branch' };
    if (state.removed.some((removed) => sameKey(removed, { repositoryId: repository.id, number })))
      return null;
    const issue = peekState(session.sessionId, project, repository, number, maxAge);
    if (issue?.state === 'closed') return null;
    return describe(repository, number, 'branch', issue);
  };

  const changed = (sessionId: string) => {
    links.delete(sessionId);
    deps.onChange(sessionId);
  };

  /** Picks, or removes, the issue `session` is linked to. */
  const change = async (
    session: Pick<SessionRecord, 'sessionId' | 'projectId'>,
    branch: string | undefined,
    request: SessionIssueLinkChange,
  ): Promise<SessionIssueLinkResult> => {
    if (session.projectId === null)
      return { ok: false, status: 409, error: 'this session has no project' };
    const known = await repositoriesOf(session.projectId, true);
    if (!known) return { ok: false, status: 404, error: 'project not found' };
    const branchNumber = branchIssueNumber(branch);
    const home = defaultRepository(known.repositories);
    const branchIssue =
      home && home.kind !== 'local' && branchNumber !== null
        ? { repositoryId: home.id, number: branchNumber }
        : null;
    if (request.action === 'remove') {
      const { chosen } = await linksOf(session.sessionId);
      // With the branch unknown, only a hand-picked issue can go: its branch's
      // issue would be linked again by the next read, after an answer saying
      // the link is gone. A session whose worktree is gone keeps no branch.
      if (branch === undefined && !chosen)
        return { ok: false, status: 503, error: "the session's branch could not be read" };
      const removed = chosen ? [chosen] : [];
      if (branchIssue && !(chosen && sameKey(chosen, branchIssue))) removed.push(branchIssue);
      await deps.store.sessionIssueLinks.remove(session.sessionId, removed);
      changed(session.sessionId);
      return { ok: true, issue: (await issueFor(session, branch)) ?? null };
    }
    const repository = known.repositories.find((entry) => entry.id === request.repositoryId);
    if (!repository) return { ok: false, status: 404, error: 'repository is not connected' };
    if (repository.kind !== 'github')
      return { ok: false, status: 409, error: 'only GitHub issues can be linked by hand' };
    if (!deps.viewIssue) return { ok: false, status: 503, error: 'GitHub is not connected' };
    let issue: IssueLookup | null;
    try {
      issue = await deps.viewIssue(projectForRepository(known.project, repository), request.number);
    } catch (err) {
      deps.log.warn({ err, sessionId: session.sessionId }, 'verity: issue to link unavailable');
      return { ok: false, status: 502, error: 'GitHub could not be asked about the issue' };
    }
    if (issue === null)
      return { ok: false, status: 404, error: `issue #${String(request.number)} not found` };
    if (issue.state === 'closed')
      return { ok: false, status: 409, error: `issue #${String(request.number)} is closed` };
    const key = { repositoryId: repository.id, number: request.number };
    // What the host just said is current: rows need not ask again.
    const cacheKey = stateKey(known.project.id, key);
    const entry: IssueStateEntry = states.get(cacheKey) ?? {
      at: 0,
      reading: false,
      sessions: new Set(),
    };
    remember(states, cacheKey, entry, MAX_ISSUE_STATES);
    entry.value = issue;
    entry.at = now();
    // The branch's own issue is no choice: picking it hands the link back to
    // the branch, so a later branch switch moves it along again.
    if (branchIssue && sameKey(branchIssue, key))
      await deps.store.sessionIssueLinks.followBranch(session.sessionId, key);
    else await deps.store.sessionIssueLinks.choose(session.sessionId, key);
    changed(session.sessionId);
    return { ok: true, issue: (await issueFor(session, branch)) ?? null };
  };

  /** Whether each session's pull request was last reported merged. */
  const merged = new Map<string, boolean>();
  /**
   * Told every pull request status of a session. When it turns merged, which
   * may have closed its issues, they are read again on the next row instead
   * of after their age. Only the change counts: a merged pull request is
   * reported again with every later poll.
   */
  const observePullRequest = (sessionId: string, phase: string | undefined): void => {
    const isMerged = phase === 'merged';
    const was = merged.get(sessionId) ?? false;
    remember(merged, sessionId, isMerged, MAX_LINK_STATES);
    if (!isMerged || was) return;
    for (const entry of states.values()) {
      if (entry.sessions.has(sessionId) && !entry.reading) entry.at = 0;
    }
  };

  return { issueFor, change, observePullRequest };
}

export type SessionIssueLinks = ReturnType<typeof createSessionIssueLinks>;

const changeSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('choose'),
    repositoryId: z.string().min(1).max(200),
    number: z.number().int().positive().max(2_147_483_647),
  }),
  z.object({ action: z.literal('remove') }),
]);

/**
 * `PUT /sessions/:id/issue-link`: picks or removes the session's issue. The
 * session's execute permission is required (paired-route-policy), as for
 * renaming it; the answer is the session's issue after the change.
 */
export function registerSessionIssueLinkRoute(
  app: FastifyInstance,
  deps: {
    getSession: EventStore['getSession'];
    links: Pick<SessionIssueLinks, 'change'>;
    /** The session's current branch, when it can be read. */
    currentBranch: (session: SessionRecord) => Promise<string | undefined>;
  },
): void {
  app.put('/sessions/:id/issue-link', async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const body = changeSchema.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid issue link change' });
    const session = await deps.getSession(id);
    if (!session) return reply.code(404).send({ error: `session ${id} not found` });
    const branch = await deps.currentBranch(session).catch(() => undefined);
    const result = await deps.links.change(session, branch, body.data);
    if (!result.ok) return reply.code(result.status).send({ error: result.error });
    return { issue: result.issue };
  });
}

/**
 * Builds the server's session issue links. `announce` publishes a session's
 * overview row again; the open session reads its branch list again too.
 */
export function createServerSessionIssueLinks(
  app: { log: { warn(obj: object, msg: string): void } },
  ctx: Pick<ServerContext, 'deps' | 'resources'>,
  announce: (sessionId: string) => void,
): SessionIssueLinks & {
  /** Told every pull request status of a session (ADR 0033). */
  observePullRequestStatus: (sessionId: string, status: PullRequestStatus | null) => void;
} {
  const { deps } = ctx;
  const repositoryFor = deps.projectRepository;
  const links = createSessionIssueLinks({
    store: deps.eventStore,
    viewIssue:
      repositoryFor === undefined
        ? undefined
        : async (project, number) => {
            const repository = await repositoryFor(project);
            if (!repository) throw new Error('the code host is not connected');
            const issue = await repository.operations.viewIssue(number);
            return issue && { state: issue.state, title: issue.title };
          },
    onChange: (sessionId) => {
      announce(sessionId);
      ctx.resources.invalidate(`/sessions/${encodeURIComponent(sessionId)}/branches`);
    },
    log: app.log,
  });
  return {
    ...links,
    observePullRequestStatus: (sessionId, status) =>
      links.observePullRequest(sessionId, status?.phase),
  };
}

/** Registers `PUT /sessions/:id/issue-link` on the overview's branch reads. */
export function installSessionIssueLinkRoute(
  app: FastifyInstance,
  ctx: Pick<ServerContext, 'deps'>,
  links: Pick<SessionIssueLinks, 'change'>,
  overview: Pick<ServerSessionOverview, 'branchesForSession' | 'currentBranchCached'>,
): void {
  registerSessionIssueLinkRoute(app, {
    getSession: (id) => ctx.deps.eventStore.getSession(id),
    links,
    currentBranch: async (session) => {
      const branches = await overview.branchesForSession(session);
      return branches ? overview.currentBranchCached(branches, session.worktree) : undefined;
    },
  });
}
