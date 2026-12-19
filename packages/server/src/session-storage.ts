import { recordAssessment, type RecoveryResults } from './recovery-witness.js';
import { deferOrphans, scanOrphans } from './session-storage-orphans.js';
import {
  regenerableOutput,
  dryRunSnapshot,
  linksOnly,
  summarizePass,
  measure,
  observeCoverage,
  type Coverage,
} from './session-storage-usage.js';
import {
  rotateAfter,
  accumulateCycle,
  restoreSweep,
  saveSweep,
} from './session-storage-checkpoint.js';
import {
  usage,
  inspectRecovery,
  verifyProof,
  readProof,
  witness,
  latestProofs,
  type ProofConfig,
  type ProofRequest,
  type InventoryObservation,
} from './dependency-proof.js';
import { workspaceDependencyLinks } from './dependency-workspace-links.js';
import { dependencyInputIdentity } from './dependency-inputs.js';
import {
  recordRecoveryHolds,
  readBoundedJson,
  readDependencyCopyObservation,
  type RecoveryHolds,
  type DependencyCopyObservation,
} from './dependency-recovery.js';
import {
  atomicJson,
  compareDependencyTrees,
  reclaimPreservedDependencies,
} from './preserved-dependencies.js';
import { shareDependencyFiles } from './dependency-sharing.js';
import { recordUnproven, removeUnproven, type UnprovenRemovals } from './unproven-dependencies.js';
import { createHash } from 'node:crypto';
import { lstat, open, readFile, realpath, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve, relative, isAbsolute } from 'node:path';
import type { ProjectRecord, SessionRecord } from '@verity/store';
import type { GitOutput } from './branches.js';
import { legacySessionCodePath } from './project-code.js';
import { linkWorkspacePackages, WORKTREE_SIDECAR } from './worktree.js';
const WEEK = 7 * 24 * 60 * 60_000;
/** A session without a turn for this long gives up its private dependency
 *  installation only after its contents have been verified against a known
 *  installation. Age never proves that local edits can be regenerated. */
const IDLE_DEPENDENCIES = 3 * 24 * 60 * 60_000;
/** Spacing of the follow-up passes after one stopped at its 60-second budget. */
const CONTINUE_AFTER = 15 * 60_000;
/** How long one project's mutation may wait for an existing owner before the
 *  pass skips that project; the pass budget alone let one busy project use it all. */
const PROJECT_WAIT = 10_000;
const inputs =
  /(^|\/)(package.json|package-lock.json|npm-shrinkwrap.json|yarn.lock|pnpm-lock.yaml|pnpm-workspace.yaml|\.npmrc)$/;
export interface SessionStoragePassSummary {
  durationMs: number;
  /** False when the pass stopped at its budget or shutdown before every session. */
  completed: boolean;
  dependenciesRemoved: number;
  worktreesRetired: number;
  blockers: number;
  sessions: SessionCoverage;
  /** The most frequent blocker reasons, most frequent first. */
  topBlockers: Array<{ reason: string; count: number }>;
}
export { sessionStorageDiagnostics } from './session-storage-usage.js';
interface SessionCoverage {
  /** Sessions of collectable projects when the pass started. */
  total: number;
  /** Sessions the pass reached before it finished or stopped at its budget. */
  visited: number;
  /** Held by a dev server, preview, spawn or project teardown. */
  held: number;
  /** No recorded activity, so no idle age can be established. */
  noActivity: number;
  /** Running a turn, moving or in a meeting job: the claim was refused. */
  busy: number;
  /** Worktrees outside the project's `.verity-sessions` (Documents sessions and
   *  other layouts this collector never manages). Skipped, not blocked. */
  unmanaged?: number;
}
/** Totals since the pass that last reached every project. One pass stops at
 *  its budget and the next continues where it stopped, so a single pass shows
 *  only a share of the work; these show whether the cycle makes progress. */
export interface SessionStorageCycle {
  startedAt: string;
  passes: number;
  sessionsVisited: number;
  retriedSessions?: number | undefined;
  oldestEligibleAt?: string | undefined;
  dependenciesRemoved: number;
  worktreesRetired: number;
  /** Allocation of the dependency trees removed: verified before removal. */
  dependencyBytesRemoved: number;
}
export interface SessionStorageReport {
  coverage?: Coverage;
  aliases?: Map<string, string>;
  retries?: number;
  earlierBlockers?: { path: string; reason: string }[];
  earlierTruncated?: boolean;
  proofsTruncated?: boolean;
  samples?: Map<string, { bytes: number; linked: number; complete: boolean }>;
  cycle?: SessionStorageCycle;
  inventoryProofs?: InventoryObservation[];
  recoveryHolds?: RecoveryHolds;
  recoveryAssessment?: RecoveryResults;
  dependencyCopies?: DependencyCopyObservation[];
  /** Trees removed after the retention because no original could prove them redundant. */
  unprovenRemovals?: UnprovenRemovals;
  observedAt: string;
  /** Set once a pass has visited every project; absent while running or after a cut-short pass. */
  completed?: boolean;
  dependenciesRemoved: string[];
  worktreesRetired: string[];
  blockers: Array<{ path: string; reason: string }>;
  /** Sessions this pass reached and how many of them it could not work on.
   *  A skipped session is not a blocker on a path, but a pass that skips the
   *  same sessions every time reclaims nothing from them. */
  sessions: SessionCoverage;
  comparedDependencyBytes: number;
  /** Private copies of central dependency files replaced by links to them. */
  sharedDependencyBytes: number;
  worktreeSampledBytes: number | null;
  dependencySampledBytes: number | null;
  usageComplete: boolean;
  dryRun: boolean;
}
interface Retirement {
  version: 1;
  sessionId: string | null;
  path: string;
  sha: string;
  branch: string | null;
  sidecar: string | null;
  locked?: boolean;
}
/** The orphan sweep journals a legacy session's code sibling before any row names it. */
function ownsRetirement(entry: Retirement, session: SessionRecord): boolean {
  return (
    entry.sessionId === session.sessionId ||
    (entry.sessionId === null && basename(entry.path) === `code-${session.sessionId}`)
  );
}
async function optionalFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
async function matchesGeneration(central: string, generation: unknown) {
  if (!(await exists(central))) return false;
  if (generation === undefined) return true;
  if ((await realpath(central)) !== central) throw new Error('Unsafe central dependency reference');
  const current = (await readBoundedJson(join(central, '.verity-install.json'), 4096)) as {
    generation?: unknown;
  };
  return current?.generation === generation;
}
async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
/** A file is disposable only if another compatible installation still holds the same bytes. */
/**
 * What keeps storage collection away from a worktree. A session's pass is held
 * only by what serves from that session's worktree. Holding the whole project
 * kept every idle worktree of a project in place while any one session ran a dev
 * server or shared a preview. A public share serves a session when it names it,
 * or when its dev server previews that session; one that names neither serves
 * the main checkout. A share whose dev server is unknown holds every session.
 * The orphan pass (`sessionId` undefined) keeps the project-wide dev server and
 * local preview checks; its public shares are decided by the storage fence,
 * which counts only links that serve content now.
 */
export function storageHold(input: {
  projectId: string;
  sessionId: string | undefined;
  devServers:
    | {
        hasRunningServers(projectId: string): boolean;
        hasUnverifiedServers(projectId: string): boolean;
        hasRunningSessionServers(sessionId: string): boolean;
      }
    | undefined;
  localPreviews:
    | {
        list(sessionId: string): readonly unknown[];
        listProject(projectId: string): readonly unknown[];
      }
    | undefined;
  publicShares: readonly {
    state: string;
    sessionId?: string | null;
    devServerId?: string | null;
  }[];
  /** `previewSessionId` of the project's dev servers, keyed by id. */
  devServerSessions?: ReadonlyMap<string, string | null>;
}): string | undefined {
  const { projectId, sessionId } = input;
  if (
    sessionId
      ? input.devServers?.hasRunningSessionServers(sessionId)
      : input.devServers?.hasRunningServers(projectId) ||
        input.devServers?.hasUnverifiedServers(projectId)
  )
    return 'Managed dev server is active';
  const local = sessionId
    ? (input.localPreviews?.list(sessionId).length ?? 0)
    : (input.localPreviews?.listProject(projectId).length ?? 0);
  const publicShare =
    sessionId !== undefined &&
    input.publicShares.some((share) => {
      if (!['creating', 'active', 'revoking'].includes(share.state)) return false;
      if (share.sessionId) return share.sessionId === sessionId;
      if (!share.devServerId) return false;
      const served = input.devServerSessions?.get(share.devServerId);
      return served === undefined || served === sessionId;
    });
  return local > 0 || publicShare ? 'Public preview is active' : undefined;
}

export { regenerableOutput } from './session-storage-usage.js';
export class SessionStorage {
  onPass?: () => void;
  private endCoverage: (() => void) | undefined;
  private claim?: <T>(
    id: string,
    run: () => Promise<T>,
  ) => Promise<{ ran: true; value: T } | { ran: false }>;
  /** `sessionId` names the session whose worktree a pass would touch; `null`
   *  asks for the project-wide pass over orphaned registrations. */
  private blocked: (projectId: string, sessionId: string | null) => boolean | string = () => true;
  private flight: Promise<void> | undefined;
  private readonly shutdown = new AbortController();
  private readonly visited = new Set<string>();
  private earlier: { path: string; reason: string }[] = [];
  private truncated = false;
  private proofsTruncated = false;
  private priorProofs: InventoryObservation[] = [];
  private restored = false;
  private projectCursor: string | undefined;
  private passStartedAt = 0;
  private continuation: ReturnType<typeof setTimeout> | undefined;
  private readonly sessionCursors = new Map<string, string>();
  private cycle: SessionStorageCycle | undefined;
  lastReport?: SessionStorageReport;
  private activeReport: SessionStorageReport | undefined;
  constructor(
    private readonly deps: {
      checkpoint?: string;
      sessionBudget?: number;
      proofs?: ProofConfig;
      /** Where removals of dependency trees without a provable original are logged. */
      removalLogs?: string;
      listProjects: () => Promise<ProjectRecord[]>;
      listSessions: () => Promise<SessionRecord[]>;
      activity: (id: string) => Promise<number | null>;
      root: (project: ProjectRecord) => string;
      withGit: <T>(project: ProjectRecord, operation: (git: GitOutput) => Promise<T>) => Promise<T>;
      mutate: (
        projectId: string,
        sessionId: string | undefined,
        operation: () => Promise<void>,
        signal?: AbortSignal,
      ) => Promise<void>;
      /**
       * Holds what collecting one session touches (that session's dev servers
       * and previews) without the project-wide barrier of {@link mutate}, which
       * waits for every other session to be idle. Used for running projects;
       * throws when the project's sandbox is not running.
       */
      mutateSession?: (
        projectId: string,
        sessionId: string,
        operation: () => Promise<void>,
        signal?: AbortSignal,
      ) => Promise<void>;
      pr: (project: ProjectRecord, branch: string) => Promise<{ phase: string } | null>;
      wake?: (project: ProjectRecord, sessionId: string) => Promise<void>;
      now?: () => number;
      dryRun?: boolean;
      gitRoot?: string;
      /** Delay before a pass cut short at its budget continues on its own;
       *  0 disables continuation. */
      continueAfterMs?: number;
      /** Cap on one project's wait for its mutation; defaults to 10 s. */
      projectWaitMs?: number;
      /** One line per pass. Without it a pass that removes nothing and one that
       *  never finishes look the same from outside. */
      log?: (summary: SessionStoragePassSummary) => void;
    },
  ) {}
  bind(
    claim: NonNullable<SessionStorage['claim']>,
    blocked: (projectId: string, sessionId: string | null) => boolean | string,
  ): void {
    this.claim = claim;
    this.blocked = blocked;
  }
  private async needsProofExclusion(project: ProjectRecord, path: string) {
    try {
      const root = await this.safeRoot(project, path);
      const modules = join(path, 'node_modules');
      if (!(await lstat(modules)).isDirectory()) return false;
      const receipt = (await readBoundedJson(join(modules, '.verity-install.json'), 4096)) as {
        identity?: unknown;
        generation?: unknown;
      };
      return (
        typeof receipt?.identity === 'string' &&
        /^[a-f0-9]{64}$/u.test(receipt.identity) &&
        !(await matchesGeneration(
          join(root, '.git', 'verity-dependencies', receipt.identity, 'node_modules'),
          receipt.generation,
        )) &&
        this.deps.proofs !== undefined &&
        (await readProof(this.deps.proofs, root, modules, receipt.identity)).checked === true
      );
    } catch {
      return false;
    }
  }
  async inventoryProof(
    session: SessionRecord,
    request: ProofRequest,
    authorized: () => Promise<boolean>,
  ) {
    const config = this.deps.proofs;
    const project = (await this.deps.listProjects()).find((p) => p.id === session.projectId);
    if (!config || this.deps.dryRun || !project) throw new Error('Comparison proofs unavailable');
    const root = await this.safeRoot(project, session.worktree);
    return witness(
      config,
      root,
      session.worktree,
      request,
      AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(25000)]),
      authorized,
    );
  }
  private async safeRoot(project: ProjectRecord, path: string): Promise<string> {
    const root = resolve(this.deps.root(project));
    const sessions = join(root, '.verity-sessions');
    if (
      dirname(path) !== sessions ||
      path !== resolve(path) ||
      (await realpath(root)) !== root ||
      (await realpath(sessions)) !== sessions ||
      (await realpath(join(root, '.git'))) !== join(root, '.git')
    )
      throw new Error('Unknown or symlinked worktree root');
    if ((await exists(path)) && (await lstat(path)).isSymbolicLink())
      throw new Error('Worktree is a symlink');
    return root;
  }
  private hostGitPath(root: string, recorded: string): string {
    if (!this.deps.gitRoot) return recorded;
    const subpath = relative(this.deps.gitRoot, recorded);
    if (isAbsolute(subpath) || subpath === '..' || subpath.startsWith('../'))
      throw new Error('Git worktree path escapes its sandbox');
    return resolve(root, subpath);
  }
  private async registrations(
    root: string,
    git: GitOutput,
  ): Promise<Map<string, string | undefined>> {
    const entries = new Map<string, string | undefined>();
    let current: string | undefined;
    for (const field of (await git(['-C', root, 'worktree', 'list', '--porcelain', '-z'])).split(
      '\0',
    )) {
      if (field.startsWith('worktree ')) {
        // A worktree registered outside the sandbox's checkout (created by hand
        // on the host, or by another tool) is never one this collector made or
        // may touch. Skipping it keeps the rest of the list usable: throwing
        // here held every worktree and the orphan pass of the whole project.
        try {
          current = this.hostGitPath(root, field.slice(9));
        } catch {
          current = undefined;
          continue;
        }
        entries.set(current, undefined);
      } else if (current && (field === 'locked' || field.startsWith('locked ')))
        entries.set(current, field.slice(7));
    }
    return entries;
  }
  private manifest(root: string, path: string): string {
    return join(
      root,
      '.git',
      'verity-storage',
      `retired-${createHash('sha256').update(path).digest('hex')}.json`,
    );
  }
  private async retirementSource(root: string, path: string): Promise<string | null> {
    const journal = this.manifest(root, path);
    if (!(await exists(journal))) return null;
    if ((await realpath(dirname(journal))) !== dirname(journal) || !(await lstat(journal)).isFile())
      throw new Error('Unsafe worktree retirement journal');
    return optionalFile(journal);
  }
  async canRestoreMany(sessions: readonly SessionRecord[]): Promise<Map<string, boolean>> {
    if (sessions.length === 0) return new Map();
    try {
      const projects = await this.deps.listProjects();
      return new Map(
        await Promise.all(
          sessions.map(
            async (session) =>
              [session.sessionId, await this.canRestore(session, projects)] as const,
          ),
        ),
      );
    } catch {
      return new Map(sessions.map((session) => [session.sessionId, false]));
    }
  }

  async canRestore(session: SessionRecord, projects?: readonly ProjectRecord[]): Promise<boolean> {
    try {
      const project = (projects ?? (await this.deps.listProjects())).find(
        (p) => p.id === session.projectId,
      );
      if (!project || project.kind === 'control_plane') return false;
      const root = await this.safeRoot(project, session.worktree);
      const entry = JSON.parse(
        (await this.retirementSource(root, session.worktree)) ?? 'null',
      ) as Retirement | null;
      return (
        entry !== null &&
        entry.version === 1 &&
        ownsRetirement(entry, session) &&
        entry.path === session.worktree &&
        /^[a-f0-9]{40,64}$/.test(entry.sha) &&
        (entry.branch === null || typeof entry.branch === 'string') &&
        (entry.sidecar === null || typeof entry.sidecar === 'string') &&
        (entry.locked === undefined || typeof entry.locked === 'boolean')
      );
    } catch {
      return false;
    }
  }
  /** A directory is incomplete until its durable retirement record has been cleared. */
  async hasPendingWorkspaceRecovery(session: SessionRecord): Promise<boolean> {
    const project = (await this.deps.listProjects()).find((p) => p.id === session.projectId);
    if (!project || project.kind === 'control_plane') return false;
    const root = resolve(this.deps.root(project));
    if (dirname(session.worktree) !== join(root, '.verity-sessions')) return false;
    return lstat(this.manifest(root, session.worktree)).then(
      () => true,
      (error: unknown) => {
        if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? ''))
          return false;
        throw error;
      },
    );
  }

  async ensureWorkspace(session: SessionRecord): Promise<void> {
    const project = (await this.deps.listProjects()).find((p) => p.id === session.projectId);
    if (!project || project.kind === 'control_plane') return;
    if (dirname(session.worktree) !== join(resolve(this.deps.root(project)), '.verity-sessions'))
      return;
    // Ordinary sessions need no recovery and may use unmanaged repository layouts.
    // Require the stricter retirement boundary only when a journal actually exists.
    try {
      if (!(await exists(this.manifest(resolve(this.deps.root(project)), session.worktree))))
        return;
    } catch (error) {
      // Linked checkouts use a .git file and cannot contain our retirement journal.
      if ((error as NodeJS.ErrnoException).code === 'ENOTDIR') return;
      throw error;
    }
    const root = await this.safeRoot(project, session.worktree);
    const path = this.manifest(root, session.worktree);
    const source = await this.retirementSource(root, session.worktree);
    if (!source) return;
    const entry = JSON.parse(source) as Retirement;
    if (
      entry.version !== 1 ||
      !ownsRetirement(entry, session) ||
      entry.path !== session.worktree ||
      !/^[a-f0-9]{40,64}$/.test(entry.sha) ||
      (entry.branch !== null && typeof entry.branch !== 'string') ||
      (entry.sidecar !== null && typeof entry.sidecar !== 'string') ||
      (entry.locked !== undefined && typeof entry.locked !== 'boolean')
    ) {
      throw new Error('Worktree retirement journal does not match this session');
    }
    await this.deps.wake?.(project, session.sessionId);
    await this.deps.withGit(project, async (git) => {
      if (!(await exists(session.worktree))) {
        let ref = entry.sha;
        if (entry.branch) {
          const current = await git([
            '-C',
            root,
            'rev-parse',
            '--verify',
            `refs/heads/${entry.branch}`,
          ]).catch(() => '');
          if (current.trim() === entry.sha) ref = entry.branch;
        }
        await git([
          '-C',
          root,
          'worktree',
          'add',
          ...(ref === entry.sha ? ['--detach'] : []),
          '--',
          relative(root, session.worktree),
          ref,
        ]);
      }
      if ((await git(['-C', session.worktree, 'rev-parse', 'HEAD'])).trim() !== entry.sha) {
        throw new Error('Restored worktree differs from its retirement journal');
      }
      if (entry.sidecar !== null && !(await exists(join(session.worktree, WORKTREE_SIDECAR)))) {
        const file = await open(join(session.worktree, WORKTREE_SIDECAR), 'wx', 0o600);
        try {
          await file.writeFile(entry.sidecar);
          await file.sync();
        } finally {
          await file.close();
        }
      }
      if (entry.locked) {
        const registrations = await this.registrations(root, git);
        const reason = registrations.get(session.worktree);
        if (reason !== undefined && reason !== 'Verity session: managed by server')
          throw new Error('Restored worktree has an unknown lock');
        if (reason === undefined)
          await git([
            '-C',
            root,
            'worktree',
            'lock',
            '--reason',
            'Verity session: managed by server',
            '--',
            relative(root, session.worktree),
          ]);
      }
      linkWorkspacePackages(root, session.worktree);
      // Keep the durable recovery record until the directory is complete; source refs stay pinned.
      await rm(path);
    });
  }
  stop(): Promise<void> {
    this.shutdown.abort();
    clearTimeout(this.continuation);
    this.continuation = undefined;
    return this.flight ?? Promise.resolve();
  }
  runOnce(): Promise<void> {
    if (this.shutdown.signal.aborted) return Promise.resolve();
    if (this.flight) return this.flight;
    clearTimeout(this.continuation);
    this.continuation = undefined;
    const startedAt = Date.now();
    const previous = this.lastReport;
    this.flight = this.sweep().finally(async () => {
      const report = this.activeReport;
      this.activeReport = undefined;
      this.endCoverage?.();
      this.endCoverage = undefined;
      // Only a report this pass produced: one that failed before starting its
      // own would otherwise count the previous pass twice.
      if (report && report !== previous) this.foldCycle(report);
      if (report) this.lastReport = report;
      if (report?.completed) this.visited.clear();
      if (report && report !== previous) {
        if (report.completed) {
          this.earlier = [];
          this.priorProofs = [];
          this.truncated = false;
          this.proofsTruncated = false;
        } else {
          const unique = latestProofs(report.inventoryProofs ?? []);
          this.priorProofs = unique.slice(-500);
          this.proofsTruncated ||= unique.length > 500;
          const all = [...this.earlier, ...report.blockers];
          this.truncated ||= all.length > 500;
          this.earlier = all
            .slice(0, 500)
            .map(({ path, reason }) => ({ path, reason: reason.slice(0, 500) }));
        }
        if (this.deps.checkpoint)
          try {
            const result = await saveSweep(
              this.deps.checkpoint,
              this.visited,
              this.cycle,
              this.earlier,
              this.truncated,
              this.projectCursor,
              this.sessionCursors,
              this.priorProofs,
              this.proofsTruncated,
              this.deps,
              report.recoveryAssessment,
            );
            if (result === 'partial') {
              this.cycle = undefined;
              this.earlier = [];
              this.proofsTruncated ||= this.priorProofs.length > 0;
              this.priorProofs = [];
              this.truncated = true;
              report.earlierTruncated = true;
              report.blockers.push({
                path: this.deps.checkpoint,
                reason: 'Partial cycle: checkpoint capacity exceeded',
              });
              if (!this.shutdown.signal.aborted)
                await measure(
                  this.deps.root,
                  report,
                  await this.deps.listProjects(),
                  await this.deps.listSessions(),
                );
            }
          } catch {
            report.blockers.push({
              path: this.deps.checkpoint,
              reason: 'Cannot save storage cycle',
            });
          }
      }
      this.flight = undefined;
      if (report && this.deps.log) this.deps.log(summarizePass(report, Date.now() - startedAt));
      if (this.cycle && !this.shutdown.signal.aborted) this.scheduleContinuation();
      if (report && report !== previous) this.onPass?.();
    });
    return this.flight;
  }
  private clearEarlier(report: SessionStorageReport, path: string, tree = true) {
    if (tree && report.inventoryProofs)
      report.inventoryProofs = report.inventoryProofs.filter(
        (row) => row.path !== join(path, 'node_modules'),
      );
    if (!this.earlier.length) return;
    this.earlier = this.earlier.filter(
      (b) => b.path !== path && (!tree || !b.path.startsWith(path + '/')),
    );
    report.earlierBlockers = this.earlier;
  }
  private foldCycle(report: SessionStorageReport): void {
    const cycle = accumulateCycle(this.cycle, report);
    report.cycle = { ...cycle };
    this.cycle = report.completed ? undefined : cycle;
  }
  get resumeDelay() {
    return this.continuation ? (this.deps.continueAfterMs ?? CONTINUE_AFTER) : null;
  }
  private scheduleContinuation(): void {
    const delay = this.deps.continueAfterMs ?? CONTINUE_AFTER;
    if (delay <= 0 || this.continuation !== undefined) return;
    this.continuation = setTimeout(() => {
      this.continuation = undefined;
      void this.runOnce().catch(() => undefined);
    }, delay);
    this.continuation.unref?.();
  }
  private async sweep(): Promise<void> {
    if (!this.claim) return;
    const now = this.deps.now?.() ?? Date.now();
    const signal = AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(60_000)]);
    const report: SessionStorageReport = {
      observedAt: new Date(now).toISOString(),
      dependenciesRemoved: [],
      worktreesRetired: [],
      blockers: [],
      sessions: { total: 0, visited: 0, held: 0, noActivity: 0, busy: 0, unmanaged: 0 },
      comparedDependencyBytes: 0,
      sharedDependencyBytes: 0,
      worktreeSampledBytes: null,
      dependencySampledBytes: null,
      usageComplete: false,
      dryRun: this.deps.dryRun ?? false,
    };
    if (this.cycle && this.lastReport?.recoveryAssessment)
      report.recoveryAssessment = structuredClone(this.lastReport.recoveryAssessment);
    this.activeReport = report;
    const checkpoint = this.deps.checkpoint;
    if (checkpoint && !this.restored) {
      this.restored = true;
      try {
        const saved = await restoreSweep(checkpoint, this.deps);
        if (saved) {
          this.cycle = saved.cycle;
          if (saved.cycle && saved.recoveryAssessment)
            report.recoveryAssessment = saved.recoveryAssessment;
          this.proofsTruncated = saved.proofsTruncated ?? false;
          this.priorProofs = saved.proofs ?? [];
          this.projectCursor = saved.project;
          for (const [project, id] of saved.cursors ?? []) this.sessionCursors.set(project, id);
          this.earlier = saved.blockers ?? [];
          this.truncated = saved.truncated ?? false;
          for (const key of saved.visited) this.visited.add(key);
        }
      } catch {
        report.blockers.push({ path: checkpoint, reason: 'Cannot restore storage cycle' });
      }
    }
    if (this.priorProofs.length) report.inventoryProofs = [...this.priorProofs];
    report.earlierBlockers = this.earlier;
    report.proofsTruncated = this.proofsTruncated;
    report.earlierTruncated = this.truncated;
    this.passStartedAt = now;
    const projects = await this.deps.listProjects();
    const sessions = await this.deps.listSessions();
    const finishCoverage = observeCoverage(report, projects, sessions, this.visited);
    this.endCoverage = () => finishCoverage(this.cycle, signal, this.deps.now?.() ?? Date.now());
    // A pass stops at its budget. Starting the next one where this one stopped
    // (past the entry it was working on) lets every session be reached in turn,
    // instead of the same first entries consuming every budget.
    for (const project of rotateAfter(projects, (p) => p.id, this.projectCursor)) {
      if (signal.aborted) return;
      this.projectCursor = project.id;
      if (project.kind === 'control_plane') continue;
      const owned = rotateAfter(
        sessions.filter((s) => s.projectId === project.id),
        (s) => s.sessionId,
        this.sessionCursors.get(project.id),
      );
      // Canonical where the paths exist: a symlinked data root spells the same
      // directory differently from the stored worktree path.
      const canonical = (path: string) => realpath(path).catch(() => resolve(path));
      const managedRoot = await canonical(join(this.deps.root(project), '.verity-sessions'));
      // Each mutation waits for an existing owner under its own cap, inside the
      // pass budget. A wait that reaches it skips the rest of this project.
      const projectWait = this.deps.projectWaitMs ?? PROJECT_WAIT;
      const waitSignal = () => AbortSignal.any([signal, AbortSignal.timeout(projectWait)]);
      let skipped = false;
      for (const session of owned) {
        if (signal.aborted) return;
        const key = JSON.stringify([project.id, session.sessionId]);
        if (this.visited.has(key)) continue;
        if (report.sessions.visited >= (this.deps.sessionBudget ?? Infinity)) return;
        this.sessionCursors.set(project.id, session.sessionId);
        finishCoverage.cursor = key;
        report.sessions.visited++;
        const rollback = dryRunSnapshot(report);
        try {
          // Reject unmanaged layouts before claiming the session.
          if ((await canonical(dirname(session.worktree))) !== managedRoot) {
            report.sessions.unmanaged = (report.sessions.unmanaged ?? 0) + 1;
            // Documents sessions are expected there; any other layout (or a root
            // spelled differently from the session's path) stays visible.
            if (basename(dirname(resolve(session.worktree))) !== '.verity-document-sessions')
              report.blockers.push({
                path: session.worktree,
                reason: 'Unknown or symlinked worktree root',
              });
            continue;
          }
          if (this.visited.has('retry:' + key)) {
            this.clearEarlier(report, session.worktree);
            report.retries = (report.retries ?? 0) + 1;
          }
          const hold = this.blocked(project.id, session.sessionId);
          if (hold) {
            report.blockers.push({
              path: session.worktree,
              reason: typeof hold === 'string' ? hold : 'Session held',
            });
            report.sessions.held++;
            continue;
          }
          const activity = await this.deps.activity(session.sessionId);
          if (activity === null) {
            report.sessions.noActivity++;
            continue;
          }
          const claimed = await this.claim(session.sessionId, async () => {
            // A running project's session is collected under its own hold only.
            // The project-wide barrier needs every other session idle, which a busy
            // project never is: behind it, a project whose sessions always work
            // somewhere never gave up an installation or retired a worktree.
            const proofCandidate =
              this.deps.proofs?.mode === 'enforce' &&
              now - activity >= IDLE_DEPENDENCIES &&
              (await this.needsProofExclusion(project, session.worktree));
            const mutate =
              !proofCandidate && this.deps.mutateSession && project.state === 'active'
                ? this.deps.mutateSession
                : this.deps.mutate;
            const wait = waitSignal();
            let started = false;
            let refreshing = false;
            try {
              await mutate(
                project.id,
                session.sessionId,
                async () => {
                  started = true;
                  const lateHold = this.blocked(project.id, session.sessionId);
                  if (lateHold) {
                    report.sessions.held++;
                    report.blockers.push({
                      path: session.worktree,
                      reason: typeof lateHold === 'string' ? lateHold : 'Session held',
                    });
                    return;
                  }
                  refreshing = true;
                  const fresh = (await this.deps.listSessions()).find(
                    (s) => s.sessionId === session.sessionId,
                  );
                  const latest = await this.deps.activity(session.sessionId);
                  refreshing = false;
                  if (!fresh || fresh.worktree !== session.worktree || latest === null) return;
                  const retired = report.worktreesRetired.length;
                  const removed = report.dependenciesRemoved.length;
                  await this.deps.withGit(project, (git) =>
                    this.reclaim(
                      project,
                      session.worktree,
                      session.sessionId,
                      git,
                      report,
                      signal,
                      now - latest >= WEEK,
                      now - latest >= IDLE_DEPENDENCIES,
                      mutate === this.deps.mutate,
                      latest,
                    ),
                  );
                  if (report.worktreesRetired.length > retired)
                    finishCoverage.eligible(latest + WEEK);
                  if (
                    now - latest >= IDLE_DEPENDENCIES &&
                    report.dependenciesRemoved
                      .slice(removed)
                      .includes(join(session.worktree, 'node_modules'))
                  )
                    finishCoverage.eligible(latest + IDLE_DEPENDENCIES);
                },
                wait,
              );
            } catch (error) {
              if (refreshing || (!started && wait.aborted && !signal.aborted)) skipped = true;
              report.blockers.push({
                path: session.worktree,
                reason: error instanceof Error ? error.message : String(error),
              });
            }
          });
          if (!claimed.ran) {
            report.sessions.busy++;
            report.blockers.push({ path: session.worktree, reason: 'Session claim unavailable' });
          }
          if (skipped) break;
        } catch (error) {
          skipped = !this.visited.has('retry:' + key);
          if (!skipped) this.visited.add(JSON.stringify([project.id, null, null, 'deferred']));
          if (!checkpoint && skipped) throw error;
          report.blockers.push({
            path: session.worktree,
            reason: error instanceof Error ? error.message : String(error),
          });
          if (skipped) break;
        } finally {
          if (signal.aborted)
            report.blockers.push({ path: session.worktree, reason: 'Storage pass interrupted' });
          const retry = 'retry:' + key;
          if ((skipped || signal.aborted) && !this.visited.has(retry)) rollback?.();
          if ((skipped || signal.aborted) && this.visited.has(retry))
            this.visited.add(JSON.stringify([project.id, null, null, 'deferred']));
          this.visited.add((skipped || signal.aborted) && !this.visited.has(retry) ? retry : key);
        }
      }
      if (!signal.aborted && !skipped) this.sessionCursors.delete(project.id);
      const orphanKey = JSON.stringify([project.id, null]);
      if (this.visited.has(orphanKey)) continue;
      // Orphans are registered Git worktrees, never directory-name guesses. A
      // project whose checkout has no Git directory (a Documents-only local
      // project) has no registrations: asking Git only produced a failure.
      if (signal.aborted || skipped) continue;
      const projectRoot = resolve(this.deps.root(project));
      this.clearEarlier(report, projectRoot, false);
      if (!(await exists(join(projectRoot, '.git')).catch(() => true))) {
        this.visited.add(orphanKey);
        continue;
      }
      const checkHold = () => {
        const held = this.blocked(project.id, null);
        if (held)
          report.blockers.push({
            path: projectRoot,
            reason: typeof held === 'string' ? 'Orphan scan held: ' + held : 'Project held',
          });
        return held;
      };
      const before = this.visited.size;
      try {
        if (checkHold()) continue;
        await this.deps.mutate(
          project.id,
          undefined,
          async () => {
            if (checkHold()) return;
            await this.deps.withGit(project, async (git) => {
              const root = resolve(this.deps.root(project));
              const journal = join(root, '.git', 'verity-storage', 'orphans.json');
              const old = JSON.parse((await optionalFile(journal)) ?? '{}') as Record<
                string,
                number
              >;
              const current = await scanOrphans({
                root,
                projectId: project.id,
                now,
                grace: WEEK,
                snapshot: () => dryRunSnapshot(report),
                onRetry: (path) => this.clearEarlier(report, path),
                saveReset: async (remaining) => {
                  if (!this.deps.dryRun) await atomicJson(journal, remaining);
                },
                old,
                sessions: await this.deps.listSessions(),
                paths: (await this.registrations(root, git)).keys(),
                visited: this.visited,
                signal,
                reclaim: (path) =>
                  this.reclaim(project, path, null, git, report, signal, true, true, true),
                blockers: report.blockers,
              });
              if (!current) return;
              if (!this.deps.dryRun) await atomicJson(journal, current);
              this.visited.add(orphanKey);
            });
          },
          waitSignal(),
        );
      } catch (error) {
        report.blockers.push({
          path: this.deps.root(project),
          reason: error instanceof Error ? error.message : String(error),
        });
      } finally {
        if (this.visited.size === before)
          deferOrphans(this.visited, project.id, projectRoot, report.blockers);
      }
    }
    if (signal.aborted) return;
    if (
      projects.some(
        (p) => p.kind !== 'control_plane' && !this.visited.has(JSON.stringify([p.id, null])),
      ) ||
      sessions.some(
        (s) =>
          projects.some((p) => p.kind !== 'control_plane' && p.id === s.projectId) &&
          !this.visited.has(JSON.stringify([s.projectId, s.sessionId])),
      )
    )
      return;
    report.completed = true;
    await measure(this.deps.root, report, projects, sessions);
  }
  private async reclaimDependencies(
    root: string,
    path: string,
    git: GitOutput,
    report: SessionStorageReport,
    signal: AbortSignal,
    idleDependencies: boolean,
    confirm: () => Promise<void>,
    idleSince?: number,
  ): Promise<void> {
    // Separate steps: a preserved copy that fails must not keep the private
    // installation of an idle session in place, nor the other way round.
    for (const step of [
      () => this.reclaimPreservedDependencies(root, path, git, report, signal),
      // An idle session gives its installation up; an active one shares it.
      async () => {
        if (idleDependencies)
          await this.removeIdleDependencies(root, path, git, report, signal, confirm, idleSince);
        else
          report.sharedDependencyBytes += (
            await shareDependencyFiles(root, path, signal, this.deps.dryRun)
          ).bytes;
      },
    ])
      try {
        await step();
      } catch (error) {
        report.blockers.push({
          path,
          reason: error instanceof Error ? error.message : String(error),
        });
        if (signal.aborted) break;
      }
  }
  private async reclaim(
    project: ProjectRecord,
    path: string,
    sessionId: string | null,
    git: GitOutput,
    report: SessionStorageReport,
    signal: AbortSignal,
    retireWorktree = true,
    idleDependencies = false,
    exclusive = false,
    idleSince?: number,
  ): Promise<void> {
    const root = await this.safeRoot(project, path);
    const firstRemoval = report.dependenciesRemoved.length;
    const firstBlocker = report.blockers.length;
    try {
      await this.reclaimDependencies(
        root,
        path,
        git,
        report,
        signal,
        idleDependencies,
        async () => {
          if (!exclusive || this.blocked(project.id, sessionId))
            throw new Error('Dependency writer exclusion unavailable');
          if (sessionId === null) {
            // Orphans already passed the week-long registration grace period
            // under the project-wide fence. Check ownership again after hashing.
            const owners = await this.deps.listSessions();
            if (
              owners.some(
                (s) =>
                  s.worktree === path || legacySessionCodePath(s.worktree, s.sessionId) === path,
              ) ||
              (await this.safeRoot(project, path)) !== root ||
              !(await this.registrations(root, git)).has(path) ||
              this.blocked(project.id, null)
            )
              throw new Error('Orphan registration or owner changed');
            return;
          }
          const latest = await this.deps.activity(sessionId);
          const fresh = (await this.deps.listSessions()).find((s) => s.sessionId === sessionId);
          if (
            latest === null ||
            this.passStartedAt - latest < IDLE_DEPENDENCIES ||
            fresh?.worktree !== path ||
            fresh.projectId !== project.id ||
            (await this.safeRoot(project, path)) !== root
          )
            throw new Error('Dependency activity or owner changed');
        },
        idleSince,
      );
      if (!(await exists(path))) return;
      const holds = report.blockers.slice(firstBlocker).map((hold) => ({
        ...hold,
        path: hold.path === path ? join(path, 'node_modules') : hold.path,
      }));
      const gitDir = this.hostGitPath(
        root,
        (await git(['-C', path, 'rev-parse', '--absolute-git-dir'])).trim(),
      );
      if (
        dirname(gitDir) !== join(root, '.git', 'worktrees') ||
        (await realpath(gitDir)) !== gitDir
      )
        throw new Error('Worktree Git directory is unknown or symlinked');
      if ((report.dependencyCopies?.length ?? 0) < 20) {
        const copy = await readDependencyCopyObservation(gitDir, path);
        if (copy) (report.dependencyCopies ??= []).push(copy);
      }
      const recovery = await recordRecoveryHolds(
        gitDir,
        holds,
        this.passStartedAt,
        signal,
        this.deps.dryRun,
      );
      const previous = report.recoveryHolds;
      report.recoveryHolds = {
        count: (previous?.count ?? 0) + recovery.count,
        sampledBytes: (previous?.sampledBytes ?? 0) + recovery.sampledBytes,
        oldestObservedAt: Math.min(
          previous?.oldestObservedAt ?? Infinity,
          recovery.oldestObservedAt ?? Infinity,
        ),
        complete: (previous?.complete ?? true) && recovery.complete,
      };
      if (!Number.isFinite(report.recoveryHolds.oldestObservedAt))
        report.recoveryHolds.oldestObservedAt = null;
      // Retiring a worktree removes its Git recovery directory as well. A hold
      // therefore protects the entire graph, including preserved workspace links.
      if (holds.length) return;
      try {
        await this.reclaimContents(project, path, sessionId, git, report, signal, retireWorktree);
      } catch (error) {
        const lateHolds = report.blockers
          .slice(firstBlocker)
          .filter((hold) => hold.path === join(path, 'node_modules'));
        if (lateHolds.length) {
          const late = await recordRecoveryHolds(
            gitDir,
            lateHolds,
            this.passStartedAt,
            signal,
            this.deps.dryRun,
          );
          report.recoveryHolds = {
            count: (report.recoveryHolds?.count ?? 0) + late.count,
            sampledBytes: (report.recoveryHolds?.sampledBytes ?? 0) + late.sampledBytes,
            oldestObservedAt: Math.min(
              report.recoveryHolds?.oldestObservedAt ?? Infinity,
              late.oldestObservedAt ?? Infinity,
            ),
            complete: (report.recoveryHolds?.complete ?? true) && late.complete,
          };
        }
        throw error;
      }
    } finally {
      // Restore wiring only for installations this pass verified and removed.
      // A rejected private graph can contain intentionally customized workspace links.
      if (
        !this.deps.dryRun &&
        report.dependenciesRemoved.slice(firstRemoval).includes(join(path, 'node_modules')) &&
        (await exists(path))
      )
        linkWorkspacePackages(root, path);
    }
  }
  private async reclaimPreservedDependencies(
    root: string,
    path: string,
    git: GitOutput,
    report: SessionStorageReport,
    signal: AbortSignal,
  ): Promise<void> {
    if (!(await exists(path))) return;
    const gitDir = this.hostGitPath(
      root,
      (await git(['-C', path, 'rev-parse', '--absolute-git-dir'])).trim(),
    );
    await reclaimPreservedDependencies(
      root,
      gitDir,
      report,
      signal,
      this.passStartedAt,
      this.deps.dryRun,
      async (copy) => {
        const assessment = await inspectRecovery(
          this.deps.proofs,
          root,
          path,
          copy,
          AbortSignal.any([signal, AbortSignal.timeout(20000)]),
        );
        recordAssessment(
          (report.recoveryAssessment ??= { rows: [], truncated: false }),
          assessment,
        );
      },
      this.deps.removalLogs,
    );
  }
  /** Idle age permits comparison, never deletion of unknown package edits.
   *  Only a byte-identical reference permits removing a private installation;
   *  tracked files and symlinked roots remain protected. */
  private async removeIdleDependencies(
    root: string,
    path: string,
    git: GitOutput,
    report: SessionStorageReport,
    signal: AbortSignal,
    confirm: () => Promise<void>,
    idleSince?: number,
  ): Promise<void> {
    if (!(await exists(path))) return;
    const modules = join(path, 'node_modules');
    if (!(await exists(modules))) return;
    const stat = await lstat(modules);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return;
    // Only the workspace links restored after an earlier removal: nothing to free.
    if (await linksOnly(modules)) return;
    if ((await git(['-C', path, 'ls-files', '-z', '--', 'node_modules'])).trim())
      throw new Error('Tracked dependency files');
    const receiptPath = join(modules, '.verity-install.json');
    const receipt = (await exists(receiptPath))
      ? ((await readBoundedJson(receiptPath, 4096)) as { identity?: unknown; generation?: unknown })
      : null;
    if (receipt === undefined || (receipt === null && (await exists(receiptPath))))
      throw new Error('Invalid dependency receipt');
    const identity = receipt?.identity;
    if (
      identity !== undefined &&
      (typeof identity !== 'string' || !/^[a-f0-9]{64}$/u.test(identity))
    )
      throw new Error('Private dependencies have an invalid installation receipt');
    const rootModules = join(root, 'node_modules');
    const central =
      typeof identity === 'string'
        ? join(root, '.git', 'verity-dependencies', identity, 'node_modules')
        : rootModules;
    const missing =
      typeof identity === 'string' && !(await matchesGeneration(central, receipt?.generation));
    // Legacy receipts can still use the project's matching installation. A
    // generation-bound receipt must never fall back to a later installation.
    let reference = central;
    if (missing && receipt?.generation === undefined && (await exists(rootModules))) {
      if ((await realpath(rootModules)) !== rootModules)
        throw new Error('Private dependency reference is unavailable or symlinked');
      const project = (await readBoundedJson(join(rootModules, '.verity-install.json'), 4096).catch(
        (error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
          throw error;
        },
      )) as { identity?: unknown; generation?: unknown } | undefined;
      if (project?.identity === identity && project?.generation === undefined)
        reference = rootModules;
    }
    let bytes: number;
    if (missing && reference === central) {
      // The named inventory is gone. A proof may still vouch for the tree;
      // without one, nothing ever will, so a long idle and unchanged tree goes
      // after the retention, logged against the project's own installation.
      const unproven = async (reason: string, cause?: unknown) => {
        const removed =
          idleSince === undefined
            ? undefined
            : await removeUnproven(
                root,
                this.deps.removalLogs,
                {
                  kind: 'idle-installation',
                  tree: modules,
                  identity: typeof identity === 'string' ? identity : null,
                  reason,
                  since: idleSince,
                  reference: (await exists(rootModules)) ? rootModules : undefined,
                },
                this.passStartedAt,
                signal,
                this.deps.dryRun ?? false,
                async () => {
                  await confirm();
                  const latest = await lstat(modules);
                  if (latest.ino !== stat.ino || latest.dev !== stat.dev)
                    throw new Error('Dependency root changed');
                },
              );
        if (!removed) throw new Error(reason, cause === undefined ? undefined : { cause });
        recordUnproven(report, removed);
        report.dependenciesRemoved.push(modules);
      };
      const observation: InventoryObservation = {
        path: modules,
        identity,
        reason: 'unverified',
        usage: usage(),
      };
      (report.inventoryProofs ??= []).push(observation);
      const config = this.deps.proofs;
      if (!config) return unproven('Dependency reference missing, comparison unavailable');
      try {
        bytes = await verifyProof(
          config,
          root,
          modules,
          identity,
          signal,
          observation.usage,
          async () => {
            if (config.mode !== 'enforce') return;
            await confirm();
            if (
              (await matchesGeneration(central, receipt?.generation)) ||
              (await git(['-C', path, 'ls-files', '-z', '--', 'node_modules'])).trim()
            )
              throw new Error('Dependency comparison inputs changed');
          },
        );
      } catch (error) {
        observation.reason =
          error instanceof Error && error.message === 'Dependency contents changed'
            ? 'different'
            : 'unverified';
        // A proof that shows different contents keeps the edit for good.
        if (observation.reason === 'different')
          throw new Error('Dependency reference missing, no matching trusted proof', {
            cause: error,
          });
        return unproven('Dependency reference missing, no matching trusted proof', error);
      }
      observation.reason = 'verified';
      if (config.mode !== 'enforce')
        throw new Error('Dependency proof verified in observation mode');
    } else {
      if (!(await exists(reference)))
        throw new Error('Private dependency reference is unavailable');
      if ((await realpath(reference)) !== reference)
        throw new Error('Private dependency reference is unavailable or symlinked');
      const workspaceLinks = await workspaceDependencyLinks(path, dirname(reference), root);
      bytes = await compareDependencyTrees(modules, reference, signal, {
        local: modules,
        shared: reference,
        workspaceLinks,
      });
    }
    signal.throwIfAborted();
    const latest = await lstat(modules);
    if (latest.ino !== stat.ino || latest.dev !== stat.dev)
      throw new Error('Dependency root changed');
    signal.throwIfAborted();
    if (!this.deps.dryRun) await rm(modules, { recursive: true });
    report.comparedDependencyBytes += bytes;
    report.dependenciesRemoved.push(modules);
  }
  private async reclaimContents(
    project: ProjectRecord,
    path: string,
    sessionId: string | null,
    git: GitOutput,
    report: SessionStorageReport,
    signal: AbortSignal,
    retireWorktree: boolean,
  ): Promise<void> {
    signal.throwIfAborted();
    const root = await this.safeRoot(project, path);
    if (!(await exists(path))) return;
    const files = (await git(['-C', path, 'ls-files', '-z'])).split('\0').filter(Boolean);
    // Comparing with the base checkout only decides whether a private
    // installation may go. Without one (removed while idle, or only restored
    // workspace links) differing manifests must not stop retirement below.
    const installation = join(path, 'node_modules');
    if (
      !(await exists(installation)) ||
      !(await lstat(installation)).isDirectory() ||
      (await linksOnly(installation))
    )
      return this.retireIfSettled(project, root, path, sessionId, git, report, retireWorktree);
    const dependencyInputs = files.filter((f) => inputs.test(f));
    const baseFiles = (await git(['-C', root, 'ls-files', '-z']))
      .split('\0')
      .filter((f) => inputs.test(f));
    const compatible =
      dependencyInputs.length === baseFiles.length &&
      dependencyInputs.includes('package.json') &&
      dependencyInputs.some((f) => /lock/.test(f)) &&
      dependencyInputs.every((f) => baseFiles.includes(f));
    if (!compatible) throw new Error('Dependency manifests differ or are unknown');
    for (const f of dependencyInputs) {
      const localInput = join(path, f),
        sharedInput = join(root, f);
      for (const input of [localInput, sharedInput]) {
        if ((await realpath(input)) !== input || !(await lstat(input)).isFile())
          throw new Error('Dependency input is a symlink or unknown file');
      }
      let matches: boolean;
      try {
        matches =
          dependencyInputIdentity(f, await readFile(localInput, 'utf8')) ===
          dependencyInputIdentity(f, await readFile(sharedInput, 'utf8'));
      } catch {
        throw new Error('Dependency inputs are invalid or unavailable');
      }
      if (!matches) throw new Error('Dependency inputs differ');
    }
    const unknownManifests = (
      await git(['-C', path, 'ls-files', '--others', '--exclude-standard', '-z'])
    )
      .split('\0')
      .some((f) => inputs.test(f));
    if (unknownManifests) throw new Error('Untracked dependency inputs');
    // Only node_modules trees with byte-identical shared copies qualify. Unknown build output stays protected.
    // Nested installations are outside Node's ancestor lookup from a worktree.
    // Retain them until equivalent private resolution can be restored safely.
    const modulePaths = ['node_modules'];
    let dependencyMismatch = false;
    for (const modules of modulePaths) {
      let ancestor = path;
      for (const part of modules.split('/').slice(0, -1)) {
        ancestor = join(ancestor, part);
        if ((await lstat(ancestor)).isSymbolicLink())
          throw new Error('Dependency ancestor is a symlink');
      }
      const local = join(path, modules);
      if (!(await exists(local))) continue;
      const stat = await lstat(local);
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
      if (files.some((f) => f === modules || f.startsWith(`${modules}/`)))
        throw new Error('Tracked dependency files');
      const removeVerified = async (candidate: string, shared: string): Promise<boolean> => {
        try {
          const before = await lstat(candidate);
          const bytes = await compareDependencyTrees(candidate, shared, signal);
          signal.throwIfAborted();
          const latest = await lstat(candidate);
          if (latest.ino !== before.ino || latest.dev !== before.dev)
            throw new Error('Dependency root changed');
          if (!this.deps.dryRun) await rm(candidate, { recursive: true });
          report.comparedDependencyBytes += bytes;
          report.dependenciesRemoved.push(candidate);
          return true;
        } catch (error) {
          signal.throwIfAborted();
          report.blockers.push({
            path: candidate,
            reason: error instanceof Error ? error.message : String(error),
          });
          return false;
        }
      };
      // Keep the entire private graph when any package differs: shared dependents
      // would otherwise resolve shared versions instead of retained local patches.
      if (!(await removeVerified(local, join(root, modules)))) dependencyMismatch = true;
    }
    if (dependencyMismatch) throw new Error('Private dependency differences remain');
    return this.retireIfSettled(project, root, path, sessionId, git, report, retireWorktree);
  }
  private async retireIfSettled(
    project: ProjectRecord,
    root: string,
    path: string,
    sessionId: string | null,
    git: GitOutput,
    report: SessionStorageReport,
    retireWorktree: boolean,
  ): Promise<void> {
    // Dependency slimming needs no idle-age grace; retiring source still does.
    if (!retireWorktree) return;
    const sha = (await git(['-C', path, 'rev-parse', 'HEAD'])).trim();
    const branch =
      (
        await git(['-C', path, 'symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '')
      ).trim() || null;
    if (
      sessionId &&
      (!branch ||
        !['merged', 'closed'].includes((await this.deps.pr(project, branch))?.phase ?? ''))
    ) {
      if (!this.deps.dryRun) linkWorkspacePackages(root, path);
      return;
    }
    // Git status and non-force removal can overlook edits hidden by index flags.
    const indexEntries = (await git(['-C', path, 'ls-files', '-v', '-z'])).split('\0');
    if (indexEntries.some((entry) => /^[a-zS] /.test(entry)))
      throw new Error('Index flags may hide local changes');
    // Refresh remote evidence before trusting reachability; a failed fetch retains the worktree.
    await git(['-C', root, 'fetch', '--prune', 'origin']);
    const saved = (
      await git([
        '-C',
        path,
        'for-each-ref',
        `--contains=${sha}`,
        '--format=%(refname)',
        'refs/remotes/origin',
      ])
    ).trim();
    if (!saved) throw new Error('HEAD is not reachable from a verified remote branch');
    if (
      (await git(['-C', path, 'status', '--porcelain=v1', '--untracked-files=all'])).trim() ||
      (await git(['-C', path, 'stash', 'list'])).trim()
    )
      throw new Error('Local changes or stashes remain');
    const ignored = (
      await git(['-C', path, 'ls-files', '--others', '--ignored', '--exclude-standard', '-z'])
    )
      .split('\0')
      .filter(Boolean);
    const unknown = ignored.filter((f) => f !== WORKTREE_SIDECAR && !regenerableOutput(f));
    if (unknown.length) throw new Error('Unknown ignored files remain');
    const registrations = await this.registrations(root, git);
    if (!registrations.has(path)) throw new Error('Worktree registration is unknown');
    const reason = registrations.get(path);
    if (reason !== undefined && reason !== 'Verity session: managed by server')
      throw new Error('Worktree has an unknown lock');
    const previousSource = await this.retirementSource(root, path);
    const previous = previousSource ? (JSON.parse(previousSource) as Retirement) : null;
    if (
      previousSource !== null &&
      (!previous ||
        previous.version !== 1 ||
        previous.sessionId !== sessionId ||
        previous.path !== path ||
        previous.sha !== sha)
    )
      throw new Error('Existing retirement journal differs');
    const locked = reason !== undefined || previous?.locked === true;
    if (this.deps.dryRun) {
      report.worktreesRetired.push(path);
      return;
    }
    const pin = `refs/verity/retired/${createHash('sha256').update(path).digest('hex')}`;
    await git(['-C', root, 'update-ref', pin, sha]);
    const sidecarPath = join(path, WORKTREE_SIDECAR);
    if ((await exists(sidecarPath)) && !(await lstat(sidecarPath)).isFile())
      throw new Error('Worktree sidecar is not a regular file');
    const sidecar = await optionalFile(sidecarPath);
    await atomicJson(this.manifest(root, path), {
      version: 1,
      sessionId,
      path,
      sha,
      branch,
      sidecar,
      locked,
    } satisfies Retirement);
    // Non-force removal is the final Git backstop. The durable journal precedes it.
    if (reason !== undefined)
      await git(['-C', root, 'worktree', 'unlock', '--', relative(root, path)]);
    try {
      await git(['-C', root, 'worktree', 'remove', '--', relative(root, path)]);
      if (await exists(path)) throw new Error('Git left the worktree directory behind');
    } catch (error) {
      if (locked && (await exists(path)))
        await git([
          '-C',
          root,
          'worktree',
          'lock',
          '--reason',
          'Verity session: managed by server',
          '--',
          relative(root, path),
        ]).catch(() => undefined);
      throw error;
    }
    report.worktreesRetired.push(path);
  }
}
