import type { ColumnType, Generated } from 'kysely';
import type { CodeReviewsTable } from './schema-code-reviews.js';

export interface ProjectRepositoriesTable {
  id: string;
  project_id: string;
  name: string;
  kind: 'github' | 'forgejo';
  owner: string;
  repo: string;
  forge_connection_id: string | null;
  default_branch: string | null;
  removed_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  /** GitHub's rename-stable repository ID, once learned; NULL for other code hosts. */
  github_repository_id: ColumnType<string | null, string | null | undefined, string | null>;
}

export interface SessionRepositoryWorkspacesTable {
  session_id: string;
  repository_id: string;
  project_id: string;
  worktree: string;
  branch: string;
  pull_request: ColumnType<unknown, unknown, unknown>;
  pull_request_history: ColumnType<unknown, unknown, unknown>;
  created_at: Generated<Date>;
}

/** Baselines and permanent retirement of completed PRs from active session UI. */
export interface SessionPrVisibilityTable {
  session_id: string;
  worktree: string;
  pr_url: string;
  fingerprint: string;
  hidden: boolean;
}

export interface SessionPrOpenObservationsTable {
  session_id: string;
  repository_id: string;
  pr_url: string;
}

/**
 * A person's correction of the issue a session works on. `chosen` names the
 * issue picked by hand (at most one per session); `removed` an issue the
 * session's branch must no longer link to.
 */
export interface SessionIssueLinksTable {
  session_id: string;
  repository_id: string;
  number: number;
  kind: 'chosen' | 'removed';
  created_at: Generated<Date>;
}

/** A project whose recreated GitHub repository must not receive the deleted
 *  repository's history unasked (migration 0267). */
export interface ProjectCheckoutReplacementsTable {
  project_id: string;
  previous_github_repository_id: string;
  awaiting_decision: ColumnType<boolean, boolean | undefined, boolean>;
  decision: 'push' | 'start_empty' | null;
  created_at: Generated<Date>;
}

/** The project's repositories and what sessions keep per repository. */
export interface ProjectRepositoryDatabase {
  project_repositories: ProjectRepositoriesTable;
  project_checkout_replacements: ProjectCheckoutReplacementsTable;
  session_repository_workspaces: SessionRepositoryWorkspacesTable;
  session_pr_open_observations: SessionPrOpenObservationsTable;
  session_pr_visibility: SessionPrVisibilityTable;
  session_issue_links: SessionIssueLinksTable;
  code_reviews: CodeReviewsTable;
}
