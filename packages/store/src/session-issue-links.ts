import type { Kysely } from 'kysely';
import type { Database } from './schema.js';

/** One issue of one of the project's repositories. */
export interface SessionIssueKey {
  repositoryId: string;
  number: number;
}

/** What people changed about the issue a session works on. */
export interface SessionIssueLinkState {
  /** The issue picked by hand, if any; it wins over the branch name. */
  chosen: SessionIssueKey | null;
  /** Issues the branch name must no longer link the session to. */
  removed: SessionIssueKey[];
}

/**
 * Corrections of a session's issue link (docs/session-issue-links.md). A
 * session without rows follows its branch name. Each write replaces the
 * session's state in one transaction, so two devices changing the link at
 * once leave one of their states, never a mix.
 */
export class SessionIssueLinkStore {
  constructor(private readonly getDb: () => Kysely<Database>) {}

  private get db(): Kysely<Database> {
    return this.getDb();
  }

  async get(sessionId: string): Promise<SessionIssueLinkState> {
    const rows = await this.db
      .selectFrom('session_issue_links')
      .select(['repository_id', 'number', 'kind'])
      .where('session_id', '=', sessionId)
      .orderBy('created_at')
      .orderBy('repository_id')
      .orderBy('number')
      .execute();
    const chosen = rows.find((row) => row.kind === 'chosen');
    return {
      chosen: chosen ? { repositoryId: chosen.repository_id, number: chosen.number } : null,
      removed: rows
        .filter((row) => row.kind === 'removed')
        .map((row) => ({ repositoryId: row.repository_id, number: row.number })),
    };
  }

  /**
   * Links the session to `issue` by hand. An earlier removal of the same
   * issue no longer applies: picking it again is the explicit choice.
   */
  async choose(sessionId: string, issue: SessionIssueKey): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      // Two choices at once take turns instead of both inserting a choice.
      await tx
        .selectFrom('sessions')
        .select('session_id')
        .where('session_id', '=', sessionId)
        .forUpdate()
        .execute();
      await tx
        .deleteFrom('session_issue_links')
        .where('session_id', '=', sessionId)
        .where((eb) =>
          eb.or([
            eb('kind', '=', 'chosen'),
            eb.and([eb('repository_id', '=', issue.repositoryId), eb('number', '=', issue.number)]),
          ]),
        )
        .execute();
      await tx
        .insertInto('session_issue_links')
        .values({
          session_id: sessionId,
          repository_id: issue.repositoryId,
          number: issue.number,
          kind: 'chosen',
        })
        .execute();
    });
  }

  /**
   * Hands the link back to the branch name: drops the hand-picked issue and
   * any removal of `issue`, the one the branch names.
   */
  async followBranch(sessionId: string, issue: SessionIssueKey | null): Promise<void> {
    await this.db
      .deleteFrom('session_issue_links')
      .where('session_id', '=', sessionId)
      .where((eb) =>
        issue === null
          ? eb('kind', '=', 'chosen')
          : eb.or([
              eb('kind', '=', 'chosen'),
              eb.and([
                eb('repository_id', '=', issue.repositoryId),
                eb('number', '=', issue.number),
              ]),
            ]),
      )
      .execute();
  }

  /** Unlinks the session: no hand-picked issue, and none of `issues` from the branch. */
  async remove(sessionId: string, issues: readonly SessionIssueKey[]): Promise<void> {
    await this.db.transaction().execute(async (tx) => {
      await tx
        .deleteFrom('session_issue_links')
        .where('session_id', '=', sessionId)
        .where('kind', '=', 'chosen')
        .execute();
      if (issues.length === 0) return;
      await tx
        .insertInto('session_issue_links')
        .values(
          issues.map((issue) => ({
            session_id: sessionId,
            repository_id: issue.repositoryId,
            number: issue.number,
            kind: 'removed' as const,
          })),
        )
        .onConflict((conflict) =>
          conflict.columns(['session_id', 'repository_id', 'number']).doUpdateSet({
            kind: 'removed',
          }),
        )
        .execute();
    });
  }

  /**
   * Ends a hand-picked link whose issue was closed. Only that exact choice:
   * one made meanwhile on another device stays. Returns whether it ended.
   */
  async endChosen(sessionId: string, issue: SessionIssueKey): Promise<boolean> {
    const result = await this.db
      .deleteFrom('session_issue_links')
      .where('session_id', '=', sessionId)
      .where('kind', '=', 'chosen')
      .where('repository_id', '=', issue.repositoryId)
      .where('number', '=', issue.number)
      .executeTakeFirst();
    return result.numDeletedRows > 0n;
  }
}
