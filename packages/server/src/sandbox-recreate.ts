import type { PendingSandboxUpdateRecord, ProjectRecord } from '@verity/store';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  PendingSandboxUpdates,
  registerPendingSandboxUpdates,
  type PendingUpdateOutcome,
} from './pending-sandbox-updates.js';
import {
  activityReasons,
  recreateRefusalMessage,
  type ProjectActivitySnapshot,
} from './project-idle-sleep.js';
import {
  alreadyProvisioning,
  describeRecreateFailure,
  projectLabel,
  runningDevServerNames,
} from './project-recreate-errors.js';
import { parseRecreateContainerBody } from './project-verity-control-routes.js';
import { ProvisioningError, ProvisioningWarning } from './provisioner.js';
import {
  consentTo,
  observesDevServer,
  withinConsent,
  type UpdateConsent,
} from './sandbox-update-activity.js';
import { activityToken, REBUILD_OVERTAKEN } from './sandbox-lifecycle.js';
import type { ServerContext } from './server-context.js';

/** Enough for any project; the refusal text itself names only a few. */
const CONSENT_SERVICE_LIMIT = 200;

type RecreateRequest = Pick<
  PendingSandboxUpdateRecord,
  'userId' | 'forceRebuild' | 'confirmWarnings' | 'interruptServices'
>;

/** The provisioner's own last-moment refusals: something runs, or might. */
const refusedForActivity = (error: unknown): boolean =>
  error instanceof ProvisioningError &&
  /\b(is busy; automatic repair deferred|Project activity changed|could not be confirmed idle)\b/u.test(
    error.message,
  );

export interface SandboxRecreate {
  activeUpdate: (
    projectId: string,
  ) => import('./sandbox-update-progress.js').SandboxUpdateProgress | undefined;
  /** Every dev server an update would restart, verified this moment or not. */
  serviceNames: (projectId: string, snapshot: ProjectActivitySnapshot) => Promise<string[]>;
  cancelPending: (projectId: string) => Promise<void>;
  recreate: (request: FastifyRequest, reply: FastifyReply, id: string) => Promise<unknown>;
}

/**
 * Replacing a project's sandbox because a person asked for it: what they agreed
 * to interrupt, the refusals that name what is in the way, and the wait while
 * activity cannot be verified.
 */
export function createSandboxRecreate(
  app: FastifyInstance,
  ctx: Pick<ServerContext, 'deps' | 'conductor' | 'lifecycle' | 'projectsBeingDeleted'>,
  wiring: {
    projectActivity: (projectId: string) => Promise<ProjectActivitySnapshot>;
    afterProjectProvision: (projectId: string) => Promise<void>;
  },
): SandboxRecreate {
  const { deps, conductor, lifecycle } = ctx;
  const { projectActivity, afterProjectProvision } = wiring;
  const activeUpdate: SandboxRecreate['activeUpdate'] = (id) =>
    deps.provisioner?.sandboxUpdateProgress?.().get(id);
  const serviceNames: SandboxRecreate['serviceNames'] = async (id, snapshot) =>
    observesDevServer(snapshot) && deps.eventStore.managedDevServers
      ? runningDevServerNames(deps.eventStore.managedDevServers, id, CONSENT_SERVICE_LIMIT)
      : [];

  /** What refuses the update now, apart from activity it may interrupt. */
  const blockersOf = (snapshot: ProjectActivitySnapshot, request: RecreateRequest) =>
    activityReasons(snapshot).filter(
      (reason) => !request.interruptServices || !['dev_server', 'preview'].includes(reason),
    );

  const replaceSandbox = async (
    id: string,
    request: RecreateRequest,
    consent: UpdateConsent | undefined,
  ): Promise<ProjectRecord> => {
    const updated = await deps.provisioner!.recreateContainer!(id, {
      confirmWarnings: request.confirmWarnings,
      forceRebuild: request.forceRebuild,
      ...(consent
        ? {
            checkActivity: async () => {
              const current = await projectActivity(id);
              // Unverified activity is not agreed to either: refuse, then wait for it.
              return (
                blockersOf(current, request).length === 0 &&
                withinConsent(current, await serviceNames(id, current), consent)
              );
            },
          }
        : {}),
      ...(request.interruptServices ? { interruptServices: true } : {}),
      initiator: { kind: 'user', userId: request.userId ?? null },
    });
    await afterProjectProvision(id);
    return updated;
  };

  /** One attempt of a waiting update. It never widens what the person agreed to. */
  const runPending = async (
    id: string,
    request: PendingSandboxUpdateRecord,
    begin: () => Promise<boolean>,
  ): Promise<PendingUpdateOutcome> => {
    const finished = { state: 'finished' } as const;
    // An update that ran or waits by itself answers a request for an update. It
    // does not answer one for a rebuild, which must not disappear unanswered.
    const overtaken: PendingUpdateOutcome = request.forceRebuild
      ? { state: 'failed', error: REBUILD_OVERTAKEN }
      : finished;
    // Teardown leaves the project visible and `failed` for a while.
    if (ctx.projectsBeingDeleted.has(id)) return finished;
    const project = await deps.eventStore.getProject(id);
    if (!project || project.hiddenAt !== null || project.state === 'absent') return finished;
    // Starting, during another update's switch, or asleep.
    if (!['active', 'failed'].includes(project.state)) return overtaken;
    if (activeUpdate(id)) return overtaken;
    // The right to update is checked when it happens, not only when it was asked.
    if (request.userId && !(await deps.eventStore.isActiveAdministrator(request.userId)))
      return finished;
    const snapshot = await projectActivity(id);
    const blockers = blockersOf(snapshot, request);
    // Something confirmed is in the way: the page names it and offers the choice.
    if (
      blockers.some((reason) => reason !== 'unknown') ||
      !withinConsent(snapshot, await serviceNames(id, snapshot), request.consent)
    )
      return overtaken;
    if (blockers.length > 0) return { state: 'unconfirmed' };
    // Verity may have updated the sandbox by itself since the last check. Doing it
    // again would restart everything for nothing; a rebuild was asked for as such.
    if (
      !request.forceRebuild &&
      (await deps.sandboxUpdates?.status(project, { fresh: true }).catch(() => undefined))
        ?.state === 'current'
    )
      return finished;
    if (!(await begin()) || ctx.projectsBeingDeleted.has(id)) return finished;
    try {
      await replaceSandbox(id, request, request.consent);
      return finished;
    } catch (error) {
      // A rebuild already built its image from scratch; trying again would build it
      // again on every check. It ends visibly and is retried by choice.
      if (refusedForActivity(error))
        return request.forceRebuild ? overtaken : { state: 'unconfirmed' };
      // Nobody has seen these yet, so they are shown instead of accepted.
      if (error instanceof ProvisioningWarning)
        return { state: 'failed', error: error.warnings.join(' ') };
      if (error instanceof ProvisioningError && alreadyProvisioning(error)) return overtaken;
      app.log.error({ err: error, projectId: id }, 'project sandbox update failed after waiting');
      return { state: 'failed', error: describeRecreateFailure(error, project).body.error };
    }
  };

  const pending = new PendingSandboxUpdates({
    store: deps.eventStore.sandboxUpdateState?.pending,
    run: runPending,
    onError: (projectId, error) =>
      app.log.warn({ err: error, projectId }, 'verity: waiting sandbox update'),
  });
  if (deps.provisioner?.recreateContainer) {
    registerPendingSandboxUpdates(deps.provisioner, pending);
    void pending.restore();
  }
  lifecycle.onClose(() => pending.close());

  const recreate: SandboxRecreate['recreate'] = async (request, reply, id) => {
    const provisioner = deps.provisioner!;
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
    let names = await serviceNames(id, snapshot);
    if (body?.confirmation && activityToken(snapshot, names) !== body.confirmation)
      return changed();
    if (body?.overrideAttempt) {
      if (!(await provisioner.overrideSandboxUpdate?.(id, body.overrideAttempt))) return changed();
      snapshot = await projectActivity(id);
      names = await serviceNames(id, snapshot);
      if (body.confirmation && activityToken(snapshot, names) !== body.confirmation)
        return changed();
    }
    if (activeUpdate(id)) return changed();
    const consent = consentTo(snapshot, names);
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
        if (await conductor.cancelTurn(observation.sessionId)) cancelled.add(observation.sessionId);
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
    const wanted: RecreateRequest = {
      ...(request.localUserId ? { userId: request.localUserId } : {}),
      forceRebuild: body?.forceRebuild === true,
      confirmWarnings: body?.confirmWarnings === true,
      interruptServices: body?.interruptServices === true,
    };
    const blockers = blockersOf(snapshot, wanted);
    const mayWait = body?.waitForActivity === true;
    if (blockers.some((reason) => reason !== 'unknown') || (blockers.length > 0 && !mayWait)) {
      reply.code(409);
      return {
        code: 'project_active',
        error: recreateRefusalMessage(
          projectLabel(project),
          blockers,
          blockers.includes('dev_server') && deps.eventStore.managedDevServers
            ? await runningDevServerNames(deps.eventStore.managedDevServers, id)
            : [],
        ),
      };
    }
    if (body?.confirmation && !withinConsent(snapshot, await serviceNames(id, snapshot), consent))
      return changed();
    /** Keep the request and check again, instead of handing the wait to the person. */
    const wait = async () => {
      await pending.add(id, { ...wanted, consent });
      return { project, waiting: true };
    };
    if (blockers.length > 0) return wait();
    // This attempt replaces whatever an earlier request was still waiting for.
    await pending.cancel(id);
    try {
      return {
        project: await replaceSandbox(id, wanted, body?.confirmation ? consent : undefined),
      };
    } catch (error) {
      if (error instanceof ProvisioningWarning) {
        reply.code(409);
        return { requiresConfirmation: true, warnings: error.warnings };
      }
      if (refusedForActivity(error)) {
        const current = await projectActivity(id);
        // Only what cannot be verified is worth waiting for; anything confirmed
        // that was not agreed to needs the person again.
        if (
          mayWait &&
          !wanted.forceRebuild &&
          blockersOf(current, wanted).every((reason) => reason === 'unknown') &&
          withinConsent(current, await serviceNames(id, current), consent)
        )
          return wait();
        return changed();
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
  };

  return {
    activeUpdate,
    serviceNames,
    cancelPending: (projectId) => pending.cancel(projectId),
    recreate,
  };
}
