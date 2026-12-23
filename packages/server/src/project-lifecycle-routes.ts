import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ProjectRecord } from '@verity/store';
import { z } from 'zod';

const projectParams = z.object({ id: z.string().min(1) });
const deprovisionQuery = z.object({
  purge: z
    .enum(['true', 'false'])
    .optional()
    .transform((value) => value === 'true'),
});

type ErrorResponse = { error: string; status?: 'sealed' };
type DeleteOutcome = {
  code: number;
  body: { projectId: string } | { error: string };
};
type DeprovisionOutcome =
  { code: 200; project: ProjectRecord } | { code: 404 | 409 | 503; error: string };
type RepairOutcome =
  | { code: 200 | 202; project: ProjectRecord }
  | {
      code: 404 | 409;
      error: string;
      status?: never;
      requiresConfirmation?: never;
      warnings?: never;
    }
  | { code: 503; error: string; status?: 'sealed' }
  | { code: 409; requiresConfirmation: true; warnings: string[] };
type SleepWakeOutcome = { code: 200; project: object } | { code: 404 | 409 | 503; error: string };

export interface ProjectLifecycleRouteDeps {
  deleteProject: (request: FastifyRequest, projectId: string) => Promise<DeleteOutcome>;
  deprovision: (
    request: FastifyRequest,
    projectId: string,
    purge: boolean,
  ) => Promise<DeprovisionOutcome>;
  repair: (
    request: FastifyRequest,
    projectId: string,
    confirmWarnings: boolean,
  ) => Promise<RepairOutcome>;
  sleep: (request: FastifyRequest, projectId: string) => Promise<SleepWakeOutcome>;
  wake: (request: FastifyRequest, projectId: string) => Promise<SleepWakeOutcome>;
}

/** Registers destructive and restorative project lifecycle routes. */
export function registerProjectLifecycleRoutes(
  app: FastifyInstance,
  deps: ProjectLifecycleRouteDeps,
): void {
  app.delete(
    '/projects/:id',
    async (request, reply): Promise<{ projectId: string } | { error: string }> => {
      const { id } = projectParams.parse(request.params);
      const outcome = await deps.deleteProject(request, id);
      reply.code(outcome.code);
      return outcome.body;
    },
  );

  app.post(
    '/projects/:id/deprovision',
    async (request, reply): Promise<{ project: ProjectRecord } | { error: string }> => {
      const { id } = projectParams.parse(request.params);
      const { purge } = deprovisionQuery.parse(request.query);
      const outcome = await deps.deprovision(request, id, purge);
      reply.code(outcome.code);
      return 'project' in outcome ? { project: outcome.project } : { error: outcome.error };
    },
  );

  app.post(
    '/projects/:id/repair',
    async (
      request,
      reply,
    ): Promise<
      | { project: ProjectRecord }
      | ErrorResponse
      | { requiresConfirmation: true; warnings: string[] }
    > => {
      const { id } = projectParams.parse(request.params);
      const confirmWarnings =
        (request.body as { confirmWarnings?: boolean } | undefined)?.confirmWarnings === true;
      const outcome = await deps.repair(request, id, confirmWarnings);
      reply.code(outcome.code);
      if ('project' in outcome) return { project: outcome.project };
      if ('requiresConfirmation' in outcome && outcome.requiresConfirmation === true) {
        return { requiresConfirmation: true, warnings: outcome.warnings };
      }
      return {
        error: outcome.error,
        ...(outcome.status === undefined ? {} : { status: outcome.status }),
      };
    },
  );

  const sleepWakeHandler =
    (run: ProjectLifecycleRouteDeps['sleep']) =>
    async (
      request: FastifyRequest,
      reply: FastifyReply,
    ): Promise<{ project: object } | ErrorResponse> => {
      const { id } = projectParams.parse(request.params);
      const outcome = await run(request, id);
      reply.code(outcome.code);
      return 'project' in outcome ? { project: outcome.project } : { error: outcome.error };
    };

  // Keep these paths literal: route-scopes.test.ts statically discovers every
  // registration so a new route cannot silently miss its authorization scope.
  app.post('/projects/:id/sleep', sleepWakeHandler(deps.sleep));
  app.post('/projects/:id/wake', sleepWakeHandler(deps.wake));
}
