import type { FastifyInstance } from 'fastify';
import type { ServerContext } from './server-context.js';
import { isVerityControlSession } from './verity-control-session-route.js';

/**
 * Every session belongs to a project; the one exception is Verity Control
 * outside advanced mode. Sessions created before that rule may still lack a
 * project. They are left as they are — deleting a conversation is the
 * administrator's decision — and counted once at startup, in the log and in
 * the diagnostic report, so they can be found and deleted by hand.
 */
export function installSessionProjectAudit(
  app: FastifyInstance,
  ctx: Pick<ServerContext, 'deps' | 'monitor'>,
): void {
  // In the background: a count is a report, not a precondition for serving.
  const countSessionsWithoutProject = async (): Promise<void> => {
    try {
      const sessions = await ctx.deps.eventStore.listSessions();
      const count = sessions.filter(
        (session) => session.projectId === null && !isVerityControlSession(session),
      ).length;
      ctx.monitor.noteSessionsWithoutProject(count);
      if (count > 0)
        app.log.warn(
          { sessionsWithoutProject: count },
          'sessions without a project found; delete them in the app',
        );
    } catch (err) {
      // A count is a report, not a precondition: startup goes on without it.
      app.log.warn({ err }, 'could not count sessions without a project');
    }
  };
  app.addHook('onReady', (done) => {
    void countSessionsWithoutProject();
    done();
  });
}
