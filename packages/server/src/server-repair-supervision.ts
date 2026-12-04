import { registerQASettingsRoutes, registerRepairRoutes } from './repair-routes.js';
import { registerProjectQAChatRoute, registerProjectQARoutes } from './project-qa-routes.js';
import { registerQARepairNowRoute } from './qa-repair-now-route.js';
import { worktreeExists } from '@verity/session';
import { type FastifyInstance } from 'fastify';
import { createQACoordinator } from './qa-coordinator.js';
import { QA_REVIEW_INTERVAL_MS } from './qa-case-stage.js';
import { createRepairSupervisor } from './repair-supervisor.js';
import { pushQABrake, pushQAStopped } from './project-qa-push.js';
import { type ServerContext } from './server-context.js';
import type { createServerSessionOverview } from './server-session-overview.js';
import type { SpawnSession } from './session-create-route.js';
import type { PrRepairTurns } from './server-pr-repair.js';

type SessionOverview = ReturnType<typeof createServerSessionOverview>;

/** QA is switched on in the system settings by an administrator who still is one. */
export async function qaSwitchedOn(store: ServerContext['deps']['eventStore']): Promise<boolean> {
  const state = await store.repairs.qa();
  return state.enabled && !!state.sponsor && (await store.isActiveAdministrator(state.sponsor));
}

/** Closures `buildServer` still owns that repair supervision depends on. */
export interface RepairSupervisionWiring {
  canExecuteAs: (userId: string | null | undefined, projectId: string | null) => Promise<boolean>;
  sessionPrStatus: SessionOverview['sessionPrStatus'];
  branchesForSession: SessionOverview['branchesForSession'];
  spawn: SpawnSession;
  repairTerminated: PrRepairTurns['repairTerminated'];
  preparingRepairDispatches: PrRepairTurns['preparingRepairDispatches'];
}

/**
 * QA repair supervision: the supervisor that assigns CI failures found by
 * repair discovery to sessions, and the QA coordinator that reviews them.
 * Does nothing unless the deployment provides repair discovery.
 */
export function installRepairSupervision(
  app: FastifyInstance,
  ctx: ServerContext,
  wiring: RepairSupervisionWiring,
): void {
  const { deps, conductor, lifecycle, liveHub, resources } = ctx;
  const {
    canExecuteAs,
    sessionPrStatus,
    branchesForSession,
    repairTerminated,
    preparingRepairDispatches,
  } = wiring;
  if (deps.repairDiscovery) {
    const qaEnabled = () => qaSwitchedOn(deps.eventStore);
    const preparingDispatches = preparingRepairDispatches;
    const supervisor = createRepairSupervisor({
      preparingDispatches,
      enabled: qaEnabled,
      coordinate: true,
      store: deps.eventStore,
      discover: deps.repairDiscovery,
      ...(deps.deferBackgroundForgeReads ? { deferred: deps.deferBackgroundForgeReads } : {}),
      ...(deps.repairPullRequest ? { pullRequest: deps.repairPullRequest } : {}),
      changed: (projectId) => {
        resources.invalidate(`/projects/${encodeURIComponent(projectId)}/repairs`);
        // Also refreshes the project list and page it is shown on.
        resources.invalidate(`/projects/${encodeURIComponent(projectId)}/qa`);
        void deps.eventStore.repairs
          .incidents(projectId)
          .then((incidents) => {
            for (const incident of incidents)
              if (incident.last_session_id)
                liveHub.notify({
                  sessionId: incident.last_session_id,
                  projectId,
                  topics: ['status'],
                });
          })
          .catch(() => undefined);
      },
      stopped: (projectId, issues) => {
        // Home's QA items come from the project list: refresh it, and the
        // project's page, before the push lands.
        resources.invalidate(`/projects/${encodeURIComponent(projectId)}/qa`);
        void pushQAStopped(deps.eventStore, ctx.pushSender, projectId, issues).catch(
          (error: unknown) => app.log.warn({ error }, 'QA push failed'),
        );
      },
      braked: () => {
        void pushQABrake(deps.eventStore, ctx.pushSender).catch((error: unknown) =>
          app.log.warn({ error }, 'QA push failed'),
        );
      },
      authorized: (userId, projectId) => canExecuteAs(userId, projectId),
      busy: (id) => conductor.isBusy(id),
      result: async (sessionId) => {
        const session = await deps.eventStore.getSession(sessionId);
        return session ? sessionPrStatus(session) : null;
      },
      target: async (projectId, branch, resource) => {
        let match: string | undefined;
        for (const session of await deps.eventStore.listSessions()) {
          if (session.projectId !== projectId || !(await worktreeExists(session.worktree)))
            continue;
          const branches = await branchesForSession(session);
          if (!branches || (await branches.current(session.worktree)) !== branch) continue;
          await deps.eventStore.repairs.registerSessionOrigin(
            projectId,
            resource,
            session.sessionId,
          );
          if (
            match ||
            conductor.isBusy(session.sessionId) ||
            session.planning === 'active' ||
            (await branches.isDirty(session.worktree))
          )
            return { blocked: true };
          match = session.sessionId;
        }
        return match ? { blocked: true } : { blocked: false };
      },
      terminated: repairTerminated,
      spawn: async (projectId, sessionId, name) => {
        if (await deps.eventStore.getSession(sessionId)) return;
        const result = await wiring.spawn({ projectId, sessionId, name }, app.log);
        if (result.statusCode >= 300) throw new Error('Repair session could not be created');
      },
      dispatch: async (sessionId, prompt, dispatchId, validate, sponsorUserId, projectId) => {
        if ((await deps.eventStore.repairs.dispatchReceipt(dispatchId))?.state === 'admitted')
          return true;
        const result = await conductor.dispatchTurnWhenIdle(
          sessionId,
          prompt,
          {},
          {
            displayPrompt: 'QA: investigate assigned CI failure',
            durableDispatchId: dispatchId,
            initiatedBy: { userId: sponsorUserId },
            validateSession: async (session) => {
              if (session.projectId !== projectId || !(await validate())) return false;
              const mandate = await deps.eventStore.repairs.mandate(session.projectId);
              return (
                mandate?.mode === 'automatic' &&
                (await canExecuteAs(mandate.sponsor_user_id, session.projectId))
              );
            },
          },
        );
        return result.accepted;
      },
    });
    // Each coding project's QA works in a session of that project.
    const ensureQASession = async (projectId: string, id: string) => {
      if (await deps.eventStore.getSession(id)) return;
      const result = await wiring.spawn({ projectId, sessionId: id, name: 'QA' }, app.log);
      if (result.statusCode >= 300) throw new Error('QA session could not be created');
    };
    registerProjectQAChatRoute(app, deps.eventStore, ensureQASession);
    const qa = createQACoordinator({
      preparingDispatches,
      store: deps.eventStore,
      authorized: canExecuteAs,
      administrator: (userId) => deps.eventStore.isActiveAdministrator(userId),
      busy: (id) => conductor.isBusy(id),
      ensureSession: ensureQASession,
      dispatch: async (id, prompt, validate, sponsor, dispatchId) => {
        const result = await conductor.dispatchTurnWhenIdle(
          id,
          prompt,
          { timeoutMs: 180_000 },
          {
            displayPrompt: 'QA: review changes in this project',
            durableDispatchId: dispatchId,
            initiatedBy: { userId: sponsor },
            validateSession: validate,
          },
        );
        return result.accepted;
      },
      delegate: supervisor.delegate,
    });
    registerQARepairNowRoute(app, {
      store: deps.eventStore,
      sponsorAllowed: (userId, projectId) => canExecuteAs(userId, projectId),
      delegate: supervisor.delegate,
      changed: (projectId) => resources.invalidate(`/projects/${encodeURIComponent(projectId)}/qa`),
      log: (error) => app.log.warn({ error }, 'QA repair now failed to start'),
    });
    lifecycle.every(
      // The QA page names the next review time from the same interval.
      QA_REVIEW_INTERVAL_MS,
      () => {
        void supervisor
          .sweep()
          .then(() => qa.tick())
          .catch((error) => app.log.warn({ error }, 'repair supervision failed'));
      },
      { startWhenReady: true },
    );
    lifecycle.onClose(async () => {
      await qa.stop();
      await supervisor.stop();
    });
  }
}

export function installRepairRoutes(
  app: FastifyInstance,
  ctx: ServerContext,
  wiring: Pick<RepairSupervisionWiring, 'canExecuteAs'>,
): void {
  registerRepairRoutes(app, ctx.deps.eventStore);
  registerProjectQARoutes(
    app,
    ctx.deps.eventStore,
    (projectId) => {
      ctx.resources.invalidate(`/projects/${encodeURIComponent(projectId)}/qa`);
    },
    // The same check the supervisor makes before it repairs.
    (userId, projectId) => wiring.canExecuteAs(userId, projectId),
  );
  registerQASettingsRoutes(app, ctx.deps.eventStore, (id) => ctx.conductor.cancelTurn(id));
}
