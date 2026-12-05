import type { FastifyInstance } from 'fastify';
import type { EventStore } from '@verity/store';
import { z } from 'zod';

import type {
  BrokeredToolApprovalRecord,
  BrokeredToolApprovalStore,
} from './brokered-tool-approval-store.js';
import {
  tryParseBrokeredDopplerBinding,
  type BrokeredDopplerBinding,
} from './brokered-doppler-binding.js';

const sessionParams = z.object({ id: z.string().min(1) });
const approvalParams = sessionParams.extend({ approvalId: z.uuid() });

/** History exposes only receipt metadata. Reopening requests consent; it does not grant it. */
export function registerSecretApprovalRoutes(
  app: FastifyInstance,
  deps: {
    approvals: BrokeredToolApprovalStore;
    store: Pick<EventStore, 'getSession'>;
    permitted: (userId: string | undefined, projectId: string) => Promise<boolean>;
    mayRequestSources?: (
      userId: string | undefined,
      projectId: string,
      snapshot: BrokeredDopplerBinding,
    ) => Promise<boolean>;
    refresh: (sessionId: string) => Promise<void>;
    isCurrent: (record: BrokeredToolApprovalRecord) => Promise<boolean>;
    historyMatcher?: () => (record: BrokeredToolApprovalRecord) => Promise<boolean>;
  },
): void {
  app.get('/sessions/:id/secret-approvals', async (request, reply) => {
    const { id } = sessionParams.parse(request.params);
    const session = await deps.store.getSession(id);
    if (!session) return reply.code(404).send({ error: 'Session not found.' });
    const requests = [];
    const isCurrent = deps.historyMatcher?.() ?? deps.isCurrent;
    for (const record of await deps.approvals.listReopenable(id)) {
      if (session.projectId !== null && session.projectId !== record.projectId) continue;
      if (!(await isCurrent(record))) continue;
      requests.push({
        id: record.id,
        toolName: record.toolName,
        status: record.status === 'denied' ? 'denied' : 'expired',
        createdAt: record.createdAt,
        decidedAt: record.decidedAt,
      });
    }
    return { requests };
  });
  app.post('/sessions/:id/secret-approvals/:approvalId/reopen', async (request, reply) => {
    const { id, approvalId } = approvalParams.parse(request.params);
    const record = await deps.approvals.get(approvalId, id);
    const session = await deps.store.getSession(id);
    if (
      !record ||
      !session ||
      (session.projectId !== null && session.projectId !== record.projectId)
    )
      return reply.code(404).send({ error: 'Approval not found.' });
    const userId = request.localUserId ?? undefined;
    if (!(await deps.permitted(userId, record.projectId)))
      return reply.code(403).send({ error: 'Project execution permission is required.' });
    if (record.status === 'pending')
      return reply.code(409).send({ error: 'This approval is still pending.' });
    const snapshot = tryParseBrokeredDopplerBinding(record.authorizationSnapshot);
    if (!snapshot)
      return reply
        .code(409)
        .send({ error: 'This approval is obsolete. Submit the secret request again.' });
    // Reopening retires the old outcome, so give recovery a chance to record it first.
    await deps.refresh(id);
    const unrecorded = await deps.approvals.listUnrecordedDecisions(id);
    if (unrecorded.some((decision) => decision.id === approvalId))
      return reply
        .code(503)
        .send({ error: 'Could not save the previous decision yet. Try again.' });
    if (!(await deps.isCurrent(record))) {
      const source = snapshot.bindings.some((binding) => 'storage' in binding)
        ? 'Secret'
        : 'Doppler';
      return reply
        .code(409)
        .send({ error: `${source} access changed. Submit the secret request again.` });
    }
    if (
      deps.mayRequestSources &&
      !(await deps.mayRequestSources(userId, record.projectId, snapshot))
    )
      return reply
        .code(403)
        .send({ error: 'You do not have permission to request these secrets.' });
    const reopened = await deps.approvals.reopen(approvalId, id);
    if (!reopened)
      return reply
        .code(409)
        .send({ error: 'Only denied or expired approvals can be requested again.' });
    await deps.refresh(id);
    return { requested: true, approvalId: reopened.id };
  });
}
