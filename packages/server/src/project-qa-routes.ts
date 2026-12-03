import { randomUUID } from 'node:crypto';
import {
  OPEN_TASK_STATUSES,
  QA_PARALLEL_REPAIRS,
  QA_REPAIR_NOW_MS,
  qaEvidenceTitle,
  type EventStore,
  type ProjectPermission,
  type QAActivity,
  type QAIssue,
  type RepairIncident,
} from '@verity/store';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { casePhase, waitingBlocker, type QACaseStage } from './qa-case-stage.js';
import { projectQAMetrics } from './qa-metrics-weeks.js';
import { evidenceFork, qaRepairsRunIn, repairBlocker } from './qa-repair-blocker.js';
import { QA_TIME_LOST_WINDOW_MS, qaTimeLostTaskId } from './qa-time-lost.js';
import { ownerId } from './tasks-routes.js';

/** A source counts as fresh for this long after QA last read it (sweeps run every 2 min). */
const FRESH_MS = 10 * 60_000;

type Permission = ProjectPermission;

/** One issue as the QA page shows it: state, the newest incident and the work done on it. */
interface PublicQAIssue {
  id: string;
  key: string;
  /** The pull request's title or the workflow's name; untrusted forge text. */
  title: string | null;
  /** Who opened the pull request (e.g. `renovate[bot]`); untrusted forge text. */
  author: string | null;
  state: QAIssue['state'];
  reason: QAIssue['reason'];
  detail: string | null;
  revision: string | null;
  /** Failing checks or the workflow, as observed; untrusted forge text. */
  failing: string | null;
  /** The failed checks by name, when the forge named them; untrusted forge text. */
  checks: string[];
  /** The pull request or workflow run on the forge. */
  url: string | null;
  incidents: number;
  roundsUsed: number;
  roundsAllowed: number;
  repairing: boolean;
  sessionId: string | null;
  sessionName: string | null;
  originSessionId: string | null;
  detectedAt: string;
  updatedAt: string;
  /** Where an open case stands and why nobody repairs it; null once settled. */
  stage: QACaseStage | null;
  /**
   * "Repair now" would start a try: the case failed and only QA's watching, its
   * used-up tries or its next look hold it back, and a repair slot is free.
   */
  repairNow: boolean;
}

/** Whether QA's sponsor may still run agents in the project. */
export type QASponsorCheck = (userId: string, projectId: string) => Promise<boolean>;

/** One step of QA's activity as the QA page lists it. */
interface PublicQAActivity {
  id: string;
  at: string;
  kind: QAActivity['kind'];
  key: string;
  title: string | null;
  issueId: string | null;
  sessionId: string | null;
  sessionName: string | null;
  /** A session owned the resource, even if it no longer exists. */
  owned: boolean;
  detail: string | null;
}

function author(incident: RepairIncident | undefined): string | null {
  if (!incident) return null;
  try {
    const evidence = JSON.parse(incident.evidence) as { author?: unknown };
    return typeof evidence.author === 'string' ? evidence.author.slice(0, 100) : null;
  } catch {
    return null;
  }
}

/** What failed and where to see it, from the newest observation; untrusted forge text. */
function evidenceFacts(incident: RepairIncident | undefined): {
  failing: string | null;
  checks: string[];
  url: string | null;
} {
  const none = { failing: null, checks: [], url: null };
  if (!incident) return none;
  try {
    const evidence = JSON.parse(incident.evidence) as {
      status?: {
        checks?: { failed?: number; total?: number };
        failedChecks?: unknown;
        url?: unknown;
      };
      workflow?: string;
      name?: string;
      url?: unknown;
    };
    const checks = Array.isArray(evidence.status?.failedChecks)
      ? evidence.status.failedChecks
          .filter((name): name is string => typeof name === 'string')
          .slice(0, 20)
          .map((name) => name.slice(0, 100))
      : [];
    const link = evidence.status ? evidence.status.url : evidence.url;
    const url = typeof link === 'string' && /^https:\/\//.test(link) ? link.slice(0, 500) : null;
    const failed = evidence.status?.checks?.failed;
    const failing = checks.length
      ? checks.slice(0, 3).join(', ').slice(0, 200)
      : failed
        ? `${String(failed)} of ${String(evidence.status?.checks?.total ?? '?')} checks failed`
        : ((evidence.name ?? evidence.workflow ?? null)?.slice(0, 200) ?? null);
    return { failing, checks, url };
  } catch {
    return none;
  }
}

/** The QA role of one coding project as the app shows it. */
export async function projectQAState(
  store: EventStore,
  projectId: string,
  sponsorAllowed?: QASponsorCheck,
) {
  const qa = await store.repairs.qa();
  const project = await store.getProject(projectId);
  const coding = !!project && ['github', 'forgejo'].includes(project.kind ?? 'github');
  const mandate = await store.repairs.mandate(projectId);
  const role = await store.repairs.projectQA.role(projectId);
  const incidents = await store.repairs.incidents(projectId);
  const braked = (await store.repairs.projectQA.brake()) !== null;
  // Asked once per page, and only when a failed case gets that far. A check that
  // fails names no reason at all, neither a refusal nor a time QA cannot promise.
  let sponsor: Promise<boolean> | undefined;
  let sponsorUnknown = false;
  const sponsorMayRun = () =>
    (sponsor ??=
      mandate && sponsorAllowed
        ? Promise.resolve()
            .then(() => sponsorAllowed(mandate.sponsor_user_id, projectId))
            .catch(() => {
              sponsorUnknown = true;
              return true;
            })
        : Promise.resolve(true));
  const issues: PublicQAIssue[] = [];
  const repairNowCandidates = new Set<string>();
  for (const issue of await store.repairs.projectQA.issues(projectId)) {
    const own = incidents.filter((i) => i.issue_id === issue.id);
    const latest = own[0];
    const sessionId =
      own.find((i) => i.owner_session_id)?.owner_session_id ?? latest?.last_session_id ?? null;
    const session = sessionId ? await store.getSession(sessionId) : undefined;
    const used = latest ? await store.repairs.budgetUsed(projectId, latest.resource) : 0;
    const allowed = latest ? await store.repairs.projectQA.roundsAllowed(latest.id) : 0;
    const facts = evidenceFacts(latest);
    issues.push({
      id: issue.id,
      key: issue.key,
      title: qaEvidenceTitle(latest?.evidence),
      author: author(latest),
      state: issue.state,
      reason: issue.reason,
      detail: issue.detail,
      revision: latest?.revision ?? null,
      failing: facts.failing,
      checks: facts.checks,
      url: facts.url,
      incidents: own.length,
      roundsUsed: used,
      roundsAllowed: allowed,
      repairing: own.some((i) => i.owner_session_id !== null),
      sessionId: session ? sessionId : null,
      sessionName: session?.name ?? null,
      originSessionId: latest?.originating_session_id ?? null,
      detectedAt: new Date(issue.created_at).toISOString(),
      updatedAt: new Date(issue.updated_at).toISOString(),
      stage: null,
      repairNow: false,
    });
    const stoppedOutOfTries = issue.state === 'needs_you' && issue.reason === 'rounds-exhausted';
    if (issue.state !== 'open' && !stoppedOutOfTries) continue;
    // incidents() returns newest first; the case-stage route test runs on that order.
    const phase = casePhase(own);
    // A "Repair now" not yet used lets this revision through while QA only watches.
    const granted =
      !!latest &&
      issue.repair_now_revision === latest.revision &&
      !!issue.repair_now_at &&
      Date.now() - new Date(issue.repair_now_at).getTime() < QA_REPAIR_NOW_MS;
    const reasons = {
      qa_off: !qa.enabled,
      watching: mandate?.mode !== 'automatic' && !(mandate?.mode === 'monitor' && granted),
      paused: !qaRepairsRunIn(project),
      brake: braked,
      // The same repair_session_origins row the supervisor's sessionOrigin() reads.
      own_session: !!latest?.originating_session_id,
      unauthorized: async () => !(await sponsorMayRun()),
      exhausted: !!latest && used >= allowed,
      fork: evidenceFork(latest?.evidence),
    };
    // What would still stand in the way once the user asked: "Repair now" gets
    // past watching and used-up tries, nothing else.
    if (
      phase === 'failed' &&
      !granted &&
      (mandate?.mode === 'automatic' || mandate?.mode === 'monitor') &&
      !(await repairBlocker({ ...reasons, watching: false, exhausted: false }))
    )
      repairNowCandidates.add(issue.id);
    if (issue.state !== 'open') continue;
    // The supervisor's own reasons, in its order (qa-repair-blocker.ts); a case
    // someone works on or whose checks run has none.
    issues.at(-1)!.stage = {
      phase,
      blocker: phase === 'failed' ? await repairBlocker(reasons) : null,
    };
  }
  const checkedAt = mandate?.checked_at ? new Date(mandate.checked_at).toISOString() : null;
  // A failed case nothing else holds back waits for a free slot or QA's next review.
  // Slots are counted as claim() counts them: this project's claimed incidents plus
  // its active QA assignments (list() without a source returns only those), which
  // are work for sessions, not claimed incidents.
  // QA's review picks among free cases; earliest failure first is the page's estimate.
  const running =
    incidents.filter((i) => i.owner_session_id !== null).length +
    (await store.qaAssignments.list()).filter((a) => a.project_id === projectId).length;
  const free = issues
    .filter((i) => !sponsorUnknown && i.stage?.phase === 'failed' && !i.stage.blocker)
    .sort((a, b) => Date.parse(a.detectedAt) - Date.parse(b.detectedAt));
  free.forEach((issue, earlier) => {
    issue.stage!.blocker = waitingBlocker({
      running,
      capacity: QA_PARALLEL_REPAIRS,
      earlier,
      checkedAt,
      now: Date.now(),
    });
  });
  // "Repair now" cannot make a slot free, and an unknown sponsor check promises nothing.
  if (!sponsorUnknown && running < QA_PARALLEL_REPAIRS)
    for (const issue of issues)
      issue.repairNow =
        repairNowCandidates.has(issue.id) &&
        (issue.state === 'needs_you' ||
          ['watching', 'exhausted', 'next_review'].includes(issue.stage?.blocker?.kind ?? ''));
  const fresh = !!checkedAt && Date.now() - Date.parse(checkedAt) < FRESH_MS;
  const unreadable =
    !mandate || ['unavailable', 'access-revoked', 'pending'].includes(mandate.health);
  return {
    enabled: qa.enabled,
    coding,
    mode: mandate?.mode ?? null,
    sessionId: role?.session_id ?? null,
    brakeAt: await store.repairs.projectQA.brake(),
    checkedAt,
    sources: {
      pullRequests: {
        readable: fresh && !unreadable,
        failing: new Set(
          incidents
            .filter(
              (i) => i.resource.startsWith('pr:') && !['resolved', 'superseded'].includes(i.state),
            )
            .map((i) => i.resource),
        ).size,
      },
      ci: {
        readable: fresh && !unreadable && mandate?.health !== 'workflow-monitoring-unsupported',
        failing: new Set(
          incidents
            .filter(
              (i) =>
                i.resource.startsWith('workflow:') && !['resolved', 'superseded'].includes(i.state),
            )
            .map((i) => i.resource),
        ).size,
      },
    },
    issues,
    activity: await publicActivity(store, projectId, incidents),
    repairSessions: await store.repairs.projectQA.repairSessions(projectId),
  };
}

/** QA's recent steps with the titles and session names people recognize. */
async function publicActivity(
  store: EventStore,
  projectId: string,
  incidents: RepairIncident[],
): Promise<PublicQAActivity[]> {
  // A session that no longer exists is left out; one without a name stays its session.
  const sessions = new Map<string, { name: string | null } | null>();
  const result: PublicQAActivity[] = [];
  for (const entry of await store.repairs.activity(projectId, 40)) {
    let session: { name: string | null } | null = null;
    if (entry.sessionId) {
      if (!sessions.has(entry.sessionId)) {
        const found = await store.getSession(entry.sessionId);
        sessions.set(entry.sessionId, found ? { name: found.name ?? null } : null);
      }
      session = sessions.get(entry.sessionId) ?? null;
    }
    result.push({
      id: entry.id,
      at: entry.at,
      kind: entry.kind,
      key: entry.resource,
      title: qaEvidenceTitle(incidents.find((i) => i.resource === entry.resource)?.evidence),
      issueId: entry.issueId,
      sessionId: session ? entry.sessionId : null,
      sessionName: session?.name ?? null,
      owned: entry.sessionId !== null,
      detail: entry.detail,
    });
  }
  return result;
}

/**
 * Opens the project's QA chat, creating QA's session when QA has not reviewed the
 * project yet, so the chat never waits for the first review.
 */
export function registerProjectQAChatRoute(
  app: FastifyInstance,
  store: EventStore,
  ensureSession: (projectId: string, sessionId: string) => Promise<void>,
): void {
  // One creation per project at a time, so concurrent opens share one session.
  const opening = new Map<string, Promise<string | null>>();
  const open = (projectId: string) => {
    let pending = opening.get(projectId);
    if (!pending) {
      pending = (async () => {
        const role = await store.repairs.projectQA.ensureRole(projectId);
        if (role.session_id) return role.session_id;
        const candidate = randomUUID();
        await ensureSession(projectId, candidate);
        return store.repairs.projectQA.attachSession(projectId, candidate);
      })().finally(() => opening.delete(projectId));
      opening.set(projectId, pending);
    }
    return pending;
  };
  app.post('/projects/:id/qa/chat', async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    const userId = request.localUserId;
    if (
      userId == null ||
      !(
        (await store.isActiveAdministrator(userId)) ||
        (await store.hasProjectPermission(userId, id, 'execute'))
      )
    )
      return reply.code(403).send({ error: 'Permission to work with the agent required' });
    if (!(await store.repairs.qa()).enabled)
      return reply.code(409).send({ error: 'QA is switched off in system settings' });
    const project = await store.getProject(id);
    if (!project || !['github', 'forgejo'].includes(project.kind ?? 'github'))
      return reply.code(404).send({ error: 'QA exists only in coding projects' });
    const mandate = await store.repairs.mandate(id);
    if (!mandate || mandate.mode === 'off')
      return reply.code(409).send({ error: 'QA is switched off for this project' });
    const sessionId = await open(id);
    if (!sessionId) return reply.code(409).send({ error: 'QA chat is not available yet' });
    return { sessionId };
  });
}

export function registerProjectQARoutes(
  app: FastifyInstance,
  store: EventStore,
  changed: (projectId: string) => void,
  sponsorAllowed?: QASponsorCheck,
): void {
  const params = z.object({ id: z.string().min(1) });
  const allowed = async (request: FastifyRequest, projectId: string, permission: Permission) => {
    const userId = request.localUserId;
    return (
      userId != null &&
      ((await store.isActiveAdministrator(userId)) ||
        (await store.hasProjectPermission(userId, projectId, permission)))
    );
  };
  app.get('/projects/:id/qa', async (request, reply) => {
    const { id } = params.parse(request.params);
    if (!(await allowed(request, id, 'read')))
      return reply.code(403).send({ error: 'Project access required' });
    return projectQAState(store, id, sponsorAllowed);
  });
  app.get('/projects/:id/qa/metrics', async (request, reply) => {
    const { id } = params.parse(request.params);
    if (!(await allowed(request, id, 'read')))
      return reply.code(403).send({ error: 'Project access required' });
    const now = Date.now();
    const answer = await projectQAMetrics(store, id, now);
    const owner = ownerId(request);
    return {
      ...answer,
      // The task id is fixed per user, rule and week, so "Create task" shows once.
      // The evidence spans seven days, so last week's task still counts while open.
      timeLost:
        answer.timeLost &&
        (await Promise.all(
          answer.timeLost.map(async (found) => {
            const taskId = qaTimeLostTaskId(owner, id, found.key, now);
            const [current, previous] = await Promise.all([
              store.tasks.get(taskId, owner),
              store.tasks.get(
                qaTimeLostTaskId(owner, id, found.key, now - QA_TIME_LOST_WINDOW_MS),
                owner,
              ),
            ]);
            return {
              ...found,
              taskId,
              taskCreated:
                current !== undefined ||
                (previous !== undefined && OPEN_TASK_STATUSES.includes(previous.status)),
            };
          }),
        )),
    };
  });
  app.post('/projects/:id/qa/issues/:issueId/decision', async (request, reply) => {
    const { id, issueId } = z
      .object({ id: z.string().min(1), issueId: z.string().min(1) })
      .parse(request.params);
    if (!(await allowed(request, id, 'code')))
      return reply.code(403).send({ error: 'Permission to work with code required' });
    const { decision } = z
      .object({ decision: z.enum(['another_round', 'take_over', 'defer']) })
      .strict()
      .parse(request.body);
    if (!(await store.repairs.qa()).enabled)
      return reply.code(409).send({ error: 'QA is switched off in system settings' });
    if (!(await store.repairs.projectQA.decide(id, issueId, decision)))
      return reply
        .code(409)
        .send({ error: 'This issue no longer waits for a decision. Refresh QA.' });
    changed(id);
    return { state: await projectQAState(store, id, sponsorAllowed) };
  });
  app.post('/settings/qa/brake/release', async (request, reply) => {
    if (!request.localUserId || !(await store.isActiveAdministrator(request.localUserId)))
      return reply.code(403).send({ error: 'Administrator access required' });
    await store.repairs.projectQA.releaseBrake();
    return { brakeAt: null };
  });
}
