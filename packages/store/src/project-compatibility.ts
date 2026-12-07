import { GoogleConnectionCompatibility } from './google-connection-compatibility.js';
import type { ProjectLifecycleStore } from './project-lifecycle.js';
import type {
  ProjectRepositoryStore,
  AddProjectRepositoryInput,
  SessionRepositoryWorkspaceRecord,
} from './project-repositories.js';
import type {
  ProjectState,
  ProjectSetupState,
  ProjectKind,
  ProjectRecord,
  ProjectReleaseStatus,
  ProjectUpsertInput,
} from './project-record.js';

/** Legacy project entry points remain overridable prototype methods. */
export abstract class ProjectCompatibility extends GoogleConnectionCompatibility {
  protected abstract readonly projectLifecycle: Pick<
    ProjectLifecycleStore,
    | 'upsertProject'
    | 'createRepositoryProject'
    | 'createProject'
    | 'renameProject'
    | 'getProject'
    | 'getProjectByOwnerRepo'
    | 'listProjectsByOwnerRepo'
    | 'linkProjectToGitHub'
    | 'disconnectProjectFromGitHub'
    | 'reserveProjectIdentity'
    | 'releaseProjectIdentity'
    | 'listProjects'
    | 'reorderProjects'
    | 'hideProject'
    | 'deleteProject'
    | 'updateProjectState'
    | 'updateProjectSleepState'
    | 'recordProjectImageRef'
    | 'setProjectSetupStatus'
    | 'updateProjectReleaseStatus'
  >;
  protected abstract readonly projectRepositories: Pick<
    ProjectRepositoryStore,
    | 'list'
    | 'get'
    | 'add'
    | 'remove'
    | 'recordPullRequest'
    | 'workspaceSessionId'
    | 'listWorkspaces'
    | 'upsertWorkspace'
  >;

  listProjectRepositories(projectId: string, options?: { includeRemoved?: boolean }) {
    return this.projectRepositories.list(projectId, options);
  }

  getProjectRepository(projectId: string, repositoryId?: string) {
    return this.projectRepositories.get(projectId, repositoryId);
  }

  addProjectRepository(input: AddProjectRepositoryInput) {
    return this.projectRepositories.add(input);
  }

  removeProjectRepository(projectId: string, repositoryId: string) {
    return this.projectRepositories.remove(projectId, repositoryId);
  }

  recordRepositoryPullRequest(...args: Parameters<ProjectRepositoryStore['recordPullRequest']>) {
    return this.projectRepositories.recordPullRequest(...args);
  }

  sessionRepositoryWorkspaceSessionId(worktree: string) {
    return this.projectRepositories.workspaceSessionId(worktree);
  }

  listSessionRepositoryWorkspaces(sessionId: string) {
    return this.projectRepositories.listWorkspaces(sessionId);
  }

  upsertSessionRepositoryWorkspace(input: Omit<SessionRepositoryWorkspaceRecord, 'createdAt'>) {
    return this.projectRepositories.upsertWorkspace(input);
  }

  /**
   * Idempotent upsert on `(owner, repo)`. Re-running the GitHub-installation sync
   * (slice 2) calls this with the same `(owner, repo)` and an `absent` state; the
   * ON CONFLICT branch keeps the existing `state`/`provision_error`-state (the
   * provisioning worker owns those fields, GitHub-sync must not clobber them).
   * `container_name` and an explicitly supplied image override are refreshed
   * from the input. Provisioning separately records its effective image.
   *
   * This method is the single lowercase-canonicalization site for the
   * `projects` table: `owner`, `repo`, `container_name` are passed through
   * `.toLowerCase()` BEFORE the write. The schema's `CHECK (owner = lower(owner)
   * AND repo = lower(repo))` constraint (§19.2 lowercase-persist guarantee) is
   * the DB-side backstop against direct writers; calling code that bypasses
   * `upsertProject` and hits the table via raw SQL must lowercase itself or
   * the CHECK throws.
   *
   * @returns the post-upsert row (CREATE form for a brand-new repo, UPDATE form
   *          for an existing one with the merged fields). Returned via
   *          `INSERT … ON CONFLICT DO UPDATE … RETURNING *` — atomic with the
   *          write, no separate SELECT that could race a concurrent
   *          `deleteProject` (slice 3) between insert and lookup.
   */
  async upsertProject(input: ProjectUpsertInput): Promise<ProjectRecord> {
    return this.projectLifecycle.upsertProject(input);
  }

  /**
   * Add a repository-backed project the operator chose. While the repository's
   * first project (instance 1) is only an installation placeholder, it is
   * adopted; when the operator had removed it, it is restored — both exactly as
   * {@link upsertProject} does. Once that repository already backs a visible
   * project (or a link is reserving it), a separate project is created as the
   * next instance, with its own ID, clone directory and container. An existing
   * project is never returned or reset for another project's request.
   */
  async createRepositoryProject(
    input: ProjectUpsertInput,
    canRestore?: (projectId: string, warning: string | null) => Promise<boolean>,
  ): Promise<ProjectRecord> {
    return this.projectLifecycle.createRepositoryProject(input, canRestore);
  }

  /** Insert a project without adopting an existing `(owner, repo)` row. Used for
   * operator-named local projects, where returning another concurrent request's
   * clone would cross an ownership boundary. A conflict is surfaced atomically
   * as the database's unique violation. */
  async createProject(input: ProjectUpsertInput): Promise<ProjectRecord> {
    return this.projectLifecycle.createProject(input);
  }

  /**
   * Gives a project a new name. Only the name changes: owner, repo, container,
   * clone directory and every repository link stay as they are. Duplicate names
   * across projects are allowed — the ID identifies a project, not its name.
   *
   * @throws {InvalidProjectNameError} when the trimmed name is empty or longer
   *         than {@link PROJECT_NAME_MAX_CHARS}.
   * @returns the renamed project, or `undefined` when it does not exist.
   */
  async renameProject(id: string, name: string): Promise<ProjectRecord | undefined> {
    return this.projectLifecycle.renameProject(id, name);
  }

  async getProject(id: string): Promise<ProjectRecord | undefined> {
    return this.projectLifecycle.getProject(id);
  }

  async getProjectByOwnerRepo(
    owner: string,
    repo: string,
    forgeConnectionId?: string | null,
  ): Promise<ProjectRecord | undefined> {
    return this.projectLifecycle.getProjectByOwnerRepo(owner, repo, forgeConnectionId);
  }

  /** Every project of one repository, hidden ones included, first instance first. */
  async listProjectsByOwnerRepo(
    owner: string,
    repo: string,
    forgeConnectionId?: string | null,
  ): Promise<ProjectRecord[]> {
    return this.projectLifecycle.listProjectsByOwnerRepo(owner, repo, forgeConnectionId);
  }

  /**
   * Move a `local` project onto a GitHub repository: rewrite `(owner, repo)` and
   * flip `kind` to `github`, by ID rather than through the `(owner, repo)` upsert
   * (whose ON CONFLICT branch would target the WRONG row — the GitHub-side
   * identity we are moving TO).
   *
   * `container_name` stays (renaming would recreate the container); `clone_dir` is
   * pinned to the clone's current directory, as sessions persist absolute worktree
   * paths under it. Any GitHub repository ID is cleared; the new one is learned.
   *
   * Returns `undefined` when the project no longer exists. Throws the driver's
   * unique-violation when `(owner, repo)` is already registered — the caller maps
   * that to a conflict rather than silently merging two projects.
   */
  async linkProjectToGitHub(
    id: string,
    target: { owner: string; repo: string; forgeConnectionId?: string | null; kind?: ProjectKind },
  ): Promise<ProjectRecord | undefined> {
    return this.projectLifecycle.linkProjectToGitHub(id, target);
  }

  /** Disconnect by stable ID; pin the existing clone and preserve all dependent records. */
  async disconnectProjectFromGitHub(id: string): Promise<ProjectRecord | undefined> {
    return this.projectLifecycle.disconnectProjectFromGitHub(id);
  }

  async reserveProjectIdentity(
    id: string,
    target: { owner: string; repo: string; forgeConnectionId?: string | null; kind?: ProjectKind },
  ): Promise<boolean> {
    return this.projectLifecycle.reserveProjectIdentity(id, target);
  }

  async releaseProjectIdentity(
    id: string,
    target: { owner: string; repo: string; forgeConnectionId?: string | null; kind?: ProjectKind },
  ): Promise<void> {
    return this.projectLifecycle.releaseProjectIdentity(id, target);
  }

  /**
   * All registered projects, ordered by operator-defined `sort_order` first and
   * then `(created_at, id)` so listing is stable across paginated runs. Rows with
   * no manual order sort after manually ordered rows.
   *
   * Soft-deleted (hidden) projects are excluded by default so the mobile picker
   * and the installation-sync return value never show a repo the operator
   * removed. Pass `{ includeHidden: true }` for the first-run-bootstrap check
   * (embedded startup) that must know whether ANY project row exists, hidden or
   * not, before it seeds the config file.
   */
  async listProjects(opts?: { includeHidden?: boolean }): Promise<ProjectRecord[]> {
    return this.projectLifecycle.listProjects(opts);
  }

  async reorderProjects(ids: string[]): Promise<ProjectRecord[]> {
    return this.projectLifecycle.reorderProjects(ids);
  }

  /**
   * Soft-delete: mark a project hidden (`hidden_at = now()`) instead of dropping
   * the row. Keeps the row — and its stable id/settings — so the
   * GitHub-installation sync's re-upsert can't resurrect it (the sync leaves
   * `hidden_at` untouched; only an explicit restore clears it). Idempotent: a
   * second hide just refreshes the timestamp. Returns whether a row matched.
   */
  async hideProject(id: string): Promise<boolean> {
    return this.projectLifecycle.hideProject(id);
  }

  async deleteProject(id: string): Promise<boolean> {
    return this.projectLifecycle.deleteProject(id);
  }

  /**
   * Atomic state transition for a project (concept §19.3, used by the
   * provisioning worker). The body of this method runs a single UPDATE through
   * the store's outer connection — it does NOT hold the `SELECT … FOR UPDATE`
   * lock the worker needs around the `state != 'active' → clone → run → active`
   * transition. Slice 3 will refactor this (likely to accept a caller-supplied
   * `Kysely<Database>` so the lock + the UPDATE go through the same tx); until
   * then, slice-1 callers are testing-only and the concurrency invariant is
   * documented but not enforced here.
   *
   * @param provisionError NULL-binding: pass `null` to clear. A non-null value
   *                       is ONLY written alongside `state='failed'`.
   * @param provisionWarning NULL-binding: pass `null` to clear. A non-null value
   *                         is only used for active projects that provisioned
   *                         with non-fatal operator-visible caveats.
   * @returns the resulting row; `undefined` if the project id is unknown.
   *
   * Together with the provisioner's in-transaction twin (`updateProjectStateInTx`)
   * this is the only writer of `state_changed_at`, and it moves it on every call
   * — including a repeat write of the same state, which is a fresh provisioning
   * attempt entering that phase, not a no-op. That makes the column mean "when
   * the worker last claimed this state", which is exactly the age the
   * stale-provisioning sweep needs.
   */
  async updateProjectState(
    id: string,
    state: ProjectState,
    provisionError?: string | null,
    provisionWarning?: string | null,
  ): Promise<ProjectRecord | undefined> {
    return this.projectLifecycle.updateProjectState(id, state, provisionError, provisionWarning);
  }

  /** Persist a sleep/wake lifecycle transition and its recovery metadata in one
   * statement. Callers explicitly supply every nullable field so a new state
   * cannot silently inherit timestamps or a compatibility verdict from an old
   * transition. */
  async updateProjectSleepState(
    id: string,
    state: Extract<ProjectState, 'sleeping_starting' | 'sleeping' | 'waking' | 'active'>,
    metadata: {
      sleepCompatibilityFingerprint: string | null;
      sleepingSince: Date | null;
      wakeStartedAt: Date | null;
    },
  ): Promise<ProjectRecord | undefined> {
    return this.projectLifecycle.updateProjectSleepState(id, state, metadata);
  }

  /** Record the effective image selected by provisioning without changing the
   * operator-configured override in `image_override_ref`.
   *
   * `toolkitIdentity` is the content identity of the runner-boundary trust root
   * that this provisioning verified the image against, and it is written in the
   * SAME statement as the image on purpose: the two are one verdict about one
   * image. It is required, and `null` — "nothing verified this" — is a real
   * answer a caller must give rather than omit. An optional argument would let
   * a new image silently inherit the previous image's verdict, which is the
   * exact false all-clear the drift report exists to remove. */
  async recordProjectImageRef(
    id: string,
    imageRef: string,
    toolkitIdentity: string | null,
  ): Promise<void> {
    return this.projectLifecycle.recordProjectImageRef(id, imageRef, toolkitIdentity);
  }

  async setProjectSetupStatus(
    id: string,
    status: ProjectSetupState,
  ): Promise<ProjectRecord | undefined> {
    return this.projectLifecycle.setProjectSetupStatus(id, status);
  }

  /**
   * Refresh a project's latest-release display cache (overview version badge).
   * Independent of {@link updateProjectState}/{@link upsertProject}: touches ONLY
   * the `latest_release_*` columns (and `updated_at`), so a release refresh never
   * disturbs the provisioning-worker-owned `state` or the installation-sync fields.
   * A no-op (0 rows) for an unknown id. `published_at` is stored verbatim as
   * GitHub's ISO string (display-only, never queried).
   */
  async updateProjectReleaseStatus(id: string, status: ProjectReleaseStatus): Promise<void> {
    return this.projectLifecycle.updateProjectReleaseStatus(id, status);
  }
}
