import type { ServerDeps } from './server-deps.js';
import type { EventStore, ProjectRecord } from '@verity/store';
import type { createEmbeddedGitHub } from './embedded-github.js';
import type { CachedGitHubProjectTokenMint } from './github-app-token.js';
import { ForgejoTransport } from './forgejo-transport.js';
import type { ForgeDiscoveryPage, PullRequestStatus } from './forge-provider.js';
import { projectForgeProvider, projectForgejoTransport } from './project-forge-provider.js';
import { createForgejoQAMetricsSource } from './forgejo-qa-metrics-source.js';
import { withGitHubReader } from './github-rate-budget.js';
import { createProjectForgeStatusReader } from './project-forge-status.js';
import type { ProjectPullRequestBackend } from './project-pull-requests.js';
import { onlyAutomationMoved } from './code-review/automation-merge.js';

export function createEmbeddedRepositoryAccess(eventStore: EventStore) {
  const forgeRepositoryAccess = async (target: {
    owner: string;
    repo: string;
    forgeConnectionId?: string | null;
  }) => {
    if (!target.forgeConnectionId || target.forgeConnectionId === 'legacy-github') return undefined;
    const connection = await eventStore.forgeConnections.get(target.forgeConnectionId);
    if (!connection || connection.provider !== 'forgejo')
      throw new Error('Forgejo connection unavailable');
    const token = (await eventStore.forgeConnections.credentials(connection.id))?.personalToken;
    if (!token) throw new Error('Forgejo credentials unavailable');
    const transport = new ForgejoTransport(
      connection.baseUrl,
      () => Promise.resolve(token),
      connection.customCaPem,
    );
    return {
      url: `${transport.baseUrl}/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}.git`,
      token,
      authorization: `Authorization: Basic ${Buffer.from(`oauth2:${token}`).toString('base64')}`,
      customCaPem: connection.customCaPem ?? null,
    };
  };
  return forgeRepositoryAccess;
}

/** How long a repository's default branch serves. The sweep resolves every
 * session's pull requests with it; kept for a minute, it cost a charged GitHub
 * request per project each minute, since GitHub never answers the repository
 * resource with 304. A failed read is retried after five seconds. */
const DEFAULT_BRANCH_FRESH_MS = 60 * 60_000;
/** How long one listing of a repository's open pull requests serves the sweep. */
const OPEN_BRANCHES_FRESH_MS = 60_000;
/** The shortest a listing serves once activity in its project was reported. */
const OPEN_BRANCHES_ACTIVITY_MS = 10_000;

export function createEmbeddedRepositoryPullRequests(
  eventStore: EventStore,
  githubForge: ReturnType<typeof createEmbeddedGitHub>['githubForge'],
) {
  const { readProjectStatus, statusIdentity, invalidateStatus, invalidateProjectStatus } =
    createProjectForgeStatusReader((project) =>
      projectForgeProvider(eventStore, githubForge, project),
    );
  const isDefaultRepository = async (project: ProjectRecord) => {
    const stored = await eventStore.getProject(project.id);
    return (
      stored !== undefined &&
      stored.kind === project.kind &&
      stored.owner === project.owner &&
      stored.repo === project.repo
    );
  };
  const defaultBranches = new Map<string, { read: Promise<string>; expires: number }>();
  const openBranchReads = new Map<
    string,
    { read: Promise<ReadonlySet<string> | null>; at: number; expires: number }
  >();
  /** A mutation forgets the project's listings; activity, which arrives with
   * every tool call, only shortens them, so a busy agent lists at most every
   * {@link OPEN_BRANCHES_ACTIVITY_MS}. */
  // Listings are keyed by the project id first: a module repository's record
  // (`projectForRepository`) keeps its project's id.
  const forgetOpenBranches = (projectId: string, activity = false) => {
    const prefix = JSON.stringify([projectId]).slice(0, -1);
    for (const [key, entry] of openBranchReads) {
      if (!key.startsWith(prefix)) continue;
      if (activity) entry.expires = Math.min(entry.expires, entry.at + OPEN_BRANCHES_ACTIVITY_MS);
      else openBranchReads.delete(key);
    }
  };
  const listPullRequests = async (project: ProjectRecord) => {
    const provider = await projectForgeProvider(eventStore, githubForge, project);
    if (!provider?.discover) throw new Error('Pull request listing unsupported');
    const pulls = new Map<number, ForgeDiscoveryPage['pulls'][number]>();
    // Three pages cover any open list a person scans on a phone; the host's
    // pages are newest first, so a cut drops the oldest pull requests.
    for (let page = 1; page <= 3; page += 1) {
      const result = await provider.discover(project, page);
      if (result.errors?.some((error) => error.step === 'pulls'))
        throw new Error('Pull requests unavailable');
      for (const pull of result.pulls) pulls.set(pull.number, pull);
      if (result.pulls.length < 30) break;
    }
    const remember = await isDefaultRepository(project);
    const deadline = Date.now() + 12_000;
    const rows = [...pulls.values()];
    const statuses = new Array<PullRequestStatus | null>(rows.length).fill(null);
    let next = 0;
    // Statuses are read a few at a time against one budget: a cold cache over
    // many pull requests leaves the slow ones without status instead of
    // turning the whole repository unavailable.
    const worker = async () => {
      while (next < rows.length && Date.now() < deadline) {
        const index = next++;
        const pull = rows[index]!;
        if (pull.fork) continue;
        let timer: NodeJS.Timeout | undefined;
        const status = await Promise.race([
          readProjectStatus(project, pull.branch, remember, pull.number).catch(() => null),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), Math.max(0, deadline - Date.now()));
          }),
        ]).finally(() => clearTimeout(timer));
        statuses[index] =
          status && status.number === pull.number && status.phase === 'open' ? status : null;
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, rows.length) }, worker));
    return {
      webUrl: provider.cloneUrl(project).replace(/\.git$/u, ''),
      pulls: rows.map((pull, index) => ({ ...pull, status: statuses[index] ?? null })),
    };
  };
  const projectPullRequests: ProjectPullRequestBackend = {
    list: (project) => withGitHubReader('project-pulls', () => listPullRequests(project)),
    status: async (project, branch, number, options) =>
      withGitHubReader(options?.background === true ? 'session-sweep' : 'viewer', async () =>
        readProjectStatus(
          project,
          branch,
          await isDefaultRepository(project),
          number,
          true,
          options,
        ),
      ),
    defaultBranch: async (project, options) => {
      const key = JSON.stringify([
        project.id,
        project.kind,
        project.forgeConnectionId,
        project.owner,
        project.repo,
      ]);
      const cached = defaultBranches.get(key);
      const now = Date.now();
      if (options?.fresh !== true && cached && cached.expires > now) return cached.read;
      const read = (async () => {
        const provider = await projectForgeProvider(eventStore, githubForge, project);
        if (!provider) throw new Error('Repository base branch unavailable');
        return provider.repositoryOperations(project).defaultBranch();
      })();
      const remember = (entry: { read: Promise<string>; expires: number }) => {
        defaultBranches.set(key, entry);
        while (defaultBranches.size > 512)
          defaultBranches.delete(defaultBranches.keys().next().value!);
      };
      // A fresh read replaces the kept answer only once it succeeds: one failed
      // merge attempt must not take a good answer away from the sweep.
      if (options?.fresh === true) {
        void read.then(
          () => remember({ read, expires: Date.now() + DEFAULT_BRANCH_FRESH_MS }),
          () => {},
        );
        return read;
      }
      const entry = { read, expires: now + DEFAULT_BRANCH_FRESH_MS };
      remember(entry);
      void read.catch(() => {
        entry.expires = Math.min(entry.expires, Date.now() + 5_000);
      });
      return read;
    },
    openBranches: async (project) => {
      const key = JSON.stringify([
        project.id,
        project.kind,
        project.forgeConnectionId,
        project.owner,
        project.repo,
      ]);
      const cached = openBranchReads.get(key);
      const now = Date.now();
      if (cached && cached.expires > now) return cached.read;
      const read = (async (): Promise<ReadonlySet<string> | null> => {
        // Only GitHub fixes its page size; a Forgejo instance can cap pages
        // below it, and a short page would then look like the whole list.
        if (project.kind !== 'github') return null;
        const provider = await projectForgeProvider(eventStore, githubForge, project);
        return (await provider?.openPullHeads?.(project)) ?? null;
      })().catch(() => null);
      // Re-inserted so the bound below evicts the least recently listed.
      openBranchReads.delete(key);
      openBranchReads.set(key, { read, at: now, expires: now + OPEN_BRANCHES_FRESH_MS });
      while (openBranchReads.size > 512)
        openBranchReads.delete(openBranchReads.keys().next().value!);
      return read;
    },
    hasOpenPullRequest: async (project, branch) => {
      const provider = await projectForgeProvider(eventStore, githubForge, project);
      if (!provider) throw new Error('Pull request lookup unavailable');
      const pull = await provider.repositoryOperations(project).findPullRequest({ head: branch });
      return pull?.state === 'open';
    },
    invalidate: async (project) => {
      forgetOpenBranches(project.id);
      const provider = await projectForgeProvider(eventStore, githubForge, project);
      if (provider) invalidateStatus(await statusIdentity(project, provider));
    },
    automationOnlyHead: async (project, branch, head) => {
      if (project.kind !== 'github') return false;
      const provider = await projectForgeProvider(eventStore, githubForge, project);
      const moves = await provider?.branchMoves?.(project, branch);
      return moves !== null && moves !== undefined && onlyAutomationMoved(moves, head);
    },
    merge: async (project, number, expectedHeadSha) => {
      const provider = await projectForgeProvider(eventStore, githubForge, project);
      if (!provider?.repositoryPrService) return false;
      try {
        return await provider.repositoryPrService(project).mergePr(number, expectedHeadSha);
      } finally {
        // A failed cache invalidation must not turn a completed merge into an error.
        await statusIdentity(project, provider)
          .then(invalidateStatus)
          .catch(() => undefined);
      }
    },
  };
  // Server dependencies that keep GitHub polling within the shared App quota.
  const forgeStatusDeps = {
    invalidateProjectPrStatus: (projectId: string, branches?: readonly string[]) => {
      // Activity can open a pull request on any of these branches.
      forgetOpenBranches(projectId, true);
      invalidateProjectStatus(projectId, branches);
    },
    deferBackgroundForgeReads: async (projectId: string): Promise<boolean> => {
      try {
        const project = await eventStore.getProject(projectId);
        if (!project || project.kind === 'local' || project.kind === 'control_plane') return false;
        const provider = await projectForgeProvider(eventStore, githubForge, project);
        return provider?.deferBackgroundReads?.(project) ?? false;
      } catch {
        return false;
      }
    },
    githubDiagnostics: () => githubForge.rateDiagnostics?.(),
  };
  return { readProjectStatus, invalidateProjectStatus, projectPullRequests, forgeStatusDeps };
}

export function createEmbeddedRepositoryAnalysisBindings(ctx: {
  eventStore: EventStore;
  githubForge: ReturnType<typeof createEmbeddedGitHub>['githubForge'];
  githubQAAnalysis: ReturnType<typeof createEmbeddedGitHub>['githubQAAnalysis'];
  githubQAMetrics: ReturnType<typeof createEmbeddedGitHub>['githubQAMetrics'];
  readProjectStatus: ReturnType<typeof createEmbeddedRepositoryPullRequests>['readProjectStatus'];
  projectPullRequests: ProjectPullRequestBackend;
}): Pick<
  ServerDeps,
  | 'repairPullRequest'
  | 'qaAnalysisRead'
  | 'qaMetricsSource'
  | 'projectPullRequests'
  | 'repairDiscovery'
> {
  const { eventStore, githubForge, githubQAAnalysis, readProjectStatus, projectPullRequests } = ctx;
  return {
    qaMetricsSource: async (project) => {
      if (project.kind === 'forgejo') {
        const transport = await projectForgejoTransport(eventStore, project);
        return transport ? createForgejoQAMetricsSource(transport, project) : undefined;
      }
      return project.kind === 'github' || project.kind === undefined
        ? ctx.githubQAMetrics(project)
        : undefined;
    },
    repairPullRequest: async (project, number) => {
      const provider = await projectForgeProvider(eventStore, githubForge, project);
      return (await provider?.repositoryOperations(project).findPullRequest({ number })) ?? null;
    },
    qaAnalysisRead: (project, request, authorize) =>
      withGitHubReader('qa-analysis', async () => {
        if (project.kind === 'forgejo') {
          await authorize();
          const provider = await projectForgeProvider(eventStore, githubForge, project);
          if (request.action === 'pulls' && provider?.discover) {
            const page = await provider.discover(project, request.page);
            await authorize();
            return {
              data: page.pulls,
              nextPage: page.nextPage,
              checkedAt: new Date().toISOString(),
              untrusted: true,
            };
          }
          if (request.action === 'pull_status' && provider) {
            const pull = await provider
              .repositoryOperations(project)
              .findPullRequest({ number: request.number });
            await authorize();
            const status = pull ? await readProjectStatus(project, pull.head) : null;
            await authorize();
            return {
              data: status?.number === request.number ? status : null,
              checkedAt: new Date().toISOString(),
              untrusted: true,
            };
          }
          return {
            available: false,
            reason:
              'This Forgejo integration supports PR reads, not historical Actions/release analysis',
          };
        }
        if (project.kind !== 'github')
          return { available: false, reason: 'This project has no supported repository provider' };
        return githubQAAnalysis(project, request, authorize);
      }),
    projectPullRequests,
    repairDiscovery: (project, pageNumber) =>
      withGitHubReader('qa-monitoring', async () => {
        const provider = await projectForgeProvider(eventStore, githubForge, project);
        if (!provider?.discover) throw new Error('Repository monitoring unsupported');
        const firstPage = await provider.discover(project, 1);
        const olderPage = pageNumber > 1 ? await provider.discover(project, pageNumber) : undefined;
        const page = olderPage
          ? {
              ...olderPage,
              pulls: [
                ...new Map(
                  [...firstPage.pulls, ...olderPage.pulls].map((p) => [p.number, p]),
                ).values(),
              ],
              runs: [
                ...new Map([...firstPage.runs, ...olderPage.runs].map((r) => [r.id, r])).values(),
              ],
            }
          : firstPage;
        const statuses = [];
        for (const pull of page.pulls) {
          if (pull.fork) continue;
          // Monitoring is background work: finished CI on the head just listed is
          // not read again until that head moves or the observation is old.
          const status = await readProjectStatus(project, pull.branch, true, pull.number, false, {
            background: true,
            headSha: pull.sha,
          });
          if (status && status.number === pull.number && status.headSha === pull.sha)
            statuses.push({ branch: pull.branch, status });
          else await eventStore.repairs.invalidateObservation(project.id, `pr:${pull.number}`);
        }
        for (const incident of await eventStore.repairs.incidents(project.id)) {
          if (
            !incident.resource.startsWith('pr:') ||
            ['resolved', 'superseded'].includes(incident.state)
          )
            continue;
          const evidence = JSON.parse(incident.evidence) as { branch?: string };
          if (
            !evidence.branch ||
            statuses.some((row) => `pr:${row.status.number}` === incident.resource)
          )
            continue;
          const tracked = await provider.repositoryOperations(project).findPullRequest({
            number: Number(incident.resource.slice(3)),
          });
          if (tracked && tracked.state !== 'open') {
            await eventStore.repairs.retireResource(project.id, incident.resource);
            continue;
          }
          const discovered = page.pulls.find((p) => `pr:${p.number}` === incident.resource);
          const status = await readProjectStatus(
            project,
            evidence.branch,
            true,
            Number(incident.resource.slice(3)),
            false,
            { background: true, ...(discovered ? { headSha: discovered.sha } : {}) },
          );
          if (
            status &&
            `pr:${status.number}` === incident.resource &&
            (!discovered || (!discovered.fork && status.headSha === discovered.sha))
          )
            statuses.push({ branch: evidence.branch, status });
        }
        return { page, statuses };
      }),
  };
}

export function createEmbeddedProjectRepositoryBindings(ctx: {
  eventStore: EventStore;
  githubForge: ReturnType<typeof createEmbeddedGitHub>['githubForge'];
  forgeRepositoryAccess: ReturnType<typeof createEmbeddedRepositoryAccess>;
  projectTokenMint: CachedGitHubProjectTokenMint;
}): Pick<ServerDeps, 'projectRepository' | 'ghTokenMint'> {
  const { eventStore, githubForge, forgeRepositoryAccess, projectTokenMint } = ctx;
  return {
    // `verity-repo`: the project's code host executes pull request and issue actions.
    projectRepository: async (project: ProjectRecord) => {
      const provider = await projectForgeProvider(eventStore, githubForge, project);
      if (provider === undefined) return undefined;
      return {
        hostName: provider.id === 'forgejo' ? 'Forgejo' : 'GitHub',
        operations: provider.repositoryOperations(project),
        listIssues: () => provider.listIssues(project),
      };
    },
    ghTokenMint: async (project: {
      owner: string;
      repo: string;
      forgeConnectionId?: string | null;
    }) =>
      (await forgeRepositoryAccess(project))?.token ??
      // Strict: the link route reports GitHub's refusal instead of a bare "unavailable".
      projectTokenMint.strict(project),
  };
}

export function createEmbeddedRepositoryReadBindings(ctx: {
  eventStore: EventStore;
  githubForge: ReturnType<typeof createEmbeddedGitHub>['githubForge'];
}): Pick<ServerDeps, 'listProjectGitHubIssues' | 'latestRelease' | 'refreshLatestRelease'> {
  const { eventStore, githubForge } = ctx;
  return {
    listProjectGitHubIssues: async (project: ProjectRecord) =>
      (await projectForgeProvider(eventStore, githubForge, project))?.listIssues(project) ?? {
        connected: false,
        viewerLogin: null,
        issues: [],
      },
    latestRelease: (owner: string, repo: string) => githubForge.latestRelease({ owner, repo }),
    refreshLatestRelease: (owner: string, repo: string) =>
      githubForge.refreshLatestRelease({ owner, repo }),
  };
}
