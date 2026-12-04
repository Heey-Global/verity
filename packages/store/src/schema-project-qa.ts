import type { ColumnType, Generated } from 'kysely';
import type { QAIssueReason, QAIssueState } from './project-qa.js';

/** CI incidents QA and sessions repair; `issue_id` groups them by cause. */
interface RepairIncidentsTable {
  verified_success: Generated<boolean>;
  repair_pr: number | null;
  id: string;
  project_id: string;
  resource: string;
  revision: string;
  evidence: string;
  state: Generated<import('./repair-supervision.js').RepairIncident['state']>;
  owner_session_id: string | null;
  last_session_id: string | null;
  attempts: Generated<number>;
  dispatch_id: string | null;
  issue_id: string | null;
  updated_at: Generated<Date>;
}

/** The system switch for QA, and the emergency brake. */
interface QACoordinatorTable {
  id: number;
  enabled: Generated<boolean>;
  revision: Generated<number>;
  sponsor: string | null;
  session_id: string | null;
  health: Generated<string>;
  active_dispatch: string | null;
  active_seq: ColumnType<string | null, string | number | null, string | number | null>;
  active_revision: number | null;
  active_snapshot: string | null;
  wake_day: string | null;
  wakes: Generated<number>;
  brake_at: Date | null;
  brake_released_at: Date | null;
}

/** A coding project's QA role: its session and its own review dispatch. */
interface ProjectRolesTable {
  project_id: string;
  role: 'qa';
  session_id: string | null;
  health: Generated<string>;
  active_dispatch: string | null;
  active_seq: ColumnType<string | null, string | number | null, string | number | null>;
  active_revision: number | null;
  active_snapshot: string | null;
  created_at: Generated<Date>;
}

/** Incidents of a project grouped by cause, with the user's decision when QA stops. */
interface QAIssuesTable {
  id: string;
  project_id: string;
  key: string;
  state: Generated<QAIssueState>;
  reason: QAIssueReason | null;
  detail: string | null;
  extra_rounds: Generated<number>;
  deferred_revision: string | null;
  notified_at: Date | null;
  /** The revision the user asked to repair now (migration 0253). */
  repair_now_revision: string | null;
  repair_now_at: Date | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}

/** What QA did in a project, for the QA page (migration 0248). */
interface QAActivityTable {
  id: Generated<string>;
  project_id: string;
  at: Generated<Date>;
  kind: import('./qa-activity.js').QAActivityKind;
  resource: string;
  issue_id: string | null;
  session_id: string | null;
  detail: string | null;
}

/** The repair session of a QA case (migration 0250). */
interface QACaseSessionsTable {
  issue_id: string;
  project_id: string;
  session_id: string;
  created_at: Generated<Date>;
  archived_at: Date | null;
}

/** A workflow run QA's weekly numbers count (migration 0251). */
interface QACiRunsTable {
  project_id: string;
  run_id: string;
  workflow_id: string;
  event: string;
  branch: string | null;
  sha: string;
  pull_requests: ColumnType<number[], string, string>;
  attempt: number;
  status: 'pending' | 'completed';
  conclusion: string | null;
  first_conclusion: string | null;
  created_at: Date;
  started_at: Date | null;
  completed_at: Date | null;
  failed_jobs: ColumnType<string[] | null, string | null, string | null>;
  detailed: Generated<boolean>;
}

/** A merged pull request, for the time from merge to release (migration 0251). */
interface QAMergesTable {
  project_id: string;
  number: number;
  merged_at: Date;
  sha: string | null;
}

/** A repository workflow and whether a tag push or a release starts it (migration 0251). */
interface QAWorkflowsTable {
  project_id: string;
  workflow_id: string;
  name: string;
  path: string;
  release_trigger: Generated<boolean>;
}

/** How far the daily metrics collection got in a project (migration 0251). */
interface QAMetricsStateTable {
  project_id: string;
  default_branch: string | null;
  attempts_known: Generated<boolean>;
  runs_since: Date | null;
  merges_since: Date | null;
  collected_at: Date | null;
  attempted_at: Date | null;
  error: string | null;
}

/** A session's numbers-only process report (migration 0252). */
interface SessionProcessReportsTable {
  session_id: string;
  project_id: string;
  outcome: 'merged' | 'closed' | 'deleted';
  pr_number: number | null;
  session_started_at: Date;
  pr_opened_at: Date | null;
  ended_at: Date;
  turns: number;
  idle_seconds: number;
  ci_as_of: Date | null;
  ci_runs: number;
  ci_failures: number;
  failure_kinds: ColumnType<Record<string, number>, string, string>;
  rework_rounds: number;
  ci_wait_seconds: number | null;
  created_at: Generated<Date>;
}

/** Repair supervision and per-project QA (migrations 0172 ff., 0234, 0248, 0250, 0251, 0252). */
export interface ProjectQADatabase {
  project_roles: ProjectRolesTable;
  qa_activity: QAActivityTable;
  qa_case_sessions: QACaseSessionsTable;
  qa_ci_runs: QACiRunsTable;
  qa_merges: QAMergesTable;
  qa_metrics_state: QAMetricsStateTable;
  qa_workflows: QAWorkflowsTable;
  session_process_reports: SessionProcessReportsTable;
  qa_issues: QAIssuesTable;
  repair_incidents: RepairIncidentsTable;
  qa_coordinator: QACoordinatorTable;
}
