import type { FastifyInstance } from 'fastify';
import { ensureControlPlaneProject } from './control-plane-project.js';
import type { ServerContext } from './server-context.js';
import { veritySettingsStore } from './server-support.js';
import { isVerityControlSession } from './verity-control-session-route.js';

/**
 * Every session belongs to a project; the one exception is Verity Control
 * outside advanced mode. Sessions created before that rule may still lack a
 * project, and each one keeps every device that lists it watching the whole
 * session list, since no project topic covers it.
 *
 * In advanced mode, where Verity Control is a project of its own, startup
 * gives every session without a project to it: they ran on the instance, as
 * Verity Control does. Outside advanced mode that project is hidden, so they
 * are only counted. Both counts go to the log and the diagnostic report.
 * Nothing is deleted; deleting a conversation is the administrator's decision.
 */
export function installSessionProjectAudit(
  app: FastifyInstance,
  ctx: Pick<ServerContext, 'deps' | 'monitor' | 'resources'>,
): void {
  const { eventStore } = ctx.deps;
  const audit = async (): Promise<void> => {
    try {
      let projectless = (await eventStore.listSessions()).filter(
        (session) => session.projectId === null,
      );
      const advanced =
        (await veritySettingsStore(eventStore).getVeritySettingsRaw())?.advancedModeEnabled ===
        true;
      if (advanced) {
        // Only touches the project when there is something to move.
        const adopted =
          projectless.length === 0
            ? []
            : await eventStore.sessionMoves.adoptIntoProject(
                projectless.map((session) => session.sessionId),
                (await ensureControlPlaneProject(eventStore)).id,
              );
        ctx.monitor.noteSessionsAdoptedIntoControl(adopted.length);
        if (adopted.length > 0) {
          app.log.info(
            { sessionsAdoptedIntoControl: adopted.length },
            'sessions without a project moved to Verity Control',
          );
          ctx.resources.invalidate('/sessions');
          const moved = new Set(adopted);
          projectless = projectless.filter((session) => !moved.has(session.sessionId));
        }
      }
      const count = projectless.filter((session) => !isVerityControlSession(session)).length;
      ctx.monitor.noteSessionsWithoutProject(count);
      if (count > 0)
        app.log.warn(
          { sessionsWithoutProject: count },
          'sessions without a project found; delete them in the app',
        );
    } catch (err) {
      // A report and a one-time repair, not a precondition: serving goes on.
      app.log.warn({ err }, 'could not audit sessions without a project');
    }
  };
  // In the background: a slow store must not hold up the server's start.
  app.addHook('onReady', (done) => {
    void audit();
    done();
  });
}
