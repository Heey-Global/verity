import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.js';

/** How long a process report is kept. */
export const PROCESS_REPORT_KEEP_DAYS = 90;

/** CI failure kinds, from the names of the jobs that failed. */
export type ProcessFailureKind = 'lint' | 'test' | 'build' | 'other';

/** A session's numbers at its end; times are ISO strings, durations seconds. */
export interface SessionProcessReport {
  sessionId: string;
  projectId: string;
  /** How the session ended: its pull request merged or closed, or it was deleted first. */
  outcome: 'merged' | 'closed' | 'deleted';
  prNumber: number | null;
  sessionStartedAt: string;
  /** When the pull request's first CI run started; `null` when none was seen. */
  prOpenedAt: string | null;
  endedAt: string;
  turns: number;
  /** Time between a turn's end and the next turn's start: mostly waiting for the user. */
  idleSeconds: number;
  /**
   * How far QA's metrics had collected the project's CI when the CI numbers were
   * taken; `null` when never, and the CI numbers are then zero because unknown.
   */
  ciAsOf: string | null;
  ciRuns: number;
  ciFailures: number;
  failureKinds: Record<ProcessFailureKind, number>;
  /** Revisions the pull request's CI ran on after its first. */
  reworkRounds: number;
  /** Summed CI wait per revision; `null` when no revision finished. */
  ciWaitSeconds: number | null;
}

/** One turn boundary from a session's event log. */
export interface SessionTurnEvent {
  type: 'prompt' | 'result' | 'interrupted' | 'error';
  at: string;
  /** An error's kind: only some end the turn. */
  kind: string | null;
  /** A prompt injected into a running turn starts no turn of its own. */
  steered: boolean;
}

const iso = (value: Date | string) => new Date(value).toISOString();

/**
 * Process reports per project (migration 0252). A report is written once and
 * never replaced; it outlives its session and is pruned after 90 days.
 */
export class SessionProcessReportStore {
  constructor(private readonly db: Kysely<Database>) {}

  /** The session already has a report a later end cannot replace: merged or closed. */
  async settled(sessionId: string): Promise<boolean> {
    return (
      (
        await sql`select 1 from session_process_reports where session_id = ${sessionId} and outcome <> 'deleted'`.execute(
          this.db,
        )
      ).rows.length > 0
    );
  }

  /** When a session started and its turn boundaries in order; `undefined` once it is gone. */
  async timeline(
    sessionId: string,
  ): Promise<{ startedAt: string; events: SessionTurnEvent[] } | undefined> {
    const session = (
      await sql<{
        created_at: Date | string;
      }>`select created_at from sessions where session_id = ${sessionId}`.execute(this.db)
    ).rows[0];
    if (!session) return undefined;
    const events = (
      await sql<{
        type: SessionTurnEvent['type'];
        created_at: Date | string;
        steered: boolean | null;
        kind: string | null;
      }>`select type, created_at, (payload->>'steered')::boolean as steered, payload->>'kind' as kind from events
        where session_id = ${sessionId} and type in ('prompt', 'result', 'interrupted', 'error') order by id`.execute(
        this.db,
      )
    ).rows;
    return {
      startedAt: iso(session.created_at),
      events: events.map((row) => ({
        type: row.type,
        at: iso(row.created_at),
        steered: row.steered === true,
        kind: row.kind,
      })),
    };
  }

  /**
   * Stores a report unless the session already has a final one. A `deleted`
   * report is written before the deletion commits; if the session survives, its
   * later end replaces it: a merge or close, or the deletion that goes through.
   * A merged or closed report is final. True when this call wrote the report.
   */
  async write(report: SessionProcessReport): Promise<boolean> {
    const written =
      await sql`insert into session_process_reports (session_id, project_id, outcome, pr_number,
        session_started_at, pr_opened_at, ended_at, turns, idle_seconds, ci_as_of, ci_runs, ci_failures,
        failure_kinds, rework_rounds, ci_wait_seconds)
      values (${report.sessionId}, ${report.projectId}, ${report.outcome}, ${report.prNumber},
        ${new Date(report.sessionStartedAt)}, ${report.prOpenedAt === null ? null : new Date(report.prOpenedAt)},
        ${new Date(report.endedAt)}, ${report.turns}, ${Math.round(report.idleSeconds)}, ${report.ciAsOf === null ? null : new Date(report.ciAsOf)}, ${report.ciRuns},
        ${report.ciFailures}, ${JSON.stringify(report.failureKinds)}::jsonb, ${report.reworkRounds},
        ${report.ciWaitSeconds === null ? null : Math.round(report.ciWaitSeconds)})
      on conflict (session_id) do update set outcome = excluded.outcome, pr_number = excluded.pr_number,
        pr_opened_at = excluded.pr_opened_at, ended_at = excluded.ended_at, turns = excluded.turns,
        idle_seconds = excluded.idle_seconds, ci_as_of = excluded.ci_as_of, ci_runs = excluded.ci_runs, ci_failures = excluded.ci_failures,
        failure_kinds = excluded.failure_kinds, rework_rounds = excluded.rework_rounds,
        ci_wait_seconds = excluded.ci_wait_seconds, created_at = now()
      where session_process_reports.outcome = 'deleted'
      returning session_id`.execute(this.db);
    return written.rows.length > 0;
  }

  /**
   * Reports of a project whose CI numbers were taken before the session ended:
   * runs collected later may still belong to them.
   */
  async awaitingCi(
    projectId: string,
  ): Promise<{ sessionId: string; prNumber: number | null; endedAt: string }[]> {
    return (
      await sql<{
        session_id: string;
        pr_number: number | null;
        ended_at: Date | string;
      }>`select session_id, pr_number, ended_at from session_process_reports where project_id = ${projectId}
        and (ci_as_of is null or ci_as_of < ended_at)
        and ended_at >= now() - make_interval(days => ${PROCESS_REPORT_KEEP_DAYS})
        order by ended_at, session_id`.execute(this.db)
    ).rows.map((row) => ({
      sessionId: row.session_id,
      prNumber: row.pr_number,
      endedAt: iso(row.ended_at),
    }));
  }

  /**
   * Replaces a report's CI numbers with ones taken from a later collection, if
   * the report still has the end they were computed for: a merge seen meanwhile
   * may have replaced a deletion's report.
   */
  async updateCi(
    report: { sessionId: string; prNumber: number | null; endedAt: string },
    ci: Pick<
      SessionProcessReport,
      | 'prOpenedAt'
      | 'ciAsOf'
      | 'ciRuns'
      | 'ciFailures'
      | 'failureKinds'
      | 'reworkRounds'
      | 'ciWaitSeconds'
    >,
  ): Promise<void> {
    await sql`update session_process_reports set
        pr_opened_at = ${ci.prOpenedAt === null ? null : new Date(ci.prOpenedAt)},
        ci_as_of = ${ci.ciAsOf === null ? null : new Date(ci.ciAsOf)},
        ci_runs = ${ci.ciRuns}, ci_failures = ${ci.ciFailures},
        failure_kinds = ${JSON.stringify(ci.failureKinds)}::jsonb, rework_rounds = ${ci.reworkRounds},
        ci_wait_seconds = ${ci.ciWaitSeconds === null ? null : Math.round(ci.ciWaitSeconds)}
      where session_id = ${report.sessionId} and ended_at = ${new Date(report.endedAt)}
        and pr_number is not distinct from ${report.prNumber}`.execute(this.db);
  }

  /** Drops every project's reports older than {@link PROCESS_REPORT_KEEP_DAYS}. */
  async prune(): Promise<void> {
    await sql`delete from session_process_reports
      where ended_at < now() - make_interval(days => ${PROCESS_REPORT_KEEP_DAYS})`.execute(this.db);
  }

  /** A project's reports of sessions that ended at or after `since`, oldest first. */
  async list(projectId: string, since: Date): Promise<SessionProcessReport[]> {
    const rows = (
      await sql<{
        session_id: string;
        project_id: string;
        outcome: SessionProcessReport['outcome'];
        pr_number: number | null;
        session_started_at: Date | string;
        pr_opened_at: Date | string | null;
        ended_at: Date | string;
        turns: number;
        idle_seconds: number;
        ci_as_of: Date | string | null;
        ci_runs: number;
        ci_failures: number;
        failure_kinds: Record<ProcessFailureKind, number> | string;
        rework_rounds: number;
        ci_wait_seconds: number | null;
      }>`select * from session_process_reports where project_id = ${projectId} and ended_at >= ${since}
        and ended_at >= now() - make_interval(days => ${PROCESS_REPORT_KEEP_DAYS}) order by ended_at`.execute(
        this.db,
      )
    ).rows;
    return rows.map((row) => ({
      sessionId: row.session_id,
      projectId: row.project_id,
      outcome: row.outcome,
      prNumber: row.pr_number,
      sessionStartedAt: iso(row.session_started_at),
      prOpenedAt: row.pr_opened_at === null ? null : iso(row.pr_opened_at),
      endedAt: iso(row.ended_at),
      turns: row.turns,
      idleSeconds: row.idle_seconds,
      ciAsOf: row.ci_as_of === null ? null : iso(row.ci_as_of),
      ciRuns: row.ci_runs,
      ciFailures: row.ci_failures,
      failureKinds:
        typeof row.failure_kinds === 'string'
          ? (JSON.parse(row.failure_kinds) as Record<ProcessFailureKind, number>)
          : row.failure_kinds,
      reworkRounds: row.rework_rounds,
      ciWaitSeconds: row.ci_wait_seconds,
    }));
  }
}
