/**
 * Why QA is not repairing a failed case right now. The repair supervisor stops
 * at exactly these reasons before it claims a case, and the QA page names the
 * same one, so the page can never claim QA is about to repair a case the
 * supervisor would skip (docs/ci-supervision.md).
 */

/** Every reason, in the order the supervisor checks them; the app keeps a label for each. */
export const QA_REPAIR_BLOCKERS = [
  'qa_off',
  'watching',
  'paused',
  'brake',
  'own_session',
  'unauthorized',
  'exhausted',
  'fork',
  'branch_busy',
  'queued',
  'next_review',
] as const;
export type QARepairBlockerKind = (typeof QA_REPAIR_BLOCKERS)[number];

export type QARepairBlocker =
  | { kind: Exclude<QARepairBlockerKind, 'queued' | 'next_review'> }
  /** Every repair slot is taken; `ahead` failed cases come first. */
  | { kind: 'queued'; ahead: number }
  /** Nothing stands in the way; QA's next review decides at `at`. */
  | { kind: 'next_review'; at: string };

/** What the supervisor knows about a case before it claims it. */
export interface QARepairFacts {
  /** QA is switched on in system settings. */
  qaEnabled: boolean;
  /** The project's QA mode; only `automatic` repairs on its own. */
  mode: string | null;
  /** The project may run background work: not paused, hidden or gone. */
  projectRunning: boolean;
  /** The emergency brake holds every new repair. */
  braked: boolean;
  /** A session of the project owns the pull request and repairs it itself. */
  ownSession: boolean;
  /** The sponsor may still run agents in the project. */
  authorized: boolean;
  roundsUsed: number;
  roundsAllowed: number;
  /** The pull request comes from a fork QA cannot push to. */
  fork: boolean;
  /** Another session has the pull request's branch checked out. */
  branchBusy?: boolean;
}

/**
 * The first reason that keeps QA from claiming the case, or null when QA may
 * claim it. Waiting for a free slot or for QA's next review are not decided
 * here: they depend on the other cases, not on this one.
 */
export function repairBlocker(facts: QARepairFacts): QARepairBlocker | null {
  if (!facts.qaEnabled) return { kind: 'qa_off' };
  if (facts.mode !== 'automatic') return { kind: 'watching' };
  if (!facts.projectRunning) return { kind: 'paused' };
  if (facts.braked) return { kind: 'brake' };
  if (facts.ownSession) return { kind: 'own_session' };
  if (!facts.authorized) return { kind: 'unauthorized' };
  if (facts.roundsUsed >= facts.roundsAllowed) return { kind: 'exhausted' };
  if (facts.fork) return { kind: 'fork' };
  if (facts.branchBusy) return { kind: 'branch_busy' };
  return null;
}

/** Whether the pull request evidence says it comes from a fork. */
export function evidenceFork(evidence: string | undefined): boolean {
  try {
    return (JSON.parse(evidence ?? '{}') as { fork?: unknown }).fork === true;
  } catch {
    return false;
  }
}
