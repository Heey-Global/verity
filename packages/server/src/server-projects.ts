import { ProjectEgressUnavailableError } from './project-egress-health.js';
import {
  isLocalProject,
  LOCAL_PROJECT_OWNER,
  measureLatencyPhase,
  ProjectDefaultModelNotAllowedError,
  type ProjectRecord,
} from '@verity/store';
import { type FastifyBaseLogger, type FastifyInstance, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import { parseForgejoRepository, parseOwnerRepo } from './canonical.js';
import { ensureControlPlaneProject } from './control-plane-project.js';
import { type ReleaseSummary } from './forge-provider.js';
import { isModelAllowedForProject, ProjectAgentNotAllowedError } from './project-agent-policy.js';
import { ownDefaultModel, setOwnDefaultModel } from './own-default-model.js';
import { registerProjectRepositoriesRoutes } from './project-repositories-routes.js';
import { registerProjectAvailableRepositoriesRoute } from './project-available-repositories-route.js';
import { registerProjectCollectionRoutes, repositoryCatalog } from './project-collection-routes.js';
import { registerProjectDetailRoutes } from './project-detail-routes.js';
import { registerProjectGitHubIssueRoutes } from './project-github-issues.js';
import { registerProjectGitHubLinkRoute } from './project-github-link-route.js';
import { registerProjectReplacedRepositoryRoutes } from './project-replaced-repository-routes.js';
import { describeGitHubProjectTokenMintFailure } from './github-app-token.js';
import {
  activityReasons,
  recreateRefusalMessage,
  type ProjectActivitySnapshot,
} from './project-idle-sleep.js';
import { registerProjectLifecycleRoutes } from './project-lifecycle-routes.js';
import {
  parseRecreateContainerBody,
  registerProjectVerityControlRoutes,
} from './project-verity-control-routes.js';
import {
  AmbiguousGitPushError,
  ProvisioningError,
  ProvisioningWarning,
  type LinkCloneToGitHubResult,
} from './provisioner.js';
import { cachedTrustedToolkitIdentity } from './runner-boundary-attestation.js';
import { activityToken } from './sandbox-lifecycle.js';
import { createSandboxUpdateView } from './sandbox-update-view.js';
import { type SandboxUpdateStatus } from './sandbox-updates.js';
import { type ServerContext } from './server-context.js';
import {
  type ProjectDeleteOutcome,
  type ProjectSettingsRecord,
  type ProjectToolkitDrift,
  type PublicProjectRecord,
  type SessionArtifactPurgeBudget,
} from './server-types.js';
import { createProjectViewerRights } from './project-viewer-rights.js';
import {
  alreadyProvisioning,
  sandboxChangeInProgressMessage,
  describeRecreateFailure,
  projectLabel,
  runningDevServerNames,
} from './project-recreate-errors.js';
import { reportedToolkitDrift } from './toolkit-drift.js';
import { personalProjectOrder } from './personal-overview.js';
import {
  UNKNOWN_SANDBOX_UPDATE,
  veritySettingsStore,
  projectSettingsStore,
  projectDeleteStore,
  publicProject,
  isUniqueViolation,
  isControlPlaneProject,
  projectHasReleases,
  appearsInProjectOverview,
  recordReleaseSummary,
  releaseDiffers,
  projectWithRelease,
  publicProjectSettings,
  SESSION_ARTIFACT_PURGE_TIMEOUT_MS,
} from './server-support.js';
import type { SessionListReader } from './session-list-route.js';

/**
 * Closures `buildServer` still owns that the project routes depend on. Each one
 * moves into `ServerContext` or into its own area's module when that area is
 * extracted from `server.ts`.
 */
export interface ProjectsWiring {
  presentProject: (...args: Parameters<typeof publicProject>) => PublicProjectRecord;
  projectActivity: (
    projectId: string,
    exceptSessionIds?: ReadonlySet<string>,
  ) => Promise<ProjectActivitySnapshot>;
  hasMeetingJob: (sessionId: string) => boolean;
  /** The project page lists its sessions exactly as `/sessions` does. */
  listSessionsAs: SessionListReader;
  /** The teardown sets `ServerContext` exposes read-only; only the delete writes them. */
  projectsBeingDeleted: Set<string>;
  sessionsBeingReaped: Set<string>;
  projectDeletesInFlight: Map<string, Promise<ProjectDeleteOutcome>>;
  settleProjectSpawns: (projectId: string, log: FastifyBaseLogger) => Promise<boolean>;
  afterProjectProvision: (projectId: string, scanAfterStart?: boolean) => Promise<void>;
  settleBackgroundProvision: (
    projectId: string,
    provision: Promise<unknown>,
    onError: (error: unknown) => void,
  ) => void;
}

/** What other areas use from the project routes. */
export interface InstalledProjects {
  advancedModeEnabled: () => Promise<boolean>;
  ensureVerityControlProject: () => Promise<ProjectRecord>;
}

/** The host service did not answer: a cause the reader can act on, unlike an internal error. */
const networkProtectionDown = (error: unknown): error is ProvisioningError =>
  error instanceof ProvisioningError && error.cause instanceof ProjectEgressUnavailableError;

/**
 * Project routes: the collection, details, lifecycle and deletion, GitHub
 * linking and repositories, and Verity Control's project.
 */
export function installProjects(
  app: FastifyInstance,
  ctx: ServerContext,
  {
    presentProject,
    projectActivity,
    hasMeetingJob,
    listSessionsAs,
    projectsBeingDeleted,
    sessionsBeingReaped,
    projectDeletesInFlight,
    settleProjectSpawns,
    afterProjectProvision,
    settleBackgroundProvision,
  }: ProjectsWiring,
): InstalledProjects {
  const { deps, conductor } = ctx;
  // Project states follow their sandbox containers from Docker's event stream
  // for as long as the server runs.
  const liveness = deps.containerLiveness;
  const stopContainerLiveness = liveness?.start();
  if (stopContainerLiveness !== undefined) ctx.lifecycle.onClose(stopContainerLiveness);
  // While the stream vouches for them, the update checker reuses its container
  // inspections: an overview read then inspects no running sandbox.
  if (liveness?.following !== undefined && liveness.onContainerChange !== undefined) {
    const source = liveness;
    const stopTrusting = deps.sandboxUpdates?.trustInspections?.({
      following: () => source.following?.() === true,
      onContainerChange: (listener) => source.onContainerChange?.(listener) ?? (() => undefined),
    });
    if (stopTrusting !== undefined) ctx.lifecycle.onClose(stopTrusting);
  }
  // A link keeps its original local identity reserved while the DB row
  // temporarily carries the GitHub target. This closes the only interval in
  // which a concurrent local create could steal the slug and block rollback.
  // Verity has one API writer process; symbols prevent an older request from
  // releasing a newer request's reservation.
  const localIdentityLinkReservations = new Map<string, symbol>();
  const githubTargetLinkReservations = new Map<string, symbol>();
  const resolveProjectRelease = async (
    project: ProjectRecord,
    opts?: { awaitRefresh?: boolean },
  ): Promise<{ project: ProjectRecord; release: ReleaseSummary | null }> => {
    if (!projectHasReleases(project)) return { project, release: null };
    // Trigger the in-memory release refresh + read its freshest SETTLED value.
    // Tristate (see GitHubReleaseService): `undefined` = unknown (cold cache /
    // no token) → keep the persisted value and don't write; `null` = confirmed
    // no release → clear a stale persisted tag; a summary = the latest release.
    // Persist only on an actual change, so a polled overview/detail isn't a write
    // storm, and a release deleted on GitHub is cleared rather than pinned.
    let fresh: ReleaseSummary | null | undefined;
    if (opts?.awaitRefresh === true && deps.refreshLatestRelease !== undefined) {
      fresh = await measureLatencyPhase('project_release_refresh', () =>
        deps.refreshLatestRelease!(project.owner, project.repo),
      );
    } else {
      fresh = deps.latestRelease?.(project.owner, project.repo);
      // If the nonblocking cache is unknown, await one refresh. This is what
      // lets DB-backed GitHub-App deployments (no PAT/gh-token) populate release
      // badges from the project overview instead of staying permanently blank.
      if (fresh === undefined && deps.refreshLatestRelease !== undefined) {
        fresh = await measureLatencyPhase('project_release_refresh', () =>
          deps.refreshLatestRelease!(project.owner, project.repo),
        );
      }
    }
    if (fresh !== undefined && releaseDiffers(project, fresh)) {
      await measureLatencyPhase('project_release_persist', () =>
        deps.eventStore.updateProjectReleaseStatus(project.id, {
          tag: fresh?.tag ?? null,
          name: fresh?.name ?? null,
          url: fresh?.url ?? null,
          publishedAt: fresh?.publishedAt ?? null,
        }),
      );
    }
    // A cold/unknown lookup (undefined) falls back to the persisted value so
    // the badge never blanks out right after a restart.
    const release = fresh !== undefined ? fresh : recordReleaseSummary(project);
    return {
      project: fresh !== undefined ? projectWithRelease(project, fresh) : project,
      release,
    };
  };

  /**
   * This Server's own toolkit identity — the right-hand side of every drift
   * comparison in one response.
   *
   * Resolved once per response and passed down rather than looked up per
   * project. A successful read is cached process-wide, so on the happy path the
   * difference is nil; a failing one is not cached (a transient I/O fault must
   * not freeze into a permanently poisoned answer), and per-project resolution
   * would turn one broken mount into one filesystem retry per project on every
   * overview poll.
   *
   * A failure to read the bundle is a broken deployment, not a reason to fail
   * the project list: it degrades to `undefined`, which `toolkitDriftEntryOf`
   * turns into `unknown` — "cannot be compared", the one verdict that is still
   * true when the comparison is unavailable — and the wire then carries no
   * verdict at all. Reporting it as `matches` would be the exact false
   * all-clear the drift report exists to remove.
   *
   * But degrading quietly would be its own version of that: every project would
   * lose its drift verdict with nothing anywhere saying why, and the packaging or mount
   * fault behind it would be invisible. So it is logged — deduplicated while the
   * fault persists, and re-armed by the first read that succeeds, so a Server
   * polled once a second does not bury the finding in its own noise.
   */
  let toolkitIdentityFailureLogged = false;
  const serverToolkitIdentity = async (): Promise<string | undefined> =>
    (deps.toolkitIdentity ?? cachedTrustedToolkitIdentity)().then(
      (identity) => {
        toolkitIdentityFailureLogged = false;
        return identity;
      },
      (error: unknown) => {
        if (!toolkitIdentityFailureLogged) {
          toolkitIdentityFailureLogged = true;
          app.log.error(
            { err: error },
            'verity: cannot read the bundled sandbox toolkit — no project can be checked for drift until this is fixed',
          );
        }
        return undefined;
      },
    );

  /**
   * This project's toolkit drift verdict, or `null` when the report declines to
   * judge the row at all or can reach no verdict (`unknown`).
   *
   * Pure: it compares the project's recorded `toolkitIdentity` against the
   * identity the caller already resolved, so it costs no Docker call and no
   * disk read.
   */
  const projectToolkitDrift = (
    project: ProjectRecord,
    current: string | undefined,
  ): ProjectToolkitDrift | null => reportedToolkitDrift(project, current);

  const activeUpdate = (id: string) => deps.provisioner?.sandboxUpdateProgress?.().get(id);
  const conflict =
    'The sandbox update is already in progress. Refresh the sandbox before trying again.';
  const serviceNames = async (id: string, snapshot: ProjectActivitySnapshot) =>
    snapshot.observations.some((o) => o.reason === 'dev_server') &&
    deps.eventStore.managedDevServers
      ? runningDevServerNames(deps.eventStore.managedDevServers, id)
      : [];
  const { withSelfRepair, sandboxRepairVerdicts } = createSandboxUpdateView(deps);

  const viewerRights = createProjectViewerRights(
    deps.eventStore,
    () => deps.authRegistry?.isEnabled() === true,
  );
  // Vulnerable packages are the code's business (ADR 0023 §1); a member without
  // Code does not see a project's findings, and the app leaves out what needs
  // Code. Without accounts, or for an administrator, every project keeps them.
  const withoutForeignFindings = async (
    userId: string | null,
    projects: PublicProjectRecord[],
  ): Promise<PublicProjectRecord[]> => {
    if (userId === null || (await deps.eventStore.isActiveAdministrator(userId))) return projects;
    return Promise.all(
      projects.map(async (project) => {
        if (await deps.eventStore.hasProjectPermission(userId, project.id, 'code')) return project;
        // eslint-disable-next-line @typescript-eslint/no-unused-vars -- destructure-omit
        const { vulnerabilitySummary, ...rest } = project;
        return { ...rest, viewerCanCode: false as const };
      }),
    );
  };
  // Fold state, dismissed Home items and rights belong to the person asking,
  // never to the project row, so one member folding a group leaves everyone
  // else's open.
  const projectsAsSeenBy = async (
    viewer: string,
    projects: PublicProjectRecord[],
  ): Promise<PublicProjectRecord[]> => {
    const [views, rights] = await Promise.all([
      deps.eventStore.viewState.projectViews(viewer),
      viewerRights.inProjects(
        viewer,
        projects.map((project) => project.id),
      ),
    ]);
    return projects.map((project) => {
      const view = views.get(project.id);
      return {
        ...project,
        collapsed: view?.collapsed ?? false,
        inboxDismissed: view?.inboxDismissed ?? [],
        viewer: rights.get(project.id)!, // inProjects answers for every id asked
      };
    });
  };
  const publicProjects = async (projects: ProjectRecord[]): Promise<PublicProjectRecord[]> => {
    const toolkit = await measureLatencyPhase('project_toolkit', serverToolkitIdentity);
    const resolved = await measureLatencyPhase('project_releases', () =>
      Promise.all(projects.map((project) => resolveProjectRelease(project))),
    );
    // One update check for the whole page. Per project this used to re-resolve
    // the default image, its labels and its registry version — the same answer
    // every time — so a ten-project overview poll walked ghcr.io ten times over,
    // and the poll runs several times a minute per client.
    const sandboxUpdates =
      (await measureLatencyPhase('project_sandbox_updates', async () =>
        deps.sandboxUpdates?.statusAll(
          resolved
            .map(({ project }) => project)
            .filter((project) => !isControlPlaneProject(project)),
        ),
      )) ?? new Map<string, SandboxUpdateStatus>();
    const verdicts = sandboxRepairVerdicts();
    const qa = await deps.eventStore.repairs.projectQA.summaries(
      (await deps.eventStore.repairs.qa()).enabled ? projects.map((project) => project.id) : [],
    );
    return resolved.map(({ project, release }) => ({
      ...presentProject(
        project,
        release,
        isControlPlaneProject(project)
          ? UNKNOWN_SANDBOX_UPDATE
          : withSelfRepair(
              project,
              sandboxUpdates.get(project.id) ?? UNKNOWN_SANDBOX_UPDATE,
              verdicts,
            ),
        projectToolkitDrift(project, toolkit),
      ),
      qaSummary: qa.get(project.id),
    }));
  };
  const advancedModeEnabled = async (): Promise<boolean> =>
    (await veritySettingsStore(deps.eventStore).getVeritySettingsRaw())?.advancedModeEnabled ===
    true;

  const ensureVerityControlProject = async (): Promise<ProjectRecord> => {
    return ensureControlPlaneProject(deps.eventStore);
  };

  /** Verity Control is the instance's own project: only administrators see it. */
  const projectsForOverview = async (
    projects: ProjectRecord[],
    administrator: boolean,
  ): Promise<ProjectRecord[]> => {
    const withoutControl = projects.filter((project) => !isControlPlaneProject(project));
    if (!administrator) return withoutControl;
    if (!(await measureLatencyPhase('project_settings', advancedModeEnabled)))
      return withoutControl;
    return [
      await measureLatencyPhase('project_control', ensureVerityControlProject),
      ...withoutControl,
    ];
  };

  registerProjectGitHubIssueRoutes(app, {
    store: deps.eventStore,
    list: deps.listProjectGitHubIssues,
  });
  registerProjectRepositoriesRoutes(app, {
    store: deps.eventStore,
    repositoryFor: deps.projectRepository,
  });
  const listAvailableRepositories = async () =>
    deps.listAvailableRepositories
      ? deps.listAvailableRepositories()
      : deps.listProjects
        ? deps.listProjects()
        : deps.eventStore.listProjects({ includeHidden: true });
  registerProjectAvailableRepositoriesRoute(app, {
    store: deps.eventStore,
    githubRepositories: async () => repositoryCatalog(await listAvailableRepositories()),
    forgejoProjectsAvailable: deps.forgejoEnabled === true,
  });
  const canRestore = deps.deprovisioner?.canRestore;
  registerProjectCollectionRoutes(app, {
    store: deps.eventStore,
    ...(canRestore
      ? {
          createRepositoryProject: (input) =>
            deps.eventStore.projectLifecycle.createRepositoryProject(input, canRestore),
        }
      : {}),
    listOverview: async (userId, viewer) => {
      const projects = await measureLatencyPhase('project_list', () =>
        deps.listProjects ? deps.listProjects() : deps.eventStore.listProjects(),
      );
      const readableIds =
        userId === null
          ? null
          : new Set(
              await measureLatencyPhase('project_permissions', () =>
                deps.eventStore.listReadableProjectIds(userId),
              ),
            );
      const administrator =
        userId === null || (await deps.eventStore.isActiveAdministrator(userId));
      // An administrator sees the central order they keep; a member their own.
      const order = administrator
        ? undefined
        : await deps.eventStore.viewState.projectOrder(viewer);
      return measureLatencyPhase('project_overview', async () =>
        personalProjectOrder(
          await projectsAsSeenBy(
            viewer,
            await withoutForeignFindings(
              userId,
              await publicProjects(
                await projectsForOverview(
                  projects.filter(
                    (project) =>
                      appearsInProjectOverview(project) &&
                      (readableIds === null || readableIds.has(project.id)),
                  ),
                  administrator,
                ),
              ),
            ),
          ),
          order,
        ),
      );
    },
    reorder: async (ids, viewer) => {
      const reordered = await deps.eventStore.reorderProjects(ids);
      deps.invalidateProjectList?.();
      return projectsAsSeenBy(
        viewer,
        // Reordering is an administrator's route.
        await publicProjects(
          await projectsForOverview(reordered.filter(appearsInProjectOverview), true),
        ),
      );
    },
    reorderOwn: (ids, viewer) => deps.eventStore.viewState.setProjectOrder(viewer, ids),
    forgejoEnabled: deps.forgejoEnabled === true,
    listAvailableRepositories,
    presentRepositories: publicProjects,
    localIdentityReservations: localIdentityLinkReservations,
    githubTargetReservations: githubTargetLinkReservations,
    isUniqueViolation,
  });
  registerProjectDetailRoutes(app, {
    getDetail: async (id, viewer, localUserId) => {
      const cached = await deps.eventStore.getProject(id);
      if (cached === undefined) return undefined;
      const project = deps.reconcileProjectState
        ? await deps.reconcileProjectState(cached).catch(() => cached)
        : cached;
      const settings =
        (await projectSettingsStore(deps.eventStore).getProjectSettingsRaw(id)) ?? null;
      const resolved = await resolveProjectRelease(project);
      const sandboxUpdate = withSelfRepair(
        resolved.project,
        (await deps.sandboxUpdates?.status(resolved.project)) ?? UNKNOWN_SANDBOX_UPDATE,
        sandboxRepairVerdicts(),
      );
      const sessions = await listSessionsAs(localUserId, id);
      const rights = await viewerRights.inProject(viewer, id);
      const flow = sandboxUpdate.lifecycle;
      if (
        flow &&
        (rights.isAdministrator ||
          (rights.canDelete && ['queued', 'building', 'switching'].includes(flow.phase)))
      ) {
        const snapshot = await projectActivity(id);
        const services = await serviceNames(id, snapshot);
        const names = snapshot.observations
          .filter((o) => o.reason === 'turn')
          .map(
            (o) =>
              sessions.find((session) => session.sessionId === o.sessionId)?.name ||
              'another session',
          );
        names.push(...services);
        sandboxUpdate.lifecycle = {
          ...flow,
          confirmation: activityToken(snapshot, services),
          blockers: [...new Set([...flow.blockers, ...snapshot.observations.map((o) => o.reason)])],
          names: !rights.isAdministrator
            ? names.length
              ? ['other project activity']
              : []
            : [
                ...new Set(
                  names.map((name) =>
                    name
                      .replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi, 'another session')
                      .slice(0, 100),
                  ),
                ),
              ],
        };
      }
      // The project page shows this person's dismissed health items too, so the
      // project carries their view state just as its sessions do.
      const presented = {
        ...presentProject(
          resolved.project,
          resolved.release,
          sandboxUpdate,
          projectToolkitDrift(resolved.project, await serverToolkitIdentity()),
        ),
        qaSummary: (await deps.eventStore.repairs.qa()).enabled
          ? (await deps.eventStore.repairs.projectQA.summaries([id])).get(id)
          : undefined,
      };
      const [seen] = await projectsAsSeenBy(
        viewer,
        await withoutForeignFindings(localUserId ?? null, [presented]),
      );
      return {
        project: seen ?? presented,
        settings:
          settings === null
            ? publicProjectSettings(settings)
            : {
                ...publicProjectSettings(settings)!,
                // The viewer's own default, not anyone else's.
                defaultModel: await ownDefaultModel(deps.eventStore, viewer, id, settings),
              },
        sessions,
        // What this person may change here, so the app offers only that. The
        // routes check again; this only spares an edit the server would refuse.
        viewer: rights,
      };
    },
    projectExists: async (id) => (await deps.eventStore.getProject(id)) !== undefined,
    renameProject: async (id, name) => {
      const renamed = await deps.eventStore.renameProject(id, name);
      // The overview list is memoised; it must show the new name at once.
      if (renamed !== undefined) deps.invalidateProjectList?.();
      return renamed;
    },
    ...(deps.listBrokeredGrants !== undefined ? { listGrants: deps.listBrokeredGrants } : {}),
    ...(deps.revokeBrokeredGrant !== undefined ? { revokeGrant: deps.revokeBrokeredGrant } : {}),
    setSetupStatus: async (id, status) => {
      const updated = await deps.eventStore.setProjectSetupStatus(id, status);
      if (updated === undefined) return undefined;
      const resolved = await resolveProjectRelease(updated, { awaitRefresh: false });
      const sandboxUpdate = withSelfRepair(
        resolved.project,
        (await deps.sandboxUpdates?.status(resolved.project)) ?? UNKNOWN_SANDBOX_UPDATE,
        sandboxRepairVerdicts(),
      );
      // After the last row write in this handler, so no list started in between
      // can memoise a state this request is still about to change.
      deps.invalidateProjectList?.();
      return presentProject(
        resolved.project,
        resolved.release,
        sandboxUpdate,
        projectToolkitDrift(resolved.project, await serverToolkitIdentity()),
      );
    },
    setCollapsed: async (id, collapsed, viewer) => {
      if (!(await deps.eventStore.viewState.setProjectCollapsed(viewer, id, collapsed)))
        return undefined;
      // Answer from the state just written, never from the memoised fleet list:
      // that list can predate the write by a whole cache window, and a client
      // trusting the response would fold the group straight back.
      const row = await deps.eventStore.getProject(id);
      if (row === undefined) return undefined;
      // The list path reconciles lifecycle state against the container; keep
      // the response on that footing, as the detail route does. The fold state
      // is already committed, so a reconciliation failure must not turn into an
      // error the client would roll its fold back for: answer with the row.
      const project = deps.reconcileProjectState
        ? await deps.reconcileProjectState(row).catch(() => row)
        : row;
      return (await projectsAsSeenBy(viewer, await publicProjects([project])))[0];
    },
    isSealed: () => deps.secretCipher?.isSealed() === true,
    updateSettings: async (id, patch, viewer) => {
      const store = projectSettingsStore(deps.eventStore);
      // The default model is each person's own (ADR 0023 §3), never the project's.
      const { defaultModel, ...projectPatch } = patch;
      const model = defaultModel?.trim() || null;
      if (model !== null && !isModelAllowedForProject(model, await store.getProjectSettings(id))) {
        throw new ProjectAgentNotAllowedError(model);
      }
      let settings: ProjectSettingsRecord | undefined;
      try {
        settings = await store.updateProjectSettings(id, projectPatch);
      } catch (error) {
        if (error instanceof ProjectDefaultModelNotAllowedError) {
          throw new ProjectAgentNotAllowedError(error.model);
        }
        throw error;
      }
      if (settings !== undefined && defaultModel !== undefined)
        await deps.eventStore.userProviderConnections.setProjectDefaultModel(viewer, id, model);
      return settings === undefined
        ? undefined
        : {
            ...publicProjectSettings(settings)!,
            defaultModel: await ownDefaultModel(deps.eventStore, viewer, id, settings),
          };
    },
    setOwnDefaultModel: (id, viewer, model) =>
      setOwnDefaultModel(deps.eventStore, id, viewer, model),
  });

  async function runProjectDelete(
    request: Pick<FastifyRequest, 'log' | 'localUserId'>,
    id: string,
  ): Promise<ProjectDeleteOutcome> {
    const project = await deps.eventStore.getProject(id);
    if (project === undefined) {
      return { code: 404, body: { error: `project ${id} not found` } };
    }
    const alreadyHidden =
      project.hiddenAt instanceof Date && Number.isFinite(project.hiddenAt.getTime());
    if (project.hiddenAt !== null && !alreadyHidden) {
      return { code: 409, body: { error: `project ${id} is reserved for repository linking` } };
    }
    if (!alreadyHidden && !deps.deprovisioner && project.state !== 'absent') {
      return { code: 503, body: { error: 'multi-repo provisioning is not configured' } };
    }
    // The project's sessions have to go with it. They are bound by
    // `project_id`, and the hidden row below outlives this request — so nothing ever
    // unbound them: `GET /projects` stopped listing the project while
    // `GET /sessions` kept returning its sessions, and the overview collected
    // the strays under a permanent "Inactive project / Project unavailable"
    // group that the operator could only clear one session at a time.
    //
    // Reaping is split in two, because the two halves have opposite failure
    // costs. Stopping a session's work has to happen BEFORE the deprovision:
    // `purge: true` removes the clone root and with it every session worktree
    // underneath, so a turn still in flight would keep writing into a
    // directory being deleted while racing the container stop. Deleting the
    // rows has to happen AFTER it: a deprovision that throws (a credential it
    // could not revoke, say) leaves the project visible and the delete
    // retryable, and destroying the transcripts first would have burnt them
    // for a delete that did not happen. A quiesced session survives that in a
    // recoverable state — idle, its backend closed — and the retry finishes
    // the job.
    //
    // Every step is best-effort and independently guarded: a session that
    // cannot be reaped is logged and leaves exactly the stray row this block
    // exists to prevent, and one failing step must not skip the rest. That is
    // the symptom this fixes, not a reason to make the project undeletable
    // again — which is the failure mode the teardown path was just hardened
    // against. What is NOT best-effort is the order: a session whose work
    // could not be stopped keeps its row (see below).
    const listProjectSessionIds = async (): Promise<string[]> =>
      (await deps.eventStore.listSessions())
        .filter((session) => session.projectId === id)
        .map((session) => session.sessionId);
    const bestEffort = async (
      sessionId: string,
      step: string,
      run: () => Promise<unknown> | void,
    ): Promise<boolean> => {
      try {
        await run();
        return true;
      } catch (error) {
        request.log.error(
          { err: error, projectId: id, sessionId, step },
          'verity: a project session could not be reaped on project delete',
        );
        return false;
      }
    };
    /** The sessions this request flagged, so the `finally` clears exactly those. */
    const marked = new Set<string>();
    /** Stop a session's work. `true` only if every step got through. */
    const quiesce = async (sessionId: string): Promise<boolean> => {
      // Mark it BEFORE the first step: the guards keyed on this set are what
      // keep an agent loop, a PR-repair turn, or the operator from starting
      // new work on a session that is being torn down — a turn dispatched
      // between the cancel here and the purge below would write into a
      // worktree that is being removed under it. The project row cannot carry
      // that flag: hiding it before the deprovision has succeeded would take a
      // project whose container is still running out of the overview.
      sessionsBeingReaped.add(sessionId);
      marked.add(sessionId);
      // Drop the backlog BEFORE cancelling: the cancelled turn's `finally`
      // drains the next queued one, which would start against a session
      // about to be deleted and a worktree about to be purged.
      const cleared = await bestEffort(sessionId, 'clear-queue', () =>
        conductor.clearQueue(sessionId),
      );
      // Force-settle instead of refusing the way DELETE /sessions/:id does:
      // there is nothing left to finish the turn against, since the sandbox
      // it runs in is being torn down either way. The cancel is bounded and
      // does not promise a settle, so `closeSession` follows to kill the
      // in-process child, and the container removal below takes anything
      // running inside the sandbox with it.
      const cancelled = await bestEffort(sessionId, 'cancel-turn', async () => {
        if (conductor.isBusy(sessionId)) await conductor.cancelTurn(sessionId);
      });
      const closed = await bestEffort(sessionId, 'close-session', () =>
        conductor.closeSession?.(sessionId),
      );
      return cleared && cancelled && closed;
    };
    projectsBeingDeleted.add(id);
    const quiesced = new Set<string>();
    try {
      // A retry can finish reaping sessions after an interrupted delete. Resource
      // teardown was already handed off when the project was hidden.
      if (!alreadyHidden) {
        // The flag turns new spawns away; one already past it is mid-worktree and
        // has to land (or fail) before the purge removes the clone root under it.
        // Unlike a session that will not quiesce — which the deprovision kills
        // anyway — a spawn still writing into the clone root has no such backstop,
        // so if it does not settle in time the delete gives up instead of purging
        // underneath it. Nothing is torn down yet at this point, so the project is
        // simply still there and the operator can delete it again.
        if (!(await settleProjectSpawns(id, request.log))) {
          return {
            code: 409,
            body: { error: `project ${id} still has a session spawn in flight; try again` },
          };
        }
        for (const sessionId of await listProjectSessionIds()) {
          // Retried once: the steps are ordinary store/conductor calls, and a
          // transient failure is worth a second attempt while stopping the work
          // still means something. A session that stays unquiesced does NOT abort
          // the delete — the deprovision below stops the container the agent runs
          // in, which is the actual kill, and refusing would put the project back
          // in the undeletable state a wedged conductor used to leave it in. It
          // does cost the session its row (see the second pass).
          if ((await quiesce(sessionId)) || (await quiesce(sessionId))) quiesced.add(sessionId);
        }
        if (deps.deprovisioner) {
          try {
            await deps.deprovisioner.deprovision(id, { purge: true, deleting: true });
          } catch (error) {
            request.log.error(
              { err: error, projectId: id },
              'verity: project delete cleanup failed',
            );
            throw error;
          }
        }
        // Hidden first, removed later: the project leaves the overview now and
        // refuses new sessions, while the cleanup queue removes its data and,
        // last, the row (docs/knowledge.md "Deleting a project"). Until then the
        // hidden row keeps a re-add of the repository on a new id. The container
        // is already gone via the deprovision above, whose resource cleanup is
        // best-effort by design: a wedged relay or an unremovable clone directory
        // reports itself in the log rather than leaving the project stuck in the
        // overview forever. Its credential revocation is not — a deprovision that
        // could not revoke the project's capabilities throws, and we never reach
        // this line, so no project is hidden while a leaked capability still
        // redeems.
        const hidden = await projectDeleteStore(deps.eventStore).hideProject(id);
        if (!hidden) {
          return { code: 404, body: { error: `project ${id} not found` } };
        }
        // Before the image cleanup, so the trail reads deletion first, removals second.
        // Best-effort: the deletion has happened, and a lost record becomes a write gap.
        try {
          await deps.audit?.recorder.projectDeleted({
            projectId: id,
            projectLabel: `${project.owner}/${project.repo}`,
            initiator: { kind: 'user', userId: request.localUserId },
          });
        } catch (error) {
          request.log.warn({ err: error, projectId: id }, 'project deletion not audited');
        }
        try {
          await deps.onProjectHidden?.(id);
        } catch (error) {
          request.log.warn({ err: error, projectId: id }, 'project image cleanup deferred to GC');
        }
      }
      // The deprovision succeeded and the project is hidden, so the rows can go
      // now. Re-list rather than reusing the set from before: a spawn that raced
      // the deprovision created its session after that first pass and would
      // outlive the project exactly like the strays this route cleans up. It is
      // also the last chance to catch one — `createSession` takes a SHARE lock
      // on the project row and refuses a hidden project, so any spawn still in
      // flight either committed before `hideProject` did (and is in this list)
      // or is rejected outright.
      // One purge budget for the whole loop, not one per session: on a wedged data
      // volume a per-session bound multiplies by the session count and turns this route
      // into the minutes-long stall the bound was there to prevent. What each delete
      // gives up is the removal of one session's transcripts, which the startup sweep
      // collects on the next boot.
      const purgeBudget: SessionArtifactPurgeBudget = {
        remainingMs: SESSION_ARTIFACT_PURGE_TIMEOUT_MS,
      };
      const sessionIds = await listProjectSessionIds();
      // A repository can be restored while image cleanup runs. Check after
      // taking the session snapshot so the reaper never includes its new sessions.
      const current = await deps.eventStore.getProject(id);
      if (
        !(current?.hiddenAt instanceof Date) ||
        !Number.isFinite(current.hiddenAt.getTime()) ||
        (alreadyHidden && current.hiddenAt.getTime() !== project.hiddenAt?.getTime())
      ) {
        return { code: 200, body: { projectId: id } };
      }
      for (const sessionId of sessionIds) {
        // A late arrival was never quiesced; a session whose first attempt
        // failed gets one more.
        if (!quiesced.has(sessionId) && !(await quiesce(sessionId))) {
          // Its agent may still be running, and the row is the only durable
          // trace of it — the transcript, and the entry the operator can act
          // on. Keep it: a stray session under "Inactive project" is the
          // symptom this route exists to fix, but it beats destroying the
          // history of a session nobody managed to stop.
          request.log.error(
            { projectId: id, sessionId },
            'verity: keeping a project session that could not be stopped',
          );
          continue;
        }
        await bestEffort(sessionId, 'delete-session', () =>
          ctx.deleteSession(sessionId, purgeBudget),
        );
      }
      // With a cleanup queue, the worker removes the row once the project's data
      // is gone too. Without one, nothing else is left to remove, so it goes now
      // — unless a session survived, which keeps it (and its id) until a retry.
      if (deps.projectCleanup === undefined) {
        try {
          if (!(await deps.eventStore.projectLifecycle.purgeDeletedProject(id, project.createdAt)))
            request.log.warn(
              { projectId: id },
              'deleted project row kept: a session survived or the project is not absent; deleting it again retries',
            );
        } catch (error) {
          request.log.warn(
            { err: error, projectId: id },
            'deleted project row kept; deleting it again retries',
          );
        }
      }
      return { code: 200, body: { projectId: id } };
    } finally {
      // A failed teardown leaves the project visible and the delete
      // retryable, so its sessions have to become usable again — the flags
      // only cover the window in which the worktrees are being removed.
      // Clearing them here is safe despite being keyed by id: a concurrent
      // delete of the same project joined this one instead of running beside
      // it, so this request is the only owner of both entries.
      projectsBeingDeleted.delete(id);
      // Only the ones this request flagged — another project's delete owns
      // its own entries.
      for (const sessionId of marked) sessionsBeingReaped.delete(sessionId);
    }
  }

  const deleteProject = async (
    request: Pick<FastifyRequest, 'log' | 'localUserId'>,
    id: string,
  ): Promise<ProjectDeleteOutcome> => {
    const joined = projectDeletesInFlight.get(id);
    if (joined !== undefined) return joined;
    const teardown = runProjectDelete(request, id);
    projectDeletesInFlight.set(id, teardown);
    try {
      return await teardown;
    } finally {
      projectDeletesInFlight.delete(id);
    }
  };
  // Sessions a delete could not stop stay behind with the hidden row; the
  // cleanup worker runs the delete again for them, which retries exactly that.
  deps.projectCleanup?.setSessionReaper(async (id) => {
    const outcome = await deleteProject({ log: app.log, localUserId: null }, id);
    if (outcome.code !== 200) throw new Error(`Project session cleanup answered ${outcome.code}`);
  });
  registerProjectLifecycleRoutes(app, {
    deleteProject,
    deprovision: async (request, id, purge) => {
      if (!deps.deprovisioner) {
        return { code: 503, error: 'multi-repo provisioning is not configured' };
      }
      const project = await deps.eventStore.getProject(id);
      if (project === undefined) return { code: 404, error: `project ${id} not found` };
      const busySession = (await deps.eventStore.listSessions()).find(
        (session) =>
          session.projectId === id &&
          (conductor.isBusy(session.sessionId) || hasMeetingJob(session.sessionId)),
      );
      if (busySession !== undefined) {
        return {
          code: 409,
          error: `A turn is still running in ${projectLabel(project)}. Finish or cancel it, then try again.`,
        };
      }
      const override = request.headers['x-verity-update-attempt'];
      if (override !== undefined) {
        const confirmed = request.headers['x-verity-update-confirmation'];
        const unchanged = async () => {
          const snapshot = await projectActivity(id);
          return confirmed === activityToken(snapshot, await serviceNames(id, snapshot));
        };
        if (
          purge ||
          typeof override !== 'string' ||
          !(await unchanged()) ||
          !(await deps.provisioner?.overrideSandboxUpdate?.(id, override)) ||
          !(await unchanged())
        )
          return { code: 409, error: conflict };
      } else if (activeUpdate(id)) return { code: 409, error: conflict };
      try {
        return {
          code: 200,
          project: await deps.deprovisioner.deprovision(id, { purge }),
        };
      } catch (error) {
        request.log.error({ err: error, projectId: id }, 'verity: deprovision failed');
        throw error;
      }
    },
    repair: async (request, id, confirmWarnings) => {
      if (!deps.provisioner) {
        return { code: 503, error: 'multi-repo provisioning is not configured' };
      }
      const project = await deps.eventStore.getProject(id);
      if (project === undefined || project.hiddenAt !== null) {
        return { code: 404, error: `project ${id} not found` };
      }
      if (activeUpdate(id)) return { code: 409, error: conflict };
      if (project.state === 'active') return { code: 200, project };
      if (deps.secretCipher?.isSealed() === true) {
        return { code: 503, error: 'secret store is sealed', status: 'sealed' as const };
      }
      if (!confirmWarnings && deps.provisioner.provisionWarnings !== undefined) {
        const warnings = await deps.provisioner.provisionWarnings(project.id);
        if (warnings.length > 0) {
          return { code: 409, requiresConfirmation: true as const, warnings };
        }
      }
      const queued =
        project.state === 'absent' || project.state === 'failed'
          ? ((await deps.eventStore.updateProjectState(project.id, 'cloning')) ?? project)
          : project;
      settleBackgroundProvision(
        project.id,
        deps.provisioner.provision(project.id, {
          confirmWarnings,
          initiator: { kind: 'user', userId: request.localUserId },
        }),
        (error) =>
          request.log.error({ err: error, projectId: id }, 'verity: project repair failed'),
      );
      return { code: 202, project: queued };
    },
    sleep: async (request, id) => {
      if (deps.provisioner?.sleepProject === undefined) {
        return { code: 503, error: 'project sleep is not configured' };
      }
      const project = await deps.eventStore.getProject(id);
      if (project === undefined || project.hiddenAt !== null) {
        return { code: 404, error: `project ${id} not found` };
      }
      if (project.state === 'sleeping') {
        return {
          code: 200,
          project: presentProject(project, null, UNKNOWN_SANDBOX_UPDATE, null),
        };
      }
      if (project.state !== 'active') {
        return { code: 409, error: `project ${id} is ${project.state}` };
      }
      try {
        const slept = await deps.provisioner.sleepProject(id);
        return {
          code: 200,
          project: presentProject(slept, null, UNKNOWN_SANDBOX_UPDATE, null),
        };
      } catch (error) {
        // A refusal is a conflict to explain, not the generic "internal error".
        if (error instanceof ProvisioningError)
          return {
            code: 409,
            error: alreadyProvisioning(error)
              ? sandboxChangeInProgressMessage(project)
              : error.message,
          };
        request.log.error({ err: error, projectId: id }, 'verity: project sleep failed');
        throw error;
      }
    },
    wake: async (request, id) => {
      if (deps.provisioner?.wakeProject === undefined) {
        return { code: 503, error: 'project wake is not configured' };
      }
      const project = await deps.eventStore.getProject(id);
      if (project === undefined || project.hiddenAt !== null) {
        return { code: 404, error: `project ${id} not found` };
      }
      if (
        project.state === 'active' ||
        (project.state === 'waking' && deps.provisioner.ensureProjectSandboxAwake)
      ) {
        // An explicit wake takes ownership from a temporary background scan, also while
        // that scan's own wake is still in flight: it joins the wake and marks activity,
        // so the scan does not put the sandbox back to sleep afterwards.
        try {
          if (project.state === 'active') {
            // Only the activity mark matters here, which a scan lease reads as takeover;
            // the readiness gate is not needed for a sandbox that is already running.
            const acquired = deps.provisioner.tryBeginProjectSandboxActivity?.(id);
            if (acquired === false)
              return { code: 409, error: sandboxChangeInProgressMessage(project) };
            if (acquired) deps.provisioner.endProjectSandboxActivity?.(id);
            return {
              code: 200,
              project: presentProject(project, null, UNKNOWN_SANDBOX_UPDATE, null),
            };
          }
          const awake = (await deps.provisioner.ensureProjectSandboxAwake?.(id)) ?? project;
          return {
            code: 200,
            project: presentProject(awake, null, UNKNOWN_SANDBOX_UPDATE, null),
          };
        } catch (error) {
          if (networkProtectionDown(error)) return { code: 409, error: error.message };
          // A row left in `waking` without a wake in flight (after a restart) stays a conflict.
          if (project.state === 'waking' && error instanceof ProvisioningError)
            return { code: 409, error: `project ${id} is ${project.state}` };
          request.log.error({ err: error, projectId: id }, 'verity: project wake failed');
          throw error;
        }
      }
      if (project.state !== 'sleeping') {
        return { code: 409, error: `project ${id} is ${project.state}` };
      }
      try {
        const awake = await deps.provisioner.wakeProject(id);
        return {
          code: 200,
          project: presentProject(awake, null, UNKNOWN_SANDBOX_UPDATE, null),
        };
      } catch (error) {
        request.log.error({ err: error, projectId: id }, 'verity: project wake failed');
        if (networkProtectionDown(error)) return { code: 409, error: error.message };
        throw error;
      }
    },
  });

  registerProjectVerityControlRoutes(app, {
    canRefreshToken: () => deps.refreshProjectToken !== undefined,
    refreshToken: async (_request, reply, id) => {
      const project = await deps.eventStore.getProject(id);
      if (project === undefined) {
        reply.code(404);
        return { error: `project ${id} not found` };
      }
      await deps.refreshProjectToken!(project);
      return { projectId: project.id, refreshedAt: new Date().toISOString() };
    },
    canRecreateContainer: () => deps.provisioner?.recreateContainer !== undefined,
    recreateContainer: async (request, reply, id) => {
      const provisioner = deps.provisioner!;
      const recreateContainer = provisioner.recreateContainer!.bind(provisioner);
      const project = await deps.eventStore.getProject(id);
      // Hidden = soft-deleted: recreate must not resurrect it (mirrors /repair).
      if (project === undefined || project.hiddenAt !== null) {
        reply.code(404);
        return { error: `project ${id} not found` };
      }
      const body = parseRecreateContainerBody(request.body);
      const changed = () => {
        reply.code(409);
        return {
          code: 'update_changed',
          error: 'Project activity changed. Review the sandbox and confirm again.',
        };
      };
      const live = activeUpdate(id);
      if (body?.overrideAttempt !== undefined) {
        if (!body.confirmation || !body.forceRebuild || live?.attemptId !== body.overrideAttempt)
          return changed();
      } else if (live) {
        if (!live.attemptId || body?.forceRebuild || body?.cancelTurns) return changed();
        return { project };
      }
      if (project.state === 'absent') {
        reply.code(409);
        return { error: `project ${id} is absent; provision it instead` };
      }
      if (!live && (project.state === 'cloning' || project.state === 'container_starting')) {
        reply.code(409);
        return { error: `project ${id} is already provisioning` };
      }
      let snapshot = await projectActivity(id);
      let names = body?.confirmation ? await serviceNames(id, snapshot) : [];
      if (body?.confirmation && activityToken(snapshot, names) !== body.confirmation)
        return changed();
      if (body?.overrideAttempt) {
        if (!(await provisioner.overrideSandboxUpdate?.(id, body.overrideAttempt)))
          return changed();
        snapshot = await projectActivity(id);
        names = await serviceNames(id, snapshot);
        if (body.confirmation && activityToken(snapshot, names) !== body.confirmation)
          return changed();
      }
      if (activeUpdate(id)) return changed();
      const confirmedServices = body?.confirmation
        ? activityToken(
            { observations: snapshot.observations.filter((o) => o.reason !== 'turn') },
            names,
          )
        : undefined;
      if (body?.cancelTurns === true) {
        const cancelled = new Set<string>();
        for (const observation of snapshot.observations) {
          if (observation.reason !== 'turn' || !observation.sessionId) continue;
          if (
            body.confirmation &&
            (!observation.turnIdentity ||
              conductor.activeTurnIdentity(observation.sessionId) !== observation.turnIdentity)
          )
            return changed();
          if (await conductor.cancelTurn(observation.sessionId))
            cancelled.add(observation.sessionId);
        }
        // Cancellation acknowledges the request before the runner releases its fence.
        // Allow the bounded stop watchdog to settle, then retain the full activity guard.
        const deadline = Date.now() + 9_000;
        do {
          snapshot = await projectActivity(id);
          if (
            !snapshot.observations.some(
              (observation) =>
                observation.reason === 'turn' &&
                observation.sessionId !== undefined &&
                cancelled.has(observation.sessionId),
            ) ||
            Date.now() >= deadline
          )
            break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        } while (Date.now() < deadline);
      }
      if (
        confirmedServices &&
        activityToken(
          { observations: snapshot.observations.filter((o) => o.reason !== 'turn') },
          await serviceNames(id, snapshot),
        ) !== confirmedServices
      )
        return changed();
      const activity = activityReasons(snapshot).filter(
        (reason) => !body?.interruptServices || !['dev_server', 'preview'].includes(reason),
      );
      if (activity.length > 0) {
        reply.code(409);
        const devServers =
          activity.includes('dev_server') && deps.eventStore.managedDevServers
            ? await runningDevServerNames(deps.eventStore.managedDevServers, id)
            : [];
        return {
          code: 'project_active',
          error: recreateRefusalMessage(projectLabel(project), activity, devServers),
        };
      }
      let updated: ProjectRecord;
      try {
        updated = await recreateContainer(project.id, {
          confirmWarnings: body?.confirmWarnings === true,
          forceRebuild: body?.forceRebuild === true,
          ...(confirmedServices
            ? {
                checkActivity: async () => {
                  const current = await projectActivity(id);
                  return (
                    activityToken(current, await serviceNames(id, current)) === confirmedServices
                  );
                },
              }
            : {}),
          ...(body?.interruptServices === true ? { interruptServices: true } : {}),
          initiator: { kind: 'user', userId: request.localUserId },
        });
        await afterProjectProvision(project.id);
      } catch (error) {
        if (error instanceof ProvisioningWarning) {
          reply.code(409);
          return { requiresConfirmation: true, warnings: error.warnings };
        }
        if (error instanceof ProvisioningError) {
          reply.code(409);
          return alreadyProvisioning(error)
            ? {
                code: 'already_rebuilding',
                error: `${projectLabel(project)} is already being rebuilt or recreated. The sandbox keeps running until it is done.`,
              }
            : { error: error.message };
        }
        // Logged with the project, so a failure stays diagnosable after the
        // container logs have rotated past it.
        request.log.error({ err: error, projectId: id }, 'project sandbox recreate failed');
        const failure = describeRecreateFailure(error, project);
        reply.code(failure.status);
        return failure.body;
      }
      return { project: updated };
    },
  });

  registerProjectReplacedRepositoryRoutes(app, {
    store: deps.eventStore,
    syncProjectCheckout: deps.provisioner?.syncProjectCheckout?.bind(deps.provisioner),
  });
  /** The "connect later" bridge for a project created without GitHub. The target
   *  must be an EXISTING repository the App installation can reach — Verity does
   *  not create repositories. The provisioner merges an existing default branch
   *  before its plain (non-forced) push. */
  /** The linked project, plus how its history reached GitHub — an empty target takes
   *  it directly, a target with history gets a branch and the pull request that
   *  carries it in, which the operator still has to merge. */
  type LinkGitHubResponse = { project: ProjectRecord } & LinkCloneToGitHubResult;
  registerProjectGitHubLinkRoute(app, {
    isAvailable: () => deps.provisioner?.linkCloneToGitHub !== undefined,
    link: async (request, reply, id, repository, connectionId) => {
      const provisioner = deps.provisioner!;
      const project = await deps.eventStore.getProject(id);
      if (project === undefined || project.hiddenAt !== null) {
        reply.code(404);
        return { error: `project ${id} not found` };
      }
      if (!isLocalProject(project)) {
        reply.code(409);
        return { error: 'this project is already backed by a GitHub repository' };
      }
      let parsedTarget = parseOwnerRepo(repository);
      if (connectionId) {
        const connection = await deps.eventStore.forgeConnections.get(connectionId);
        if (connection?.provider === 'forgejo')
          parsedTarget = parseForgejoRepository(repository, connection.baseUrl);
      }
      if (parsedTarget === undefined || parsedTarget.owner === LOCAL_PROJECT_OWNER) {
        reply.code(400);
        return { error: 'invalid repository' };
      }
      const target: {
        owner: string;
        repo: string;
        forgeConnectionId?: string | null;
        kind?: 'github' | 'forgejo';
      } = { ...parsedTarget };
      if (connectionId) {
        if (
          !request.localUserId ||
          !(await deps.eventStore.isActiveAdministrator(request.localUserId))
        )
          return reply.code(403).send({ error: 'administrator required' });
        const connection = await deps.eventStore.forgeConnections.get(connectionId);
        if (!connection) return reply.code(404).send({ error: 'connection not found' });
        if (connection.provider === 'github' && connection.id !== 'legacy-github')
          return reply
            .code(400)
            .send({ error: 'only the existing GitHub App connection is supported' });
        if (connection.provider === 'forgejo' && !deps.forgejoEnabled)
          return reply.code(503).send({ error: 'Forgejo sandbox integration unavailable' });
        target.forgeConnectionId = connection.id;
        target.kind = connection.provider;
      }
      // The repository may already back other projects: the reservation below
      // either adopts its installation placeholder or reserves another instance
      // of it, so this project stays separate from every existing one.
      const performLink = async (): Promise<LinkGitHubResponse | { error: string }> => {
        // Scoped to the TARGET repo, not the project's current (local) identity.
        let token: string | undefined;
        try {
          token = await deps.ghTokenMint?.(target);
        } catch (error) {
          // GitHub's refusal is the only evidence of WHY the repository is out of
          // reach; swallowing it left a generic 503 and nothing in the log.
          request.log.warn(
            { projectId: project.id, target: `${target.owner}/${target.repo}`, err: error },
            'verity: minting a GitHub token for the link target failed',
          );
          const failure = describeGitHubProjectTokenMintFailure(error, target);
          reply.code(failure.statusCode);
          return { error: failure.error };
        }
        if (token === undefined || token.length === 0) {
          reply.code(503);
          return { error: 'GitHub authentication is unavailable for this repository' };
        }
        const reserved = await deps.eventStore.reserveProjectIdentity(project.id, target);
        if (!reserved) {
          reply.code(409);
          return { error: `${target.owner}/${target.repo} is already registered as a project` };
        }
        // Publish first while the persisted project remains local. If the
        // process stops here, a retry can recognize the identical remote branch
        // and finish the DB transition; it never strands a false GitHub identity.
        let published: LinkCloneToGitHubResult;
        try {
          published = await provisioner.linkCloneToGitHub!(project, target, token);
        } catch (error) {
          // An ambiguous push may already have updated GitHub, so retain the
          // claim for this same project's idempotent retry. Every other error is
          // known to be pre-publication and releases the target immediately.
          if (!(error instanceof AmbiguousGitPushError)) {
            await deps.eventStore.releaseProjectIdentity(project.id, target);
          }
          if (error instanceof ProvisioningError) {
            // The message the operator sees names the STEP; git's own explanation
            // rides along as the cause and is the only thing that says WHY. It is
            // already redacted of the token, so log it rather than dropping it —
            // without it a rejected push is indistinguishable from a broken one.
            request.log.warn(
              {
                projectId: project.id,
                target: `${target.owner}/${target.repo}`,
                err: error.cause ?? error,
              },
              'verity: linking a project to GitHub failed',
            );
            reply.code(409);
            return {
              error:
                error.cause instanceof Error
                  ? `${error.message}: ${error.cause.message}${/signature|GH013|verified/i.test(error.cause.message) ? '. Configure a Git signing key and verified Git email; existing history is retained. If existing commits are unsigned, choose a target that accepts them or resolve the repository policy before retrying.' : ''}`
                  : error.message,
            };
          }
          throw error;
        }
        let linked: ProjectRecord | undefined;
        try {
          if (published.defaultBranch)
            await deps.eventStore.updateProjectSettings(project.id, {
              defaultBranch: published.defaultBranch,
            });
          linked = await deps.eventStore.linkProjectToGitHub(project.id, target);
        } catch (error) {
          // Publication is already externally visible. Retain the durable claim
          // for this project and turn every persistence failure into the same
          // idempotent recovery response; throwing a generic 500 here would hide
          // the fact that retrying safely completes the local transition.
          request.log.warn(
            { projectId: project.id, err: error },
            'GitHub publication succeeded but project finalization is pending',
          );
          reply.code(409);
          return {
            error: 'the repository was published but linking was not finalized; retry to finish',
          };
        }
        if (linked === undefined) {
          reply.code(409);
          return { error: 'this project is already being linked' };
        }
        // Best-effort: the clone and its worktrees are already correct, so a failed
        // recreate is a stale-sandbox problem the operator can Repair — not a reason
        // to report the link itself as failed.
        if (linked.state !== 'absent' && provisioner.recreateContainer) {
          try {
            await provisioner.recreateContainer(linked.id, {
              confirmWarnings: true,
              initiator: { kind: 'user', userId: request.localUserId },
            });
            await afterProjectProvision(linked.id);
          } catch (error) {
            app.log.warn(
              { projectId: linked.id, err: error },
              'verity: linked project to GitHub but recreating its sandbox failed',
            );
          }
        }
        return {
          project: (await deps.eventStore.getProject(linked.id)) ?? linked,
          // How the history reached GitHub. Absent for an empty target (it went
          // straight onto the default branch); otherwise the operator still has a
          // pull request to merge, and needs to be told so.
          ...(published.importBranch === undefined ? {} : { importBranch: published.importBranch }),
          ...(published.pullRequest === undefined ? {} : { pullRequest: published.pullRequest }),
          ...(published.pullRequestError === undefined
            ? {}
            : { pullRequestError: published.pullRequestError }),
        };
      };
      const localIdentityKey = `${project.owner}/${project.repo}`;
      if (localIdentityLinkReservations.has(localIdentityKey)) {
        reply.code(409);
        return { error: 'this project is already being linked' };
      }
      const reservation = Symbol(localIdentityKey);
      localIdentityLinkReservations.set(localIdentityKey, reservation);
      const targetKey = `${target.forgeConnectionId && target.forgeConnectionId !== 'legacy-github' ? `${target.forgeConnectionId}:` : ''}${target.owner}/${target.repo}`;
      if (githubTargetLinkReservations.has(targetKey)) {
        localIdentityLinkReservations.delete(localIdentityKey);
        reply.code(409);
        return { error: `${targetKey} is currently being linked` };
      }
      githubTargetLinkReservations.set(targetKey, reservation);
      try {
        // The barrier is installed before the second busy check and remains
        // through identity reservation, remote mutation, push, and recreate.
        // New turns wait; existing turns make the mutation fail cleanly.
        return provisioner.withProjectExclusiveMutation
          ? await provisioner.withProjectExclusiveMutation(id, performLink)
          : await performLink();
      } catch (error) {
        if (error instanceof ProvisioningError) {
          reply.code(409);
          return { error: `${error.message} — cancel it or wait, then link` };
        }
        throw error;
      } finally {
        if (localIdentityLinkReservations.get(localIdentityKey) === reservation) {
          localIdentityLinkReservations.delete(localIdentityKey);
        }
        if (githubTargetLinkReservations.get(targetKey) === reservation) {
          githubTargetLinkReservations.delete(targetKey);
        }
      }
    },
  });

  app.post('/projects/:id/disconnect-github', async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const project = await deps.eventStore.getProject(id);
    if (!project || project.hiddenAt !== null)
      return reply.code(404).send({ error: 'Project not found' });
    if (!['github', 'local'].includes(project.kind ?? 'github'))
      return reply.code(409).send({ error: 'Only GitHub projects can be disconnected.' });
    const provisioner = deps.provisioner;
    if (!provisioner?.disconnectGitHub || !provisioner.withProjectExclusiveMutation)
      return reply.code(503).send({ error: 'GitHub disconnection is unavailable.' });
    try {
      const local = await provisioner.withProjectExclusiveMutation(id, () =>
        provisioner.disconnectGitHub!(project),
      );
      await afterProjectProvision(local.id);
      return { project: local };
    } catch (error) {
      if (error instanceof ProvisioningError) return reply.code(409).send({ error: error.message });
      request.log.warn({ err: error, projectId: id }, 'GitHub disconnection failed');
      return reply.code(409).send({
        error:
          'Could not disconnect GitHub. Local files and history were retained; retry or repair the Sandbox.',
      });
    }
  });

  return { advancedModeEnabled, ensureVerityControlProject };
}
