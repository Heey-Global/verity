import { sql, type Kysely, type Transaction } from 'kysely';
import type { Database } from './schema.js';

export type QAActivityKind = 'failed' | 'repair_started' | 'fixed' | 'needs_you' | 'decided';

/** One step QA took in a project, as the QA page lists it. */
export interface QAActivity {
  id: string;
  at: string;
  kind: QAActivityKind;
  resource: string;
  issueId: string | null;
  /** The session that owns or repairs the resource, when there is one. */
  sessionId: string | null;
  /** Kind-specific: the try as "1/2", the stop reason or the user's decision. */
  detail: string | null;
}

/** How long the QA page can look back. */
const KEEP_DAYS = 30;

/** Records one step; the caller's transaction when there is one. */
export async function recordQAActivity(
  db: Kysely<Database> | Transaction<Database>,
  entry: {
    projectId: string;
    kind: QAActivityKind;
    resource: string;
    issueId?: string | null;
    sessionId?: string | null;
    detail?: string | null;
  },
): Promise<void> {
  await sql`insert into qa_activity (project_id, kind, resource, issue_id, session_id, detail) values (${entry.projectId}, ${entry.kind}, ${entry.resource}, ${entry.issueId ?? null}, ${entry.sessionId ?? null}, ${entry.detail?.slice(0, 200) ?? null})`.execute(
    db,
  );
  // Every project that records a step keeps only what the QA page can show.
  await sql`delete from qa_activity where project_id = ${entry.projectId} and at < now() - make_interval(days => ${KEEP_DAYS})`.execute(
    db,
  );
}

/** The newest steps of a project, newest first. */
export async function listQAActivity(
  db: Kysely<Database>,
  projectId: string,
  limit = 50,
): Promise<QAActivity[]> {
  const rows = (
    await sql<{
      id: string;
      at: Date | string;
      kind: QAActivityKind;
      resource: string;
      issue_id: string | null;
      session_id: string | null;
      detail: string | null;
    }>`select id::text as id, at, kind, resource, issue_id, session_id, detail from qa_activity where project_id = ${projectId} order by qa_activity.at desc, qa_activity.id desc limit ${Number.isFinite(limit) ? Math.max(1, Math.min(200, Math.trunc(limit))) : 50}`.execute(
      db,
    )
  ).rows;
  return rows.map((row) => ({
    id: row.id,
    at: new Date(row.at).toISOString(),
    kind: row.kind,
    resource: row.resource,
    issueId: row.issue_id,
    sessionId: row.session_id,
    detail: row.detail,
  }));
}

/** Drops steps older than the QA page shows. */
export async function pruneQAActivity(db: Kysely<Database>, projectId: string): Promise<void> {
  await sql`delete from qa_activity where project_id = ${projectId} and at < now() - make_interval(days => ${KEEP_DAYS})`.execute(
    db,
  );
}

/** A pull request's title or a workflow's name from an incident's evidence; untrusted forge text. */
export function qaEvidenceTitle(evidence: string | null | undefined): string | null {
  if (!evidence) return null;
  try {
    const parsed = JSON.parse(evidence) as {
      status?: { title?: unknown };
      name?: unknown;
      workflow?: unknown;
    };
    const title =
      typeof parsed.status?.title === 'string'
        ? parsed.status.title
        : typeof parsed.name === 'string'
          ? parsed.name
          : typeof parsed.workflow === 'string'
            ? parsed.workflow
            : null;
    return title ? title.replace(/\s+/g, ' ').trim().slice(0, 200) || null : null;
  } catch {
    return null;
  }
}
