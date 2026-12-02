import type { EventStore, ProjectRecord, QAMetricsState } from '@verity/store';
import { observationFailure } from './forge-observation-error.js';
import { permitsBackgroundPr } from './pr-background-policy.js';
import { FAILED_CONCLUSIONS, type QAMetricsSource } from './qa-metrics-source.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A first collection reaches back this far: the eight weeks QA shows. */
export const QA_METRICS_BACKFILL_MS = 56 * DAY;
/** Detail reads per project and attempt; the rest follow an hour later. */
const DETAIL_BUDGET = 200;
/** A run still unfinished after this long no longer holds the cursor back. */
const STUCK_AFTER = 2 * DAY;

/**
 * Collects the raw observations behind QA's weekly numbers once a day for each
 * project whose QA watches (docs/ci-supervision.md). It uses no model: it lists
 * runs and merges since the project's cursor, reads details only for finished
 * runs that were run again or failed, and stores everything as observed. A
 * project's failure is recorded and retried an hour later; it never holds up
 * the other projects.
 */
export function createQAMetricsCollector(deps: {
  store: Pick<EventStore, 'qaMetrics' | 'getProject'> & {
    repairs: Pick<EventStore['repairs'], 'mandates'>;
  };
  /** QA is switched on in the system settings. */
  enabled: () => Promise<boolean>;
  /** The sponsor of a project's QA may still act in it. */
  authorized: (userId: string, projectId: string) => Promise<boolean>;
  source: (project: ProjectRecord) => Promise<QAMetricsSource | undefined>;
  /** Background forge reads of this project should yield quota now. */
  deferred?: (projectId: string) => Promise<boolean>;
  log: { warn(obj: unknown, message?: string): void };
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  let running = false;
  let stopped = false;

  const due = (state: QAMetricsState | undefined) => {
    if (!state) return true;
    if (state.attemptedAt && now() - Date.parse(state.attemptedAt) < HOUR) return false;
    return !state.collectedAt || now() - Date.parse(state.collectedAt) >= DAY;
  };

  async function collect(project: ProjectRecord, state: QAMetricsState | undefined) {
    const metrics = deps.store.qaMetrics;
    const source = await deps.source(project);
    if (!source) {
      await metrics.attempted(project.id, {
        at: new Date(now()).toISOString(),
        error: 'unsupported',
        complete: false,
      });
      return;
    }
    const started = now();
    const floor = started - QA_METRICS_BACKFILL_MS;
    const since = new Date(
      Math.max(floor, Date.parse(state?.runsSince ?? '') || floor),
    ).toISOString();
    const mergesSince = new Date(
      Math.max(floor, Date.parse(state?.mergesSince ?? '') || floor),
    ).toISOString();
    const defaultBranch = await source.defaultBranch();
    const runs = await source.runs(since);
    const merges = await source.merges(mergesSince);
    const workflows = await source.workflows();
    // The next listing starts at the oldest run still running, else the newest seen.
    const open = runs
      .filter(
        (run) => run.status === 'pending' && started - Date.parse(run.createdAt) < STUCK_AFTER,
      )
      .map((run) => Date.parse(run.createdAt));
    const runsSince = open.length
      ? Math.min(...open)
      : Math.max(Date.parse(since), ...runs.map((run) => Date.parse(run.createdAt)));
    await metrics.record(project.id, {
      defaultBranch,
      attemptsKnown: source.attemptsKnown,
      runs: runs.map((run) => ({
        ...run,
        failedJobs: null,
        needsDetail:
          run.status === 'completed' &&
          (run.firstConclusion === null ||
            FAILED_CONCLUSIONS.includes(run.firstConclusion) ||
            FAILED_CONCLUSIONS.includes(run.conclusion ?? '')),
      })),
      merges,
      workflows,
      runsSince: new Date(runsSince).toISOString(),
      // Merges are listed by update; a day of overlap catches late listings.
      mergesSince: new Date(Math.max(floor, started - DAY)).toISOString(),
    });
    for (const run of await metrics.undetailed(project.id, DETAIL_BUDGET)) {
      if (stopped) break;
      await metrics.detail(project.id, run, await source.details(run));
    }
    const complete = !(await metrics.undetailed(project.id, 1)).length;
    await metrics.attempted(project.id, {
      at: new Date(now()).toISOString(),
      error: null,
      complete,
    });
  }

  async function tick(): Promise<void> {
    if (running || stopped) return;
    running = true;
    try {
      if (!(await deps.enabled())) return;
      for (const mandate of await deps.store.repairs.mandates()) {
        if (stopped) break;
        // A paused or switched-off QA does not watch, so it does not measure either.
        if (mandate.mode === 'off' || mandate.mode === 'paused') continue;
        const project = await deps.store.getProject(mandate.project_id);
        if (
          !project ||
          !permitsBackgroundPr(project) ||
          !['github', 'forgejo'].includes(project.kind ?? 'github')
        )
          continue;
        const state = await deps.store.qaMetrics.state(project.id);
        if (!due(state)) continue;
        if (!(await deps.authorized(mandate.sponsor_user_id, project.id))) continue;
        if (await Promise.resolve(deps.deferred?.(project.id)).catch(() => false)) continue;
        try {
          await collect(project, state);
        } catch (error) {
          const failure = observationFailure(error, 'qa-metrics');
          deps.log.warn({ projectId: project.id, failure }, 'QA metrics collection failed');
          await deps.store.qaMetrics
            .attempted(project.id, {
              at: new Date(now()).toISOString(),
              error: `${failure.category}:${failure.step}`,
              complete: false,
            })
            .catch(() => undefined);
        }
      }
    } finally {
      running = false;
    }
  }

  return {
    tick,
    stop() {
      stopped = true;
    },
  };
}
