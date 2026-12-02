import type { EventStore, ProjectRecord, QAMetricsState } from '@verity/store';
import { observationFailure } from './forge-observation-error.js';
import { permitsBackgroundPr } from './pr-background-policy.js';
import { FAILED_CONCLUSIONS, type QAMetricsSource } from './qa-metrics-source.js';
import { refreshProcessReportCi } from './session-process-report.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A first collection reaches back this far: the eight weeks QA shows. */
export const QA_METRICS_BACKFILL_MS = 56 * DAY;
/** Detail reads per project and attempt; the rest follow an hour later. */
const DETAIL_BUDGET = 200;
/** Forges keep a rerun's creation time; listing reaches back this far to see reruns. */
const RERUN_LOOKBACK = 3 * DAY;
/** Timer slack: a tick an hour after the last attempt must find the project due. */
const SLACK = 5 * 60_000;
/** A run still unfinished after this long no longer holds the cursor back. */
const STUCK_AFTER = 7 * DAY;

/**
 * Collects the raw observations behind QA's weekly numbers once a day for each
 * project whose QA watches (docs/ci-supervision.md). It uses no model: it lists
 * runs and merges since the project's cursor, reads details only for finished
 * runs that were run again or failed, and stores everything as observed. A
 * project's failure is recorded and retried an hour later; it never holds up
 * the other projects.
 */
export function createQAMetricsCollector(deps: {
  store: Pick<EventStore, 'qaMetrics' | 'processReports' | 'getProject'> & {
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

  /** The listing's `limited:` marker, which detail reads must not replace. */
  const listingGap = (state: QAMetricsState | undefined) =>
    state?.error?.startsWith('limited:') ? state.error : null;

  /**
   * Gives session reports written before their last runs were collected their
   * CI, once the runs are complete: no listing gap, and every failed run's jobs
   * read, so failures are not filed under "other" for good.
   */
  async function completeReports(projectId: string, gapped: boolean) {
    if (gapped || (await deps.store.qaMetrics.undetailed(projectId, 1)).length) return;
    await refreshProcessReportCi(deps.store, projectId).catch((failure: unknown) =>
      deps.log.warn({ projectId, failure }, 'Process report CI refresh failed'),
    );
  }

  /** `list` reads everything new; `details` only continues the detail reads left over. */
  const due = (state: QAMetricsState | undefined): 'list' | 'details' | false => {
    if (!state) return 'list';
    if (state.attemptedAt && now() - Date.parse(state.attemptedAt) < HOUR - SLACK) return false;
    return !state.collectedAt || now() - Date.parse(state.collectedAt) >= DAY - SLACK
      ? 'list'
      : 'details';
  };

  /** Detail reads up to the budget. A run that cannot be read in detail is passed
   *  over rather than retried forever; quota, access and outages stop the attempt. */
  async function readDetails(projectId: string, source: QAMetricsSource) {
    const metrics = deps.store.qaMetrics;
    for (const run of await metrics.undetailed(projectId, DETAIL_BUDGET)) {
      if (stopped) break;
      let found: Awaited<ReturnType<QAMetricsSource['details']>>;
      try {
        found = await source.details(run);
      } catch (error) {
        if (observationFailure(error).category !== 'invalid-response') throw error;
        found = { firstConclusion: null, failedJobs: null };
      }
      await metrics.detail(projectId, run, found);
    }
  }

  /**
   * `started` is the tick's start: attempts are timed by when they were due,
   * not when they ended. A listing counts as the day's collection once it is
   * stored; leftover detail reads follow hourly without listing again.
   */
  async function collect(
    project: ProjectRecord,
    state: QAMetricsState | undefined,
    started: number,
    mode: 'list' | 'details',
  ) {
    const metrics = deps.store.qaMetrics;
    const at = new Date(started).toISOString();
    if (mode === 'details' && !(await metrics.undetailed(project.id, 1)).length) return;
    const source = await deps.source(project);
    if (!source) {
      await metrics.attempted(project.id, { at, error: 'unsupported', complete: false });
      return;
    }
    if (mode === 'details') {
      await readDetails(project.id, source);
      // A listing gap stays visible until the next listing; a past failure is over.
      await metrics.attempted(project.id, { at, error: listingGap(state), complete: false });
      await completeReports(project.id, listingGap(state) !== null);
      return;
    }
    const floor = started - QA_METRICS_BACKFILL_MS;
    const since = new Date(
      Math.max(
        floor,
        Math.min(Date.parse(state?.runsSince ?? '') || floor, started - RERUN_LOOKBACK),
      ),
    ).toISOString();
    const mergesSince = new Date(
      Math.max(floor, Date.parse(state?.mergesSince ?? '') || floor),
    ).toISOString();
    const defaultBranch = await source.defaultBranch();
    const listedRuns = await source.runs(since);
    // Only what reaches the default branch is waiting for a release.
    const listedMerges = await source.merges(mergesSince, defaultBranch);
    const workflows = await source.workflows();
    const runs = listedRuns.runs;
    // The next listing starts at the oldest run still running, else the newest seen.
    // Reduced, not spread: an eight-week listing can hold more runs than a call takes arguments.
    const runsSince = runs.reduce(
      (cursor, run) => {
        const created = Date.parse(run.createdAt);
        return run.status === 'pending' && started - created < STUCK_AFTER
          ? { open: Math.min(cursor.open, created), newest: cursor.newest }
          : { open: cursor.open, newest: Math.max(cursor.newest, created) };
      },
      { open: Infinity, newest: Math.max(Date.parse(since), started - RERUN_LOOKBACK) },
    );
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
      merges: listedMerges.merges,
      workflows,
      runsSince: new Date(
        Number.isFinite(runsSince.open) ? runsSince.open : runsSince.newest,
      ).toISOString(),
      // Merges are listed by update; a day of overlap catches late listings.
      mergesSince: new Date(Math.max(floor, started - DAY)).toISOString(),
    });
    // What the forge would not list is gone for good; the gap stays visible.
    const gaps = [
      ...(listedRuns.complete ? [] : ['runs']),
      ...(listedMerges.complete ? [] : ['merges']),
    ];
    if (gaps.length)
      deps.log.warn(
        { projectId: project.id, since, gaps },
        'QA metrics: the forge listing was cut short',
      );
    const error = gaps.length ? `limited:${gaps.join(',')}` : null;
    await metrics.attempted(project.id, { at, error, complete: true });
    await readDetails(project.id, source);
    await completeReports(project.id, gaps.length > 0);
  }

  async function tick(): Promise<void> {
    if (running || stopped) return;
    running = true;
    try {
      // Retention holds for every project, including those QA no longer watches.
      // Pruning never holds up collection; the next tick tries again.
      await deps.store.qaMetrics
        .prune()
        .catch((error: unknown) => deps.log.warn({ error }, 'QA metrics prune failed'));
      await deps.store.processReports
        .prune()
        .catch((error: unknown) => deps.log.warn({ error }, 'Process report prune failed'));
      if (!(await deps.enabled())) return;
      const started = now();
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
        const mode = due(state);
        if (!mode) continue;
        if (!(await deps.authorized(mandate.sponsor_user_id, project.id))) continue;
        if (await Promise.resolve(deps.deferred?.(project.id)).catch(() => false)) continue;
        try {
          await collect(project, state, started, mode);
        } catch (error) {
          const failure = observationFailure(error, 'qa-metrics');
          deps.log.warn({ projectId: project.id, failure }, 'QA metrics collection failed');
          // Detail reads that fail after a stored listing keep the listing's gap marker.
          const current = await deps.store.qaMetrics.state(project.id).catch(() => undefined);
          const listedNow = current?.collectedAt === new Date(started).toISOString();
          await deps.store.qaMetrics
            .attempted(project.id, {
              at: new Date(started).toISOString(),
              error:
                ((mode === 'details' || listedNow) && listingGap(current)) ||
                `${failure.category}:${failure.step}`,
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
