import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.js';

/** How long a process report is kept. */
const KEEP_DAYS = 90;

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
  type: 'prompt' | 'result' | 'error';
  at: string;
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

  async has(sessionId: string): Promise<boolean> {
    return (
      (
        await sql`select 1 from session_process_reports where session_id = ${sessionId}`.execute(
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
        type: 'prompt' | 'result' | 'error';
        created_at: Date | string;
        steered: boolean | null;
      }>`select type, created_at, (payload->>'steered')::boolean as steered from events
        where session_id = ${sessionId} and type in ('prompt', 'result', 'error') order by id`.execute(
        this.db,
      )
    ).rows;
    return {
      startedAt: iso(session.created_at),
      events: events.map((row) => ({
        type: row.type,
        at: iso(row.created_at),
        steered: row.steered === true,
      })),
    };
  }

  /** Stores a report unless the session already has one; true when this call wrote it. */
  async write(report: SessionProcessReport): Promise<boolean> {
    const written =
      await sql`insert into session_process_reports (session_id, project_id, outcome, pr_number,
        session_started_at, pr_opened_at, ended_at, turns, idle_seconds, ci_runs, ci_failures,
        failure_kinds, rework_rounds, ci_wait_seconds)
      values (${report.sessionId}, ${report.projectId}, ${report.outcome}, ${report.prNumber},
        ${new Date(report.sessionStartedAt)}, ${report.prOpenedAt === null ? null : new Date(report.prOpenedAt)},
        ${new Date(report.endedAt)}, ${report.turns}, ${Math.round(report.idleSeconds)}, ${report.ciRuns},
        ${report.ciFailures}, ${JSON.stringify(report.failureKinds)}::jsonb, ${report.reworkRounds},
        ${report.ciWaitSeconds === null ? null : Math.round(report.ciWaitSeconds)})
      on conflict (session_id) do nothing returning session_id`.execute(this.db);
    await sql`delete from session_process_reports where project_id = ${report.projectId}
      and ended_at < now() - make_interval(days => ${KEEP_DAYS})`.execute(this.db);
    return written.rows.length > 0;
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
        ci_runs: number;
        ci_failures: number;
        failure_kinds: Record<ProcessFailureKind, number> | string;
        rework_rounds: number;
        ci_wait_seconds: number | null;
      }>`select * from session_process_reports where project_id = ${projectId} and ended_at >= ${since} order by ended_at`.execute(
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
