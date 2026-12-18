import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { FileWriteError } from './session-file-write.js';
import { WikiConflictError, type WikiConflicts } from './wiki-conflicts.js';
import { WikiProposalError, type WikiProposals } from './wiki-proposals.js';

const projectParams = z.object({ id: z.string().min(1).max(128) });
const proposalParams = projectParams.extend({ proposalId: z.string().uuid() });
export interface WikiMaintenanceStatus {
  lastRunAt: string | null;
  /** Occasions not yet handled by a run. */
  open: number;
  waitingReason: string | null;
  waitingSince: string | null;
}

const conflictParams = projectParams.extend({ conflictId: z.string().regex(/^[0-9a-f]{24}$/u) });
/** `version` is the page version the person saw; null when the page was absent. */
const resolveBody = z
  .object({ keep: z.enum(['current', 'proposed']), version: z.string().max(200).nullable() })
  .strict();
/** Omitted paths decide every pending change of the proposal. */
const decideBody = z
  .object({ paths: z.array(z.string().min(1).max(512)).min(1).max(20).optional() })
  .strict()
  .default({});

/**
 * Review of proposed Wiki changes. Reading follows the Wiki's read access;
 * applying and rejecting follow its edit access (see paired-route-policy).
 */
export function registerWikiProposalRoutes(
  app: FastifyInstance,
  proposals: WikiProposals,
  /** A deleted (hidden) project has no Wiki to review; applying must not recreate its folder. */
  projectActive: (projectId: string) => Promise<boolean>,
  extras: {
    conflicts?: WikiConflicts | undefined;
    /** How the project's Wiki maintenance is doing, for the Wiki's To review. */
    maintenance?: ((projectId: string) => Promise<WikiMaintenanceStatus>) | undefined;
  } = {},
): void {
  const { conflicts, maintenance } = extras;
  void app.register((instance, _options, done) => {
    instance.setErrorHandler((error, _request, reply) => {
      if (error instanceof z.ZodError) return reply.code(400).send({ error: 'invalid request' });
      if (
        error instanceof WikiProposalError ||
        error instanceof WikiConflictError ||
        error instanceof FileWriteError
      )
        return reply.code(error.status).send({ error: error.message });
      return reply.send(error);
    });
    instance.addHook('preHandler', async (request, reply) => {
      const { id } = projectParams.parse(request.params);
      if (!(await projectActive(id))) return reply.code(404).send({ error: 'project not found' });
    });
    instance.get('/projects/:id/knowledge/proposals', async (request) => {
      const { id } = projectParams.parse(request.params);
      return { proposals: await proposals.listOpen(id) };
    });
    instance.get('/projects/:id/knowledge/proposals/:proposalId', async (request) => {
      const { id, proposalId } = proposalParams.parse(request.params);
      return proposals.get(id, proposalId);
    });
    instance.post('/projects/:id/knowledge/proposals/:proposalId/apply', async (request) => {
      const { id, proposalId } = proposalParams.parse(request.params);
      const { paths } = decideBody.parse(request.body ?? {});
      return proposals.apply(id, proposalId, paths);
    });
    instance.post('/projects/:id/knowledge/proposals/:proposalId/reject', async (request) => {
      const { id, proposalId } = proposalParams.parse(request.params);
      const { paths } = decideBody.parse(request.body ?? {});
      return proposals.reject(id, proposalId, paths);
    });
    if (maintenance)
      instance.get('/projects/:id/knowledge/maintenance', async (request) => {
        const { id } = projectParams.parse(request.params);
        return maintenance(id);
      });
    // Edit conflicts are read like the Wiki and resolved like an edit of it.
    if (conflicts) {
      instance.get('/projects/:id/knowledge/conflicts/:conflictId', async (request) => {
        const { id, conflictId } = conflictParams.parse(request.params);
        return conflicts.get(id, conflictId);
      });
      instance.post(
        '/projects/:id/knowledge/conflicts/:conflictId/resolve',
        async (request, reply) => {
          const { id, conflictId } = conflictParams.parse(request.params);
          const { keep, version } = resolveBody.parse(request.body ?? {});
          await conflicts.resolve(id, conflictId, keep, version);
          return reply.code(204).send();
        },
      );
    }
    done();
  });
}
