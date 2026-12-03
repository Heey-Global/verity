import type { EventStore } from '@verity/store';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { projectQAState, type QASponsorCheck } from './project-qa-routes.js';

/** How long the request waits for the repair to start before it answers with the page. */
const START_WAIT_MS = 8_000;

export interface QARepairNowDeps {
  store: EventStore;
  sponsorAllowed: QASponsorCheck;
  /** The supervisor's own admission of one case revision; every reason it checks still holds. */
  delegate: (projectId: string, incidentId: string, revision: string) => Promise<void>;
  changed: (projectId: string) => void;
  log: (error: unknown) => void;
}

/**
 * "Repair now" on a case (docs/ci-supervision.md): one try of the revision
 * failing now, started at once. Offered exactly where the QA page offers it, so
 * it gets past QA's watching, its used-up tries and its next look, and nothing
 * else. QA's mode and automatic repairs stay as they are.
 */
export function registerQARepairNowRoute(app: FastifyInstance, deps: QARepairNowDeps): void {
  const { store } = deps;
  app.post('/projects/:id/qa/issues/:issueId/repair-now', async (request, reply) => {
    const { id, issueId } = z
      .object({ id: z.string().min(1), issueId: z.string().min(1) })
      .parse(request.params);
    const userId = request.localUserId;
    if (
      userId == null ||
      !(
        (await store.isActiveAdministrator(userId)) ||
        (await store.hasProjectPermission(userId, id, 'code'))
      )
    )
      return reply.code(403).send({ error: 'Permission to work with code required' });
    const before = await projectQAState(store, id, deps.sponsorAllowed);
    const issue = before.issues.find((row) => row.id === issueId);
    const incident = (await store.repairs.incidents(id)).find(
      (row) => row.issue_id === issueId && row.revision === issue?.revision,
    );
    if (
      !issue?.repairNow ||
      !incident ||
      !(await store.repairs.projectQA.grantRepairNow(id, issueId, incident.revision))
    )
      return reply
        .code(409)
        .send({ error: 'QA can’t repair this case now. Refresh QA to see why.' });
    deps.changed(id);
    const started = deps.delegate(id, incident.id, incident.revision).catch(deps.log);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      started,
      new Promise((resolve) => {
        timer = setTimeout(resolve, START_WAIT_MS);
      }),
    ]);
    clearTimeout(timer);
    return { state: await projectQAState(store, id, deps.sponsorAllowed) };
  });
}
