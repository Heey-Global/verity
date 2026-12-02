import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.js';

/** How long QA keeps the observations its weekly numbers come from. */
export const QA_METRICS_KEEP_DAYS = 90;

/** One workflow run as a forge reported it; times are ISO strings. */
export interface QAMetricsRun {
  runId: string;
  workflowId: string;
  event: string;
  branch: string | null;
  sha: string;
  pullRequests: number[];
  attempt: number;
  status: 'pending' | 'completed';
  conclusion: string | null;
  /** The first attempt's result; `null` while unknown. */
  firstConclusion: string | null;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
  /** Names of the jobs that failed, once read; `null` when not read. */
  failedJobs: string[] | null;
}

export interface QAMetricsMerge {
  number: number;
  mergedAt: string;
  sha: string | null;
}

export interface QAMetricsWorkflow {
  workflowId: string;
  name: string;
  path: string;
  /** A tag push or a release event starts it. */
  releaseTrigger: boolean;
}

export interface QAMetricsState {
  defaultBranch: string | null;
  /** False on forges that overwrite a run when it is run again. */
  attemptsKnown: boolean;
  runsSince: string | null;
  mergesSince: string | null;
  collectedAt: string | null;
  attemptedAt: string | null;
  error: string | null;
}

const iso = (value: Date | string | null): string | null =>
  value === null ? null : new Date(value).toISOString();

interface RunRow {
  run_id: string;
  workflow_id: string;
  event: string;
  branch: string | null;
  sha: string;
  pull_requests: number[] | string;
  attempt: number;
  status: 'pending' | 'completed';
  conclusion: string | null;
  first_conclusion: string | null;
  created_at: Date | string;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  failed_jobs: string[] | string | null;
}

/** At most 20 job names of 200 characters: forge text never grows a row unbounded. */
const boundJobs = (names: string[]) => names.slice(0, 20).map((name) => name.slice(0, 200));

const json = <T>(value: T | string): T =>
  typeof value === 'string' ? (JSON.parse(value) as T) : value;

const fromRow = (row: RunRow): QAMetricsRun => ({
  runId: row.run_id,
  workflowId: row.workflow_id,
  event: row.event,
  branch: row.branch,
  sha: row.sha,
  pullRequests: json(row.pull_requests),
  attempt: row.attempt,
  status: row.status,
  conclusion: row.conclusion,
  firstConclusion: row.first_conclusion,
  createdAt: iso(row.created_at)!,
  startedAt: iso(row.started_at),
  completedAt: iso(row.completed_at),
  failedJobs: row.failed_jobs === null ? null : json(row.failed_jobs),
});

/**
 * Raw CI observations per project for QA's weekly numbers (migration 0251).
 * The collector writes them once a day; weeks are computed when read.
 */
export class QAMetricsStore {
  constructor(private readonly db: Kysely<Database>) {}

  async state(projectId: string): Promise<QAMetricsState | undefined> {
    const row = (
      await sql<{
        default_branch: string | null;
        attempts_known: boolean;
        runs_since: Date | string | null;
        merges_since: Date | string | null;
        collected_at: Date | string | null;
        attempted_at: Date | string | null;
        error: string | null;
      }>`select * from qa_metrics_state where project_id = ${projectId}`.execute(this.db)
    ).rows[0];
    return row
      ? {
          defaultBranch: row.default_branch,
          attemptsKnown: row.attempts_known,
          runsSince: iso(row.runs_since),
          mergesSince: iso(row.merges_since),
          collectedAt: iso(row.collected_at),
          attemptedAt: iso(row.attempted_at),
          error: row.error,
        }
      : undefined;
  }

  /**
   * Stores one collection's observations and moves the project's cursors.
   * A run seen again keeps its first attempt's result; a run whose attempt,
   * status or result changed is read in detail again. Old observations
   * are dropped by {@link prune}.
   */
  async record(
    projectId: string,
    observed: {
      defaultBranch: string | null;
      attemptsKnown: boolean;
      runs: (QAMetricsRun & { needsDetail: boolean })[];
      merges: QAMetricsMerge[];
      workflows?: QAMetricsWorkflow[];
      runsSince: string;
      mergesSince: string;
    },
  ): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      // One row per run: a listing that shifted between pages can repeat one.
      const runs = [...new Map(observed.runs.map((run) => [run.runId, run])).values()];
      for (let i = 0; i < runs.length; i += 200) {
        const rows = runs.slice(i, i + 200).map((run) => ({
          project_id: projectId,
          run_id: run.runId,
          workflow_id: run.workflowId,
          event: run.event,
          branch: run.branch,
          sha: run.sha,
          pull_requests: JSON.stringify(run.pullRequests),
          attempt: run.attempt,
          status: run.status,
          conclusion: run.conclusion,
          first_conclusion: run.firstConclusion,
          created_at: new Date(run.createdAt),
          started_at: run.startedAt === null ? null : new Date(run.startedAt),
          completed_at: run.completedAt === null ? null : new Date(run.completedAt),
          failed_jobs: run.failedJobs === null ? null : JSON.stringify(boundJobs(run.failedJobs)),
          detailed: !run.needsDetail,
        }));
        const unchanged = sql<boolean>`qa_ci_runs.attempt = excluded.attempt and qa_ci_runs.status = excluded.status and qa_ci_runs.conclusion is not distinct from excluded.conclusion`;
        await trx
          .insertInto('qa_ci_runs')
          .values(rows)
          .onConflict((oc) =>
            oc.columns(['project_id', 'run_id']).doUpdateSet({
              workflow_id: (eb) => eb.ref('excluded.workflow_id'),
              event: (eb) => eb.ref('excluded.event'),
              branch: (eb) => eb.ref('excluded.branch'),
              sha: (eb) => eb.ref('excluded.sha'),
              pull_requests: (eb) => eb.ref('excluded.pull_requests'),
              attempt: (eb) => eb.ref('excluded.attempt'),
              status: (eb) => eb.ref('excluded.status'),
              conclusion: (eb) => eb.ref('excluded.conclusion'),
              created_at: (eb) => eb.ref('excluded.created_at'),
              started_at: (eb) => eb.ref('excluded.started_at'),
              completed_at: (eb) => eb.ref('excluded.completed_at'),
              // A forge that overwrites reruns only ever shows the first result once.
              first_conclusion: sql`coalesce(qa_ci_runs.first_conclusion, excluded.first_conclusion)`,
              // The same attempt keeps the jobs that failed, even after Forgejo reruns it in place.
              failed_jobs: sql`case when qa_ci_runs.attempt = excluded.attempt then coalesce(qa_ci_runs.failed_jobs, excluded.failed_jobs) else excluded.failed_jobs end`,
              detailed: sql`case when ${unchanged} then qa_ci_runs.detailed or excluded.detailed else excluded.detailed end`,
            }),
          )
          .execute();
      }
      // A pull request updated while it was listed can appear on two pages.
      const merges = [...new Map(observed.merges.map((merge) => [merge.number, merge])).values()];
      for (let i = 0; i < merges.length; i += 200)
        await trx
          .insertInto('qa_merges')
          .values(
            merges.slice(i, i + 200).map((merge) => ({
              project_id: projectId,
              number: merge.number,
              merged_at: new Date(merge.mergedAt),
              sha: merge.sha,
            })),
          )
          .onConflict((oc) =>
            oc.columns(['project_id', 'number']).doUpdateSet({
              merged_at: (eb) => eb.ref('excluded.merged_at'),
              sha: (eb) => eb.ref('excluded.sha'),
            }),
          )
          .execute();
      if (observed.workflows) {
        // The repository's workflows as they are now; a deleted one stops counting.
        await sql`delete from qa_workflows where project_id = ${projectId}`.execute(trx);
        if (observed.workflows.length)
          await trx
            .insertInto('qa_workflows')
            .values(
              observed.workflows.slice(0, 200).map((workflow) => ({
                project_id: projectId,
                workflow_id: workflow.workflowId,
                name: workflow.name.slice(0, 200),
                path: workflow.path.slice(0, 500),
                release_trigger: workflow.releaseTrigger,
              })),
            )
            .onConflict((oc) => oc.columns(['project_id', 'workflow_id']).doNothing())
            .execute();
      }
      await sql`insert into qa_metrics_state (project_id, default_branch, attempts_known, runs_since, merges_since)
        values (${projectId}, ${observed.defaultBranch}, ${observed.attemptsKnown}, ${new Date(observed.runsSince)}, ${new Date(observed.mergesSince)})
        on conflict (project_id) do update set default_branch = excluded.default_branch, attempts_known = excluded.attempts_known,
          runs_since = excluded.runs_since, merges_since = excluded.merges_since`.execute(trx);
    });
  }

  /** Drops every project's observations older than {@link QA_METRICS_KEEP_DAYS}. */
  async prune(): Promise<void> {
    await sql`delete from qa_ci_runs where created_at < now() - make_interval(days => ${QA_METRICS_KEEP_DAYS})`.execute(
      this.db,
    );
    await sql`delete from qa_merges where merged_at < now() - make_interval(days => ${QA_METRICS_KEEP_DAYS})`.execute(
      this.db,
    );
  }

  /** Finished runs whose first result or failed jobs still have to be read, oldest first. */
  async undetailed(projectId: string, limit: number): Promise<QAMetricsRun[]> {
    return (
      await sql<RunRow>`select * from qa_ci_runs where project_id = ${projectId} and status = 'completed' and not detailed order by created_at limit ${Math.max(1, Math.trunc(limit))}`.execute(
        this.db,
      )
    ).rows.map(fromRow);
  }

  /**
   * Records what a run's detail read found. Ignored when the run changed since
   * it was read: Forgejo reruns in place under the same attempt, so its status
   * and result tell a new execution apart. Job names already known are kept.
   */
  async detail(
    projectId: string,
    run: Pick<QAMetricsRun, 'runId' | 'attempt' | 'status' | 'conclusion'>,
    found: { firstConclusion: string | null; failedJobs: string[] | null },
  ): Promise<void> {
    const jobs = found.failedJobs === null ? null : JSON.stringify(boundJobs(found.failedJobs));
    await sql`update qa_ci_runs set detailed = true,
        first_conclusion = coalesce(first_conclusion, ${found.firstConclusion}),
        failed_jobs = coalesce(failed_jobs, ${jobs}::jsonb)
      where project_id = ${projectId} and run_id = ${run.runId} and attempt = ${run.attempt}
        and status = ${run.status} and conclusion is not distinct from ${run.conclusion} and not detailed`.execute(
      this.db,
    );
  }

  /** Notes an attempt at `at`; a complete one also counts as the day's collection. */
  async attempted(
    projectId: string,
    outcome: { at: string; error: string | null; complete: boolean },
  ): Promise<void> {
    const at = new Date(outcome.at);
    const error = outcome.error?.slice(0, 500) ?? null;
    await sql`insert into qa_metrics_state (project_id, attempted_at, collected_at, error)
      values (${projectId}, ${at}, ${outcome.complete ? at : null}, ${error})
      on conflict (project_id) do update set attempted_at = excluded.attempted_at, error = excluded.error,
        collected_at = ${outcome.complete ? at : sql`qa_metrics_state.collected_at`}`.execute(
      this.db,
    );
  }

  /** A pull request has a run created by `until` that is still going or whose details are unread. */
  async detailPending(projectId: string, number: number, until: Date): Promise<boolean> {
    return (
      (
        await sql`select 1 from qa_ci_runs where project_id = ${projectId} and created_at <= ${until}
          -- A run stuck as running for a week stops holding anything back, as in collection.
          and ((status = 'pending' and created_at > now() - interval '7 days') or (status = 'completed' and not detailed))
          and pull_requests @> ${JSON.stringify([number])}::jsonb limit 1`.execute(this.db)
      ).rows.length > 0
    );
  }

  /** The runs a pull request triggered, oldest first. */
  async pullRequestRuns(projectId: string, number: number): Promise<QAMetricsRun[]> {
    return (
      await sql<RunRow>`select * from qa_ci_runs where project_id = ${projectId} and pull_requests @> ${JSON.stringify([number])}::jsonb order by created_at`.execute(
        this.db,
      )
    ).rows.map(fromRow);
  }

  /** Everything a project's weekly numbers are computed from, since `since`. */
  async read(
    projectId: string,
    since: Date,
  ): Promise<{
    state: QAMetricsState | undefined;
    runs: QAMetricsRun[];
    merges: QAMetricsMerge[];
    workflows: QAMetricsWorkflow[];
  }> {
    const runs = (
      await sql<RunRow>`select * from qa_ci_runs where project_id = ${projectId} and created_at >= ${since} order by created_at`.execute(
        this.db,
      )
    ).rows.map(fromRow);
    const merges = (
      await sql<{
        number: number;
        merged_at: Date | string;
        sha: string | null;
      }>`select number, merged_at, sha from qa_merges where project_id = ${projectId} and merged_at >= ${since} order by merged_at`.execute(
        this.db,
      )
    ).rows.map((row) => ({ number: row.number, mergedAt: iso(row.merged_at)!, sha: row.sha }));
    const workflows = (
      await sql<{
        workflow_id: string;
        name: string;
        path: string;
        release_trigger: boolean;
      }>`select workflow_id, name, path, release_trigger from qa_workflows where project_id = ${projectId} order by workflow_id`.execute(
        this.db,
      )
    ).rows.map((row) => ({
      workflowId: row.workflow_id,
      name: row.name,
      path: row.path,
      releaseTrigger: row.release_trigger,
    }));
    return { state: await this.state(projectId), runs, merges, workflows };
  }
}
