import {
  workspaceDependencyLinks,
  type WorkspaceDependencyLinks,
} from './dependency-workspace-links.js';
import { dependencyInputIdentity } from './dependency-inputs.js';
import {
  recordRecoveryHolds,
  readDependencyCopyObservation,
  type RecoveryHolds,
  type DependencyCopyObservation,
} from './dependency-recovery.js';
import { digest, shareDependencyFiles } from './dependency-sharing.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  open,
  opendir,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
} from 'node:fs/promises';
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

function summarizePass(
  report: SessionStorageReport,
  durationMs: number,
): SessionStoragePassSummary {
  const counts = new Map<string, number>();
  for (const { reason } of report.blockers) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return {
    durationMs,
    completed: report.completed === true,
    dependenciesRemoved: report.dependenciesRemoved.length,
    worktreesRetired: report.worktreesRetired.length,
    blockers: report.blockers.length,
    sessions: { ...report.sessions },
    topBlockers: [...counts]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([reason, count]) => ({ reason, count })),
  };
}

/** The bounded projection of a pass that runtime diagnostics expose. */
export function sessionStorageDiagnostics(report: SessionStorageReport) {
  return {
    observedAt: report.observedAt,
    completed: report.completed === true,
    sessions: { ...report.sessions },
    ...(report.cycle ? { cycle: { ...report.cycle } } : {}),
    dependenciesRemoved: report.dependenciesRemoved.length,
    worktreesRetired: report.worktreesRetired.length,
    comparedDependencyBytes: report.comparedDependencyBytes,
    sharedDependencyBytes: report.sharedDependencyBytes,
    recoveryHolds: report.recoveryHolds,
    dependencyCopies: report.dependencyCopies,
    worktreeSampledBytes: report.worktreeSampledBytes,
    dependencySampledBytes: report.dependencySampledBytes,
    usageComplete: report.usageComplete,
    dryRun: report.dryRun,
    blockers: report.blockers
      .slice(0, 100)
      .map((b) => ({ path: b.path, reason: b.reason.slice(0, 500) })),
  };
}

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
  dependenciesRemoved: number;
  worktreesRetired: number;
  /** Allocation of the dependency trees removed: verified before removal. */
  dependencyBytesRemoved: number;
}

export interface SessionStorageReport {
  cycle?: SessionStorageCycle;
  recoveryHolds?: RecoveryHolds;
  dependencyCopies?: DependencyCopyObservation[];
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
async function atomicJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  if ((await lstat(dirname(path))).isSymbolicLink())
    throw new Error('Storage journal is a symlink');
  const temp = `${path}.${randomUUID()}.tmp`;
  const file = await open(temp, 'wx', 0o600);
  try {
    await file.writeFile(JSON.stringify(value));
    await file.sync();
  } finally {
    await file.close();
  }
  await rename(temp, path);
  const dir = await open(dirname(path), 'r');
  try {
    await dir.sync();
  } finally {
    await dir.close();
  }
}
async function optionalFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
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

/** `items` in a stable order, starting after the one keyed `cursor`. */
function rotateAfter<T>(items: readonly T[], key: (item: T) => string, cursor?: string): T[] {
  const ordered = [...items].sort((a, b) => key(a).localeCompare(key(b)));
  const at = cursor === undefined ? -1 : ordered.findIndex((item) => key(item) === cursor);
  return at < 0 ? ordered : [...ordered.slice(at + 1), ...ordered.slice(0, at + 1)];
}

/** Ignored paths a build or install recreates from tracked sources. Anything
 *  else ignored (an `.env`, local notes, data) still keeps a worktree. */
const REGENERABLE_DIRECTORIES = new Set([
  'node_modules',
  'dist',
  'build',
  'coverage',
  '.turbo',
  '.next',
  '.nuxt',
  '.vite',
  '.cache',
  '.expo',
]);
export function regenerableOutput(path: string): boolean {
  if (path.endsWith('.tsbuildinfo')) return true;
  return path
    .split('/')
    .slice(0, -1)
    .some((part) => REGENERABLE_DIRECTORIES.has(part));
}

/** Whether a `node_modules` holds nothing but package links, as
 *  `linkWorkspacePackages` creates them (scoped ones one level down). */
async function linksOnly(modules: string): Promise<boolean> {
  for (const entry of await readdir(modules, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue;
    if (!entry.isDirectory() || !entry.name.startsWith('@')) return false;
    for (const scoped of await readdir(join(modules, entry.name), { withFileTypes: true }))
      if (!scoped.isSymbolicLink()) return false;
  }
  return true;
}

/** Beside `verity-dependencies-preserved` in a worktree's Git directory, so it
 *  goes with the worktree: when this collector first saw each preserved copy. */
const PRESERVED_JOURNAL = 'verity-dependencies-preserved.observed.json';
async function readObservations(path: string): Promise<Record<string, number>> {
  try {
    const stat = await lstat(path);
    // A journal that is not a regular file is replaced, never read through.
    if (!stat.isFile()) return {};
    const value = JSON.parse(await readFile(path, 'utf8')) as unknown;
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter(
        ([name, at]) =>
          PRESERVED_COPY.test(name) && typeof at === 'number' && Number.isFinite(at) && at > 0,
      ),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    // A corrupt journal restarts the window; it never shortens it.
    if (error instanceof SyntaxError) return {};
    throw error;
  }
}
const PRESERVED_COPY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export async function compareDependencyTrees(
  privatePath: string,
  sharedPath: string,
  signal: AbortSignal,
  roots: { local: string; shared: string; workspaceLinks?: WorkspaceDependencyLinks } = {
    local: privatePath,
    shared: sharedPath,
  },
  links: 'exact' | 'content-free' = 'exact',
): Promise<number> {
  signal.throwIfAborted();
  const [local, shared] = await Promise.all([lstat(privatePath), lstat(sharedPath)]);
  // A removed link takes nothing but its own text with it; its target stays.
  // Callers that delete a tree which is no longer resolved from (preserved
  // copies) may therefore accept any link where the shared tree has one.
  if (links === 'content-free' && local.isSymbolicLink()) {
    if (!shared.isSymbolicLink()) throw new Error('Dependency link differs');
    return 0;
  }
  if (local.isSymbolicLink()) {
    const workspace = roots.workspaceLinks?.get(relative(roots.local, privatePath));
    if (workspace) {
      if (
        !shared.isSymbolicLink() ||
        (await realpath(privatePath)) !== workspace.local ||
        (await realpath(sharedPath)) !== workspace.shared
      )
        throw new Error('Workspace dependency link differs from its declared source');
      return 0;
    }
    if (!shared.isSymbolicLink() || (await readlink(privatePath)) !== (await readlink(sharedPath)))
      throw new Error('Dependency link differs');
    const target = await readlink(privatePath);
    const localRelative = relative(roots.local, resolve(dirname(privatePath), target));
    const sharedRelative = relative(roots.shared, resolve(dirname(sharedPath), target));
    const internal =
      !isAbsolute(target) &&
      !isAbsolute(localRelative) &&
      !isAbsolute(sharedRelative) &&
      localRelative !== '..' &&
      !localRelative.startsWith('../') &&
      sharedRelative !== '..' &&
      !sharedRelative.startsWith('../');
    if (!internal && (await realpath(privatePath)) !== (await realpath(sharedPath)))
      throw new Error('Dependency link resolves to different source trees');
    return 0;
  }
  if (local.isDirectory() && shared.isDirectory()) {
    let bytes = 0;
    const entries = (await readdir(privatePath))
      .filter((entry) => entry !== '.package-lock.json' || !privatePath.endsWith('/node_modules'))
      .sort();
    const sharedEntries = (await readdir(sharedPath))
      .filter((entry) => entry !== '.package-lock.json' || !sharedPath.endsWith('/node_modules'))
      .sort();
    if (JSON.stringify(entries) !== JSON.stringify(sharedEntries))
      throw new Error('Dependency directory entries differ');
    for (const entry of entries) {
      if (entry === '.package-lock.json' && privatePath.endsWith('/node_modules')) continue; // npm-generated installation receipt, never source.
      bytes += await compareDependencyTrees(
        join(privatePath, entry),
        join(sharedPath, entry),
        signal,
        roots,
        links,
      );
    }
    return bytes;
  }
  if (
    !local.isFile() ||
    !shared.isFile() ||
    local.size !== shared.size ||
    // Shared inventories are read-only; write bits never carry an edit.
    (local.mode & 0o555) !== (shared.mode & 0o555) ||
    (await digest(privatePath, signal)) !== (await digest(sharedPath, signal))
  ) {
    throw new Error('Dependency has local edits or no shared copy');
  }
  return local.blocks * 512;
}

export class SessionStorage {
  private claim?: <T>(
    id: string,
    run: () => Promise<T>,
  ) => Promise<{ ran: true; value: T } | { ran: false }>;
  /** `sessionId` names the session whose worktree a pass would touch; `null`
   *  asks for the project-wide pass over orphaned registrations. */
  private blocked: (projectId: string, sessionId: string | null) => boolean = () => true;
  private flight: Promise<void> | undefined;
  private readonly shutdown = new AbortController();
  private projectCursor: string | undefined;
  private passStartedAt = 0;
  private continuation: ReturnType<typeof setTimeout> | undefined;
  private readonly sessionCursors = new Map<string, string>();
  private cycle: SessionStorageCycle | undefined;
  lastReport?: SessionStorageReport;
  constructor(
    private readonly deps: {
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
      /** One line per pass. Without it a pass that removes nothing and one that
       *  never finishes look the same from outside. */
      log?: (summary: SessionStoragePassSummary) => void;
    },
  ) {}
  bind(
    claim: NonNullable<SessionStorage['claim']>,
    blocked: (projectId: string, sessionId: string | null) => boolean,
  ): void {
    this.claim = claim;
    this.blocked = blocked;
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
    this.flight = this.sweep().finally(() => {
      this.flight = undefined;
      const report = this.lastReport;
      // Only a report this pass produced: one that failed before starting its
      // own would otherwise count the previous pass twice.
      if (report && report !== previous) this.foldCycle(report);
      if (report && this.deps.log) this.deps.log(summarizePass(report, Date.now() - startedAt));
      // The daily maintenance pass alone reached only the sessions one budget
      // covers, so a project with many sessions was collected over weeks. A
      // pass cut short continues on its own, spaced so it stays a small share
      // of the time, until one reaches every project.
      if (report && !report.completed && !this.shutdown.signal.aborted) this.scheduleContinuation();
    });
    return this.flight;
  }
  private foldCycle(report: SessionStorageReport): void {
    const cycle = this.cycle ?? {
      startedAt: report.observedAt,
      passes: 0,
      sessionsVisited: 0,
      dependenciesRemoved: 0,
      worktreesRetired: 0,
      dependencyBytesRemoved: 0,
    };
    cycle.passes++;
    // Skipped layouts are visited on every pass and say nothing about progress.
    cycle.sessionsVisited += report.sessions.visited - (report.sessions.unmanaged ?? 0);
    cycle.dependenciesRemoved += report.dependenciesRemoved.length;
    cycle.worktreesRetired += report.worktreesRetired.length;
    cycle.dependencyBytesRemoved += report.comparedDependencyBytes;
    report.cycle = { ...cycle };
    this.cycle = report.completed ? undefined : cycle;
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
    this.lastReport = report;
    this.passStartedAt = now;
    const projects = await this.deps.listProjects();
    const sessions = await this.deps.listSessions();
    report.sessions.total = sessions.filter((s) =>
      projects.some((p) => p.id === s.projectId && p.kind !== 'control_plane'),
    ).length;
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
      for (const session of owned) {
        if (signal.aborted) return;
        this.sessionCursors.set(project.id, session.sessionId);
        report.sessions.visited++;
        // Documents sessions and other layouts live outside `.verity-sessions`;
        // `safeRoot` refuses them anyway. Claiming the session, waking Git and
        // then reporting a blocker for each spent the pass budget on worktrees
        // this collector may never touch.
        // Resolved first: a path that merely is not normalized still belongs
        // here and reaches `safeRoot`, which reports it rather than hiding it.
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
        if (this.blocked(project.id, session.sessionId)) {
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
          const mutate =
            this.deps.mutateSession && project.state === 'active'
              ? this.deps.mutateSession
              : this.deps.mutate;
          try {
            await mutate(
              project.id,
              session.sessionId,
              async () => {
                if (this.blocked(project.id, session.sessionId)) return;
                const fresh = (await this.deps.listSessions()).find(
                  (s) => s.sessionId === session.sessionId,
                );
                const latest = await this.deps.activity(session.sessionId);
                if (!fresh || fresh.worktree !== session.worktree || latest === null) return;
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
                  ),
                );
              },
              signal,
            );
          } catch (error) {
            report.blockers.push({
              path: session.worktree,
              reason: error instanceof Error ? error.message : String(error),
            });
          }
        });
        if (!claimed.ran) report.sessions.busy++;
      }
      if (!signal.aborted) this.sessionCursors.delete(project.id);
      // Orphans are registered Git worktrees, never directory-name guesses. A
      // project whose checkout has no Git directory (a Documents-only local
      // project) has no registrations: asking Git only produced a failure.
      if (
        !signal.aborted &&
        !this.blocked(project.id, null) &&
        (await exists(join(resolve(this.deps.root(project)), '.git')).catch(() => true))
      )
        try {
          await this.deps.mutate(
            project.id,
            undefined,
            async () => {
              if (this.blocked(project.id, null)) return;
              await this.deps.withGit(project, async (git) => {
                const root = resolve(this.deps.root(project));
                const journal = join(root, '.git', 'verity-storage', 'orphans.json');
                const old = JSON.parse((await optionalFile(journal)) ?? '{}') as Record<
                  string,
                  number
                >;
                const current: Record<string, number> = {};
                // A legacy Documents session's code lives in a sibling that no row names
                // until the session is converted; it is never an orphan.
                const live = new Set(
                  (await this.deps.listSessions()).flatMap((s) => {
                    const code = legacySessionCodePath(s.worktree, s.sessionId);
                    return code ? [s.worktree, code] : [s.worktree];
                  }),
                );
                for (const path of (await this.registrations(root, git)).keys()) {
                  if (dirname(path) !== join(root, '.verity-sessions') || live.has(path)) continue;
                  const since = old[path];
                  current[path] =
                    typeof since === 'number' && Number.isFinite(since) && since > 0 ? since : now;
                  if (now - current[path] < WEEK) continue;
                  try {
                    await this.reclaim(project, path, null, git, report, signal, true, true);
                  } catch (error) {
                    report.blockers.push({
                      path,
                      reason: error instanceof Error ? error.message : String(error),
                    });
                  }
                }
                if (!this.deps.dryRun) await atomicJson(journal, current);
              });
            },
            signal,
          );
        } catch (error) {
          report.blockers.push({
            path: this.deps.root(project),
            reason: error instanceof Error ? error.message : String(error),
          });
        }
    }
    if (signal.aborted) return;
    report.completed = true;
    await this.sampleUsage(
      sessions
        .filter(
          (s) =>
            projects.some((p) => p.kind !== 'control_plane' && p.id === s.projectId) &&
            dirname(s.worktree) ===
              join(
                resolve(this.deps.root(projects.find((p) => p.id === s.projectId)!)),
                '.verity-sessions',
              ),
        )
        .map((s) => s.worktree),
      report,
    );
  }
  private async sampleUsage(paths: string[], report: SessionStorageReport): Promise<void> {
    const deadline = AbortSignal.timeout(3000);
    let total = 0,
      dependencies = 0;
    const walk = async (path: string, inDependencies: boolean): Promise<void> => {
      deadline.throwIfAborted();
      const stat = await lstat(path);
      if (stat.isSymbolicLink()) return;
      total += stat.blocks * 512;
      if (inDependencies) dependencies += stat.blocks * 512;
      if (stat.isDirectory()) {
        const directory = await opendir(path);
        for await (const entry of directory)
          await walk(join(path, entry.name), inDependencies || entry.name === 'node_modules');
      }
    };
    try {
      for (const path of paths)
        if (await exists(path)) {
          if ((await realpath(dirname(path))) !== dirname(path))
            throw new Error('Symlinked sample root');
          await walk(path, false);
        }
      report.usageComplete = true;
    } catch {
      /* A bounded partial sample is not total filesystem use. */
    }
    report.worktreeSampledBytes = total;
    report.dependencySampledBytes = dependencies;
  }
  /** The dependency steps of {@link reclaim}: preserved copies, then either
   *  removal of an idle session's installation or sharing of an active one's. */
  private async reclaimDependencies(
    root: string,
    path: string,
    git: GitOutput,
    report: SessionStorageReport,
    signal: AbortSignal,
    idleDependencies: boolean,
  ): Promise<void> {
    // Separate steps: a preserved copy that fails must not keep the private
    // installation of an idle session in place, nor the other way round.
    for (const step of [
      () => this.reclaimPreservedDependencies(root, path, git, report, signal),
      // An idle session gives its installation up; an active one shares it.
      async () => {
        if (idleDependencies) await this.removeIdleDependencies(root, path, git, report, signal);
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
  ): Promise<void> {
    const root = await this.safeRoot(project, path);
    const firstRemoval = report.dependenciesRemoved.length;
    const firstBlocker = report.blockers.length;
    try {
      await this.reclaimDependencies(root, path, git, report, signal, idleDependencies);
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
  /** A preserved tree is recovery data until comparison proves it redundant.
   * Missing receipts and retired inventories never become deletion authority
   * merely because a session or an observation has grown old. */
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
    if (dirname(gitDir) !== join(root, '.git', 'worktrees') || (await realpath(gitDir)) !== gitDir)
      throw new Error('Worktree Git directory is unknown or symlinked');
    const preserved = join(gitDir, 'verity-dependencies-preserved');
    const journal = join(gitDir, PRESERVED_JOURNAL);
    if (!(await exists(preserved))) {
      if (!this.deps.dryRun && (await exists(journal))) await rm(journal);
      return;
    }
    if ((await realpath(preserved)) !== preserved)
      throw new Error('Preserved dependency directory is symlinked');
    const seen = await readObservations(journal);
    const observed: Record<string, number> = {};
    const now = this.passStartedAt;
    let reachedAll = false;
    try {
      for (const entry of await readdir(preserved, { withFileTypes: true })) {
        signal.throwIfAborted();
        if (!entry.isDirectory() || !PRESERVED_COPY.test(entry.name)) continue;
        const copy = join(preserved, entry.name);
        // A clock that moved backwards must not extend the window indefinitely.
        const since = Math.min(seen[entry.name] ?? now, now);
        observed[entry.name] = since;
        try {
          const receipt = await optionalFile(join(copy, '.verity-install.json'));
          const identity = (JSON.parse(receipt ?? 'null') as { identity?: unknown } | null)
            ?.identity;
          if (typeof identity !== 'string' || !/^[a-f0-9]{64}$/u.test(identity))
            throw new Error('Preserved dependencies have no installation receipt');
          const central = join(root, '.git', 'verity-dependencies', identity, 'node_modules');
          if (!(await exists(central)) || (await realpath(central)) !== central)
            throw new Error('Central installation for preserved dependencies is unavailable');
          const before = await lstat(copy);
          const bytes = await compareDependencyTrees(
            copy,
            central,
            signal,
            { local: copy, shared: central },
            'content-free',
          );
          signal.throwIfAborted();
          const latest = await lstat(copy);
          if (latest.ino !== before.ino || latest.dev !== before.dev)
            throw new Error('Dependency root changed');
          report.comparedDependencyBytes += bytes;
          if (!this.deps.dryRun) await rm(copy, { recursive: true });
          report.dependenciesRemoved.push(copy);
          delete observed[entry.name];
        } catch (error) {
          report.blockers.push({
            path: copy,
            reason: error instanceof Error ? error.message : String(error),
          });
          signal.throwIfAborted();
        }
      }
      reachedAll = true;
    } finally {
      // Keep first observations of copies not yet reached when a pass stops at
      // its budget or fails, so an interrupted pass never resets their clock.
      const next = { ...(reachedAll ? {} : seen), ...observed };
      // Rewrite only on change: continuation passes would otherwise sync every journal.
      if (!this.deps.dryRun && JSON.stringify(next) !== JSON.stringify(seen))
        await atomicJson(journal, next);
    }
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
    const receipt = JSON.parse(
      (await optionalFile(join(modules, '.verity-install.json'))) ?? 'null',
    ) as { identity?: unknown } | null;
    const identity = receipt?.identity;
    if (
      identity !== undefined &&
      (typeof identity !== 'string' || !/^[a-f0-9]{64}$/u.test(identity))
    )
      throw new Error('Private dependencies have an invalid installation receipt');
    const central =
      typeof identity === 'string'
        ? join(root, '.git', 'verity-dependencies', identity, 'node_modules')
        : join(root, 'node_modules');
    if ((await realpath(central)) !== central)
      throw new Error('Private dependency reference is unavailable or symlinked');
    const workspaceLinks = await workspaceDependencyLinks(path, dirname(central), root);
    const bytes = await compareDependencyTrees(modules, central, signal, {
      local: modules,
      shared: central,
      workspaceLinks,
    });
    signal.throwIfAborted();
    const latest = await lstat(modules);
    if (latest.ino !== stat.ino || latest.dev !== stat.dev)
      throw new Error('Dependency root changed');
    report.comparedDependencyBytes += bytes;
    if (!this.deps.dryRun) await rm(modules, { recursive: true });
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
          report.comparedDependencyBytes += bytes;
          if (!this.deps.dryRun) await rm(candidate, { recursive: true });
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
