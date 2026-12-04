import { z } from 'zod';

import type { TransportRequestInit } from './api.js';

// A coding project's QA role (docs/ci-supervision.md): its state, its issues and
// the user's answers when QA stops. `VerityClient` carries these calls as
// `projectQA` (docs/adr/0029-module-boundaries-and-file-size.md).

const qaModeSchema = z.enum(['off', 'monitor', 'automatic', 'paused']);
/** `automatic` is "repair within mandate". */
export type QAMode = z.infer<typeof qaModeSchema>;
const qaIssueReasonSchema = z.enum(['rounds-exhausted', 'beyond-mandate', 'emergency-brake']);
export type QAIssueReason = z.infer<typeof qaIssueReasonSchema>;
export type QAIssueDecision = 'another_round' | 'take_over' | 'defer';

/** What a project's QA row shows; carried on the project record. */
export const projectQASummarySchema = z.object({
  mode: qaModeSchema,
  health: z.string(),
  checkedAt: z.string().nullable(),
  open: z.number().int().nonnegative(),
  repairing: z.number().int().nonnegative(),
  needsYou: z.number().int().nonnegative(),
  failingPullRequests: z.number().int().nonnegative(),
  failingWorkflows: z.number().int().nonnegative(),
  /** Failing pull requests their own sessions repair; absent from older servers. */
  withSessions: z.number().int().nonnegative().default(0),
  qaRepair: z
    .object({
      key: z.string(),
      title: z.string().nullable(),
      tries: z.number().int().nonnegative(),
      allowed: z.number().int().nonnegative(),
    })
    .nullable()
    .default(null),
  stopped: z
    .array(
      z.object({
        id: z.string(),
        key: z.string(),
        title: z.string().nullable().default(null),
        reason: qaIssueReasonSchema.nullable(),
        detail: z.string().nullable(),
        updatedAt: z.string(),
      }),
    )
    .default([]),
});
export type ProjectQASummary = z.infer<typeof projectQASummarySchema>;

/**
 * Why nobody repairs a failed case right now, in the server's order
 * (packages/server/src/qa-repair-blocker.ts); a server test keeps both lists equal.
 */
export const qaRepairBlockerKinds = [
  'qa_off',
  'watching',
  'paused',
  'own_session',
  'unauthorized',
  'exhausted',
  'brake',
  'fork',
  'branch_busy',
  'queued',
  'next_review',
] as const;
export type QARepairBlockerKind = (typeof qaRepairBlockerKinds)[number];

const qaRepairBlockerSchema = z.object({
  kind: z.enum(qaRepairBlockerKinds),
  /** Queued: failed cases ahead of this one. */
  ahead: z.number().optional(),
  /** Next review: when QA looks at the case. */
  at: z.string().optional(),
});
export type QARepairBlocker = z.infer<typeof qaRepairBlockerSchema>;

export const qaCasePhases = ['failed', 'repairing', 'checking', 'green'] as const;

/** Where an open case stands; absent from older servers and for settled cases. */
const qaCaseStageSchema = z.object({
  phase: z.enum(qaCasePhases),
  // A reason this app does not know yet reads as none rather than failing the page.
  blocker: qaRepairBlockerSchema.nullable().catch(null),
});
export type QACaseStage = z.infer<typeof qaCaseStageSchema>;

const qaIssueSchema = z.object({
  id: z.string(),
  key: z.string(),
  /** The pull request's title or the workflow's name; untrusted forge text. */
  title: z.string().nullable().default(null),
  author: z.string().nullable().default(null),
  state: z.enum(['open', 'needs_you', 'deferred', 'taken_over', 'resolved']),
  reason: qaIssueReasonSchema.nullable(),
  detail: z.string().nullable(),
  revision: z.string().nullable(),
  failing: z.string().nullable(),
  /** The failed checks by name; absent from older servers. Untrusted forge text. */
  checks: z.array(z.string()).catch([]).default([]),
  /** The pull request or workflow run on the forge; absent from older servers. */
  url: z
    .string()
    .regex(/^https:\/\/[^\s]+$/)
    .nullable()
    .catch(null)
    .default(null),
  incidents: z.number(),
  roundsUsed: z.number(),
  roundsAllowed: z.number(),
  repairing: z.boolean(),
  sessionId: z.string().nullable(),
  sessionName: z.string().nullable(),
  originSessionId: z.string().nullable(),
  detectedAt: z.string(),
  updatedAt: z.string(),
  stage: qaCaseStageSchema
    .nullish()
    .catch(null)
    .transform((value) => value ?? null),
  /** "Repair now" would start a try now; absent from older servers, which offer none. */
  repairNow: z.boolean().catch(false).default(false),
});
export type QAIssue = z.infer<typeof qaIssueSchema>;

/** One step QA took: a failure it saw, a repair, a fix, a stop or the user's answer. */
const qaActivitySchema = z.object({
  id: z.string(),
  at: z.string(),
  kind: z.enum(['failed', 'repair_started', 'fixed', 'needs_you', 'decided']),
  key: z.string(),
  title: z.string().nullable(),
  issueId: z.string().nullable(),
  sessionId: z.string().nullable(),
  sessionName: z.string().nullable(),
  /** A session owned the resource, even if it no longer exists; absent from older servers. */
  owned: z.boolean().default(false),
  detail: z.string().nullable(),
});
export type QAActivity = z.infer<typeof qaActivitySchema>;

export const projectQAStateSchema = z.object({
  enabled: z.boolean(),
  coding: z.boolean(),
  mode: qaModeSchema.nullable(),
  sessionId: z.string().nullable(),
  brakeAt: z.string().nullable(),
  checkedAt: z.string().nullable(),
  sources: z.object({
    pullRequests: z.object({ readable: z.boolean(), failing: z.number() }),
    ci: z.object({ readable: z.boolean(), failing: z.number() }),
  }),
  issues: z.array(qaIssueSchema),
  // A step of a kind this app does not know yet is left out, not the whole page.
  activity: z
    .array(z.unknown())
    .default([])
    .transform((steps) =>
      steps.flatMap((step) => {
        const parsed = qaActivitySchema.safeParse(step);
        return parsed.success ? [parsed.data] : [];
      }),
    ),
  repairSessions: z.array(
    z.object({
      session_id: z.string(),
      issue_id: z.string().nullable(),
      /** QA created it for a case, rather than sending a repair to the session that owns its PR. */
      owned: z.boolean().default(false),
      /** Its case has been resolved for two days. */
      archived: z.boolean().default(false),
    }),
  ),
});
export type ProjectQAState = z.infer<typeof projectQAStateSchema>;

const qaSettingsSchema = z.object({
  enabled: z.boolean(),
  health: z.string(),
  brakeAt: z.string().nullable().optional(),
});
export type QASettings = z.infer<typeof qaSettingsSchema>;

const qaMetricSchema = z.object({
  weeks: z.array(z.object({ start: z.string(), value: z.number().nullable(), count: z.number() })),
  comparison: z.enum(['ok', 'first-week', 'too-few', 'unavailable']),
});
export type QAMetric = z.infer<typeof qaMetricSchema>;

const qaTimeLostSchema = z.object({
  key: z.string(),
  title: z.string(),
  evidence: z.string(),
  /** When the suggestion counts as solved. */
  goal: z.string(),
  /** Estimated time it cost over the last seven days. */
  savedSeconds: z.number(),
  /** Fixed per rule and week: saving the task under it twice is one task. */
  taskId: z.string(),
  task: z.object({ title: z.string(), detail: z.string() }),
  /** The viewer has a task for it that was not dropped (this week's, or last week's still counting). */
  taskCreated: z.boolean(),
  /** The session the task went to (none when ticked off by hand), and whether it is
   *  done; older servers send none. */
  fix: z
    .object({ sessionId: z.string().nullable(), done: z.boolean() })
    .nullish()
    .transform((value) => value ?? null),
});
export type QATimeLost = z.infer<typeof qaTimeLostSchema>;

/** QA's four weekly numbers (docs/ci-supervision.md § Weekly development metrics). */
const projectQAMetricsSchema = z.object({
  collectedAt: z.string().nullable(),
  /** The latest collection could not list every run or merge. */
  limited: z.boolean(),
  metrics: z
    .object({
      attemptsKnown: z.boolean(),
      releaseWorkflows: z.array(
        z.object({
          workflowId: z.string(),
          name: z.string(),
          detectedBy: z.enum(['trigger', 'name']),
        }),
      ),
      ciDuration: qaMetricSchema,
      greenFirstTry: qaMetricSchema.extend({
        byWorkflow: z.array(
          z.object({
            workflowId: z.string(),
            name: z.string(),
            success: z.number(),
            eligible: z.number(),
          }),
        ),
      }),
      releaseDuration: qaMetricSchema,
      mergeToRelease: qaMetricSchema,
    })
    .nullable(),
  /** Where time was lost over the last seven days; null with nothing to judge yet. */
  timeLost: z
    .array(qaTimeLostSchema)
    .nullish()
    .transform((value) => value ?? null),
});
export type ProjectQAMetrics = z.infer<typeof projectQAMetricsSchema>;
export type QAMetrics = NonNullable<ProjectQAMetrics['metrics']>;

type Request = (path: string, init: TransportRequestInit) => Promise<Response>;
const json = (body: unknown): TransportRequestInit => ({
  method: 'PUT',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
const project = (id: string) => `/projects/${encodeURIComponent(id)}`;

/** The QA calls, bound to the client's `request`. */
export function projectQAClient(request: Request) {
  return {
    state: async (projectId: string): Promise<ProjectQAState> => {
      const res = await request(`${project(projectId)}/qa`, { method: 'GET' });
      return projectQAStateSchema.parse(await res.json());
    },
    /** The four weekly numbers; `metrics` is null before QA's first collection. */
    metrics: async (projectId: string): Promise<ProjectQAMetrics> => {
      const res = await request(`${project(projectId)}/qa/metrics`, { method: 'GET' });
      return projectQAMetricsSchema.parse(await res.json());
    },
    /** The user's answer to an issue where QA stopped. */
    decide: async (
      projectId: string,
      issueId: string,
      decision: QAIssueDecision,
    ): Promise<ProjectQAState> => {
      const res = await request(
        `${project(projectId)}/qa/issues/${encodeURIComponent(issueId)}/decision`,
        { ...json({ decision }), method: 'POST' },
      );
      return z.object({ state: projectQAStateSchema }).parse(await res.json()).state;
    },
    /**
     * "Repair now": one try of the case's current revision, started at once.
     * QA's mode and automatic repairs stay as they are.
     */
    repairNow: async (projectId: string, issueId: string): Promise<ProjectQAState> => {
      const res = await request(
        `${project(projectId)}/qa/issues/${encodeURIComponent(issueId)}/repair-now`,
        { method: 'POST' },
      );
      return z.object({ state: projectQAStateSchema }).parse(await res.json()).state;
    },
    /** QA's chat session, created when QA has not reviewed the project yet. */
    chat: async (projectId: string): Promise<string> => {
      const res = await request(`${project(projectId)}/qa/chat`, { method: 'POST' });
      return z.object({ sessionId: z.string() }).parse(await res.json()).sessionId;
    },
    /** Switches this project's QA off or changes its mode (project management). */
    setMode: async (projectId: string, mode: QAMode): Promise<void> => {
      await request(`${project(projectId)}/repairs`, json({ mode }));
    },
    /** The system switch; reads when `enabled` is omitted. Administrators only. */
    settings: async (enabled?: boolean): Promise<QASettings> => {
      const res = await request(
        '/settings/qa',
        enabled === undefined ? { method: 'GET' } : json({ enabled }),
      );
      return qaSettingsSchema.parse(await res.json());
    },
    releaseBrake: async (): Promise<void> => {
      await request('/settings/qa/brake/release', { method: 'POST' });
    },
  };
}
