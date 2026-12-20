import type { ColumnType, JSONColumnType } from 'kysely';

export type CodeReviewState =
  | 'running'
  | 'passed'
  | 'changes_requested'
  | 'disputed'
  | 'round_limit'
  | 'secrets_found'
  | 'failed'
  | 'overridden';

export type CodeReviewSeverity = 'BLOCKER' | 'HIGH' | 'MEDIUM' | 'LOW';

/** One reviewer finding; `id` is stable within a review and names it in the triage. */
export interface CodeReviewFinding {
  id: string;
  severity: CodeReviewSeverity;
  file?: string | undefined;
  line?: number | undefined;
  text: string;
}

/** Where the secret scan matched — never the matched value. */
export interface CodeReviewSecretFinding {
  rule: string;
  file: string;
  line: number;
  commit: string;
}

/** The agent's assessment of one finding, recorded by `verity review mark`. */
export interface CodeReviewTriage {
  findingId: string;
  verdict: 'accepted' | 'declined';
  reason?: string | undefined;
}

export interface CodeReviewsTable {
  id: string;
  project_id: string;
  repository_id: string;
  session_id: string | null;
  branch: string;
  base_sha: string;
  head_sha: string;
  round: number;
  previous_id: string | null;
  state: CodeReviewState;
  secret_findings: JSONColumnType<CodeReviewSecretFinding[], string | undefined, string>;
  findings: JSONColumnType<CodeReviewFinding[], string | undefined, string>;
  triage: JSONColumnType<CodeReviewTriage[], string | undefined, string>;
  backend: string;
  model: string | null;
  diff_bytes: ColumnType<number, number | undefined, number>;
  error: string | null;
  overridden_by: string | null;
  override_reason: string | null;
  started_at: ColumnType<Date, Date | undefined, never>;
  finished_at: Date | null;
}
