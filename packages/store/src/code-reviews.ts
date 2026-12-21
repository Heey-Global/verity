import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Selectable } from 'kysely';
import type {
  CodeReviewFinding,
  CodeReviewSecretFinding,
  CodeReviewState,
  CodeReviewsTable,
  CodeReviewTriage,
} from './schema-code-reviews.js';
import type { Database } from './schema.js';

export type {
  CodeReviewFinding,
  CodeReviewSecretFinding,
  CodeReviewSeverity,
  CodeReviewState,
  CodeReviewTriage,
} from './schema-code-reviews.js';

/** States in which a review counts for its head: the branch may go on from here. */
export const CODE_REVIEW_CLEARED: readonly CodeReviewState[] = ['passed', 'overridden'];
/** States a person has to decide before the branch gets another round. */
export const CODE_REVIEW_AWAITING_DECISION: readonly CodeReviewState[] = [
  'disputed',
  'round_limit',
];
/**
 * States a person may pass. A failed review waits for nobody — the agent runs
 * it again — but a review this Server cannot complete would otherwise hold the
 * head for good, so a person may let it go as it is.
 */
export const CODE_REVIEW_PASSABLE: readonly CodeReviewState[] = [
  ...CODE_REVIEW_AWAITING_DECISION,
  'failed',
];

/** A review the Server ran, or is running, for `baseSha..headSha` of a branch. */
export interface CodeReview {
  id: string;
  projectId: string;
  repositoryId: string;
  /** Null once the session was deleted; the receipt stays. */
  sessionId: string | null;
  branch: string;
  baseSha: string;
  headSha: string;
  round: number;
  previousId: string | null;
  state: CodeReviewState;
  secretFindings: CodeReviewSecretFinding[];
  findings: CodeReviewFinding[];
  triage: CodeReviewTriage[];
  backend: string;
  model: string | null;
  diffBytes: number;
  error: string | null;
  overriddenBy: string | null;
  overrideReason: string | null;
  startedAt: Date;
  finishedAt: Date | null;
}

export interface CodeReviewStart {
  projectId: string;
  repositoryId: string;
  sessionId: string;
  branch: string;
  baseSha: string;
  headSha: string;
  backend: string;
  diffBytes: number;
}

/** A second review was started while the session's previous one still runs. */
export class CodeReviewRunningError extends Error {
  constructor(readonly running: CodeReview) {
    super('A code review is already running for this session');
    this.name = 'CodeReviewRunningError';
  }
}

/** The branch's last review waits for a person: no further round may pass it by. */
export class CodeReviewAwaitingDecisionError extends Error {
  constructor(readonly awaiting: CodeReview) {
    super('A person has to decide the last code review of this branch');
    this.name = 'CodeReviewAwaitingDecisionError';
  }
}

const awaitsDecision = (state: CodeReviewState) => CODE_REVIEW_AWAITING_DECISION.includes(state);

/** The branch's last round: the one a start continues and a decision waits on. */
function lastRound(
  db: Kysely<Database>,
  branch: { projectId: string; repositoryId: string; branch: string },
) {
  return (
    db
      .selectFrom('code_reviews')
      .selectAll()
      .where('project_id', '=', branch.projectId)
      .where('repository_id', '=', branch.repositoryId)
      .where('branch', '=', branch.branch)
      // A review that could not run (provider outage, restart) is no round.
      .where('state', '!=', 'failed')
      .orderBy('started_at', 'desc')
      .orderBy('round', 'desc')
      .limit(1)
      .executeTakeFirst()
  );
}

function toReview(row: Selectable<CodeReviewsTable>): CodeReview {
  return {
    id: row.id,
    projectId: row.project_id,
    repositoryId: row.repository_id,
    sessionId: row.session_id,
    branch: row.branch,
    baseSha: row.base_sha,
    headSha: row.head_sha,
    round: row.round,
    previousId: row.previous_id,
    state: row.state,
    secretFindings: row.secret_findings,
    findings: row.findings,
    triage: row.triage,
    backend: row.backend,
    model: row.model,
    diffBytes: row.diff_bytes,
    error: row.error,
    overriddenBy: row.overridden_by,
    overrideReason: row.override_reason,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

/**
 * Receipts of the Server's code reviews (docs/code-review-receipts.md). The
 * store numbers rounds per branch: a review follows the branch's previous one
 * as its next round until a review clears, after which counting starts again.
 * Which state a finished review reaches is the caller's rule, not the store's.
 */
export class CodeReviewStore {
  constructor(private readonly getDb: () => Kysely<Database>) {}

  private get db(): Kysely<Database> {
    return this.getDb();
  }

  /**
   * Opens a running review as the branch's next round. Throws
   * {@link CodeReviewRunningError} while the session already runs one.
   */
  async start(start: CodeReviewStart): Promise<CodeReview> {
    return this.db.transaction().execute(async (tx) => {
      // Concurrent starts for one session take turns on the session row, so
      // the second sees the first's running review instead of racing the index.
      await tx
        .selectFrom('sessions')
        .select('session_id')
        .where('session_id', '=', start.sessionId)
        .forUpdate()
        .executeTakeFirst();
      // Rounds count per branch, which several sessions can share: starts on
      // one branch take turns too, so two cannot claim the same round.
      await sql`select pg_advisory_xact_lock(hashtext(${JSON.stringify([start.projectId, start.repositoryId, start.branch])}))`.execute(
        tx,
      );
      const running = await tx
        .selectFrom('code_reviews')
        .selectAll()
        .where('session_id', '=', start.sessionId)
        .where('state', '=', 'running')
        .executeTakeFirst();
      if (running) throw new CodeReviewRunningError(toReview(running));
      const previous = await lastRound(tx, start);
      if (previous && awaitsDecision(previous.state))
        throw new CodeReviewAwaitingDecisionError(toReview(previous));
      const continues = previous !== undefined && !CODE_REVIEW_CLEARED.includes(previous.state);
      const row = await tx
        .insertInto('code_reviews')
        .values({
          id: randomUUID(),
          project_id: start.projectId,
          repository_id: start.repositoryId,
          session_id: start.sessionId,
          branch: start.branch,
          base_sha: start.baseSha,
          head_sha: start.headSha,
          round: continues ? Math.min(previous.round + 1, 99) : 1,
          previous_id: continues ? previous.id : null,
          state: 'running',
          // The insert's own time, not the transaction's start: starts that
          // waited for the branch lock still order as they were numbered.
          started_at: sql<Date>`clock_timestamp()`,
          backend: start.backend,
          diff_bytes: start.diffBytes,
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toReview(row);
    });
  }

  /** Records a running review's outcome; a review that already ended stays as it is. */
  async finish(
    id: string,
    outcome: {
      state: Exclude<CodeReviewState, 'running' | 'overridden'>;
      findings?: CodeReviewFinding[];
      secretFindings?: CodeReviewSecretFinding[];
      model?: string | null;
      error?: string | null;
      /** The reviewed diff's size, known once the export ran. */
      diffBytes?: number;
    },
  ): Promise<CodeReview | undefined> {
    const row = await this.db
      .updateTable('code_reviews')
      .set({
        state: outcome.state,
        ...(outcome.diffBytes === undefined ? {} : { diff_bytes: outcome.diffBytes }),
        findings: JSON.stringify(outcome.findings ?? []),
        secret_findings: JSON.stringify(outcome.secretFindings ?? []),
        model: outcome.model ?? null,
        error: outcome.error ?? null,
        finished_at: sql<Date>`clock_timestamp()`,
      })
      .where('id', '=', id)
      .where('state', '=', 'running')
      .returningAll()
      .executeTakeFirst();
    return row ? toReview(row) : undefined;
  }

  /**
   * Records the agent's triage of a finished review. The triage never changes
   * the review's state: only the reviewer's next round and a person's override
   * do, so an agent cannot pass its own review by declining what it found.
   */
  async triage(id: string, triage: CodeReviewTriage[]): Promise<CodeReview | undefined> {
    const row = await this.db
      .updateTable('code_reviews')
      .set({ triage: JSON.stringify(triage) })
      .where('id', '=', id)
      // Only a review the agent can still act on has findings to triage.
      .where('state', 'in', ['passed', 'changes_requested'])
      .returningAll()
      .executeTakeFirst();
    return row ? toReview(row) : undefined;
  }

  /**
   * A person passes a disputed review, one at its round limit or one that
   * failed. Secret-scan findings can never be overridden: a pushed secret
   * cannot be taken back. A failed review does not hold off the next run, so
   * it is passed only while no later review of the same commit exists: a stale
   * card must not clear a commit a later review found a secret in.
   */
  async override(
    id: string,
    by: { userId: string; reason: string },
  ): Promise<CodeReview | undefined> {
    const row = await this.db
      .updateTable('code_reviews')
      .set({ state: 'overridden', overridden_by: by.userId, override_reason: by.reason })
      .where('id', '=', id)
      .where('state', 'in', [...CODE_REVIEW_PASSABLE])
      .where(sql<boolean>`secret_findings = '[]'::jsonb`)
      .where(({ eb, not, exists, selectFrom, or }) =>
        or([
          eb('state', '!=', 'failed'),
          not(
            exists(
              selectFrom('code_reviews as later')
                .select('later.id')
                .whereRef('later.project_id', '=', 'code_reviews.project_id')
                .whereRef('later.repository_id', '=', 'code_reviews.repository_id')
                .whereRef('later.head_sha', '=', 'code_reviews.head_sha')
                .whereRef('later.id', '!=', 'code_reviews.id')
                .whereRef('later.started_at', '>=', 'code_reviews.started_at'),
            ),
          ),
        ]),
      )
      .returningAll()
      .executeTakeFirst();
    return row ? toReview(row) : undefined;
  }

  /**
   * A person sends a review that waits for them back to the agent: the findings
   * stand, and the branch gets another round — one past the limit, when it was
   * the limit. Recorded with the person, like a pass.
   */
  async reopen(id: string, by: { userId: string }): Promise<CodeReview | undefined> {
    const row = await this.db
      .updateTable('code_reviews')
      .set({
        state: 'changes_requested',
        overridden_by: by.userId,
        override_reason: null,
        // The person sided with the reviewer: earlier declines no longer stand.
        triage: '[]',
      })
      .where('id', '=', id)
      .where('state', 'in', [...CODE_REVIEW_AWAITING_DECISION])
      .returningAll()
      .executeTakeFirst();
    return row ? toReview(row) : undefined;
  }

  async get(id: string): Promise<CodeReview | undefined> {
    const row = await this.db
      .selectFrom('code_reviews')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return row ? toReview(row) : undefined;
  }

  /** The branch's last review when a person has to decide it before another round. */
  async awaitingDecision(
    projectId: string,
    repositoryId: string,
    branch: string,
  ): Promise<CodeReview | undefined> {
    const row = await lastRound(this.db, { projectId, repositoryId, branch });
    return row && awaitsDecision(row.state) ? toReview(row) : undefined;
  }

  /** The session's newest review, for the session's progress. */
  async latestForSession(sessionId: string): Promise<CodeReview | undefined> {
    const row = await this.db
      .selectFrom('code_reviews')
      .selectAll()
      .where('session_id', '=', sessionId)
      .orderBy('started_at', 'desc')
      .orderBy('round', 'desc')
      .limit(1)
      .executeTakeFirst();
    return row ? toReview(row) : undefined;
  }

  /**
   * The newest review of exactly the range `baseSha..headSha`. A review of a
   * narrower range never saw the commits before its base, so a head alone
   * does not identify what was reviewed.
   */
  async latestForRange(
    projectId: string,
    repositoryId: string,
    baseSha: string,
    headSha: string,
  ): Promise<CodeReview | undefined> {
    const row = await this.db
      .selectFrom('code_reviews')
      .selectAll()
      .where('project_id', '=', projectId)
      .where('repository_id', '=', repositoryId)
      .where('base_sha', '=', baseSha)
      .where('head_sha', '=', headSha)
      .orderBy('started_at', 'desc')
      .orderBy('round', 'desc')
      .limit(1)
      .executeTakeFirst();
    return row ? toReview(row) : undefined;
  }

  /**
   * The heads among `headSha` that a cleared receipt (passed or overridden)
   * covers in the repository. A push or merge of any other head was not
   * reviewed by the Server, whatever the sandbox claims.
   */
  async clearedHeads(
    projectId: string,
    repositoryId: string,
    headSha: readonly string[],
  ): Promise<Set<string>> {
    if (headSha.length === 0) return new Set();
    const rows = await this.db
      .selectFrom('code_reviews')
      .select('head_sha')
      .distinct()
      .where('project_id', '=', projectId)
      .where('repository_id', '=', repositoryId)
      .where('head_sha', 'in', [...headSha])
      .where('state', 'in', [...CODE_REVIEW_CLEARED])
      // A later review of the same commit that found a secret outweighs any
      // earlier clearance: a pushed secret cannot be taken back.
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('code_reviews as later')
              .select('later.id')
              .whereRef('later.project_id', '=', 'code_reviews.project_id')
              .whereRef('later.repository_id', '=', 'code_reviews.repository_id')
              .whereRef('later.head_sha', '=', 'code_reviews.head_sha')
              .where('later.state', '=', 'secrets_found')
              .whereRef('later.started_at', '>=', 'code_reviews.started_at'),
          ),
        ),
      )
      .execute();
    return new Set(rows.map((row) => row.head_sha));
  }

  /**
   * Ends reviews a stopped Server left running before `startedBefore` (this
   * Server's start): their container is gone, so they would block the
   * session's next review for good.
   */
  async failRunning(error: string, startedBefore: Date): Promise<number> {
    const result = await this.db
      .updateTable('code_reviews')
      .set({ state: 'failed', error, finished_at: sql<Date>`clock_timestamp()` })
      .where('state', '=', 'running')
      // Only reviews this Server's predecessor started: another Server process
      // sharing the database during an update keeps its live ones.
      .where('started_at', '<', startedBefore)
      .executeTakeFirst();
    return Number(result.numUpdatedRows);
  }
}
