import type { RepairIncident } from '@verity/store';
import type { QARepairBlocker } from './qa-repair-blocker.js';

/** The four phases every case passes through, as the QA page's phase bar shows them. */
export type QACasePhase = 'failed' | 'repairing' | 'checking' | 'green';

/** Where an open case stands, and why nobody repairs it while it has failed. */
export interface QACaseStage {
  phase: QACasePhase;
  /** Set only in the failed phase. */
  blocker: QARepairBlocker | null;
}

/** How often the supervisor sweeps; QA reviews each project right after a sweep. */
export const QA_REVIEW_INTERVAL_MS = 120_000;

/**
 * The phase from the case's incidents, newest first. The live incident decides:
 * red checks are failed again even after a try, and only a try that ended without
 * a verdict yet, or a newer revision whose checks still run, is checking.
 */
export function casePhase(
  incidents: readonly Pick<RepairIncident, 'state' | 'owner_session_id'>[],
): QACasePhase {
  if (incidents.some((incident) => incident.owner_session_id !== null)) return 'repairing';
  const live = incidents.find((i) => i.state !== 'resolved' && i.state !== 'superseded');
  switch (live?.state ?? incidents[0]?.state) {
    case 'working':
      return 'repairing';
    case 'verifying':
    case 'awaiting_merge':
    case 'superseded':
      return 'checking';
    case 'resolved':
      return 'green';
    default:
      return 'failed';
  }
}

/**
 * The reason a failed case waits when nothing about the case itself stands in
 * the way: the free repair slots go to earlier cases first, and a case that gets
 * one waits for QA's next review.
 */
export function waitingBlocker(input: {
  /** Repairs and assignments running in the project now. */
  running: number;
  capacity: number;
  /** Failed cases free to repair that were detected before this one. */
  earlier: number;
  /** When QA last read the project's checks; its review follows. */
  checkedAt: string | null;
  now: number;
}): QARepairBlocker {
  const free = Math.max(0, input.capacity - input.running);
  if (input.earlier >= free) return { kind: 'queued', ahead: input.earlier - free };
  const checked = input.checkedAt ? Date.parse(input.checkedAt) : Number.NaN;
  const at = Number.isFinite(checked) ? checked + QA_REVIEW_INTERVAL_MS : input.now;
  return { kind: 'next_review', at: new Date(Math.max(at, input.now)).toISOString() };
}
