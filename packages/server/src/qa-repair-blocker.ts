import type { ProjectRecord } from '@verity/store';
import { permitsBackgroundPr } from './pr-background-policy.js';

/**
 * Why QA is not repairing a failed case right now. The repair supervisor stops
 * at exactly these reasons before it claims a case, and the QA page names the
 * same one, so the page can never claim QA is about to repair a case the
 * supervisor would skip (docs/ci-supervision.md).
 */

/** The reasons that belong to the case itself, in the order both sides check them. */
const CASE_BLOCKERS = [
  'qa_off',
  'watching',
  'paused',
  'own_session',
  'unauthorized',
  // Before the brake, so a case out of tries still stops for the user while it holds.
  'exhausted',
  'brake',
  'fork',
  'branch_busy',
] as const;
type CaseBlockerKind = (typeof CASE_BLOCKERS)[number];

/** Every reason the page can name; the app keeps a label for each. */
export const QA_REPAIR_BLOCKERS = [...CASE_BLOCKERS, 'queued', 'next_review'] as const;
export type QARepairBlockerKind = (typeof QA_REPAIR_BLOCKERS)[number];

export type QARepairBlocker =
  | { kind: CaseBlockerKind }
  /** Every free repair slot goes to an earlier case; `ahead` more wait before this one. */
  | { kind: 'queued'; ahead: number }
  /** Nothing stands in the way; QA's next review decides at `at`. */
  | { kind: 'next_review'; at: string };

/** Whether the reason holds; a function runs only once every earlier reason passed. */
type Check = boolean | (() => boolean | Promise<boolean>);

/**
 * One check per reason. Keyed by reason, so a new reason does not compile until
 * the supervisor and the page both say when it holds. Only the supervisor knows
 * whether another session has the branch checked out.
 */
export type QARepairChecks = Record<Exclude<CaseBlockerKind, 'branch_busy'>, Check> & {
  branch_busy?: Check;
};

/**
 * The first reason that keeps QA from claiming the case, or null when QA may
 * claim it. Waiting for a free slot or for QA's next review are not decided
 * here: they depend on the other cases, not on this one.
 */
export async function repairBlocker(checks: QARepairChecks): Promise<QARepairBlocker | null> {
  for (const kind of CASE_BLOCKERS) {
    const check = checks[kind];
    if (check !== undefined && (typeof check === 'function' ? await check() : check))
      return { kind };
  }
  return null;
}

/**
 * Whether a repair can start in the project: the supervisor's background policy
 * (not paused, hidden or gone) and QA's review, which assigns repairs and skips
 * a project that is asleep or archived (qa-coordinator.ts).
 */
export function qaRepairsRunIn(project: ProjectRecord | undefined): boolean {
  return permitsBackgroundPr(project) && project?.state === 'active' && !project.archived;
}

/** Whether the pull request evidence says it comes from a fork. */
export function evidenceFork(evidence: string | undefined): boolean {
  try {
    return (JSON.parse(evidence ?? '{}') as { fork?: unknown }).fork === true;
  } catch {
    return false;
  }
}
