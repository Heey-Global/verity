import {
  qaCasePhases,
  type QAIssue,
  type QARepairBlocker,
  type QARepairBlockerKind,
} from '../project-qa-api.js';
import { clock, qaIssueLabel } from './qaRole.js';

// The QA page lists cases, not steps (docs/ci-supervision.md): the ones still
// open under "In progress", each with the phase it is in, and the settled ones
// of the last 30 days under "History". A check that flipped red and green ten
// times is one case with one row.

/** The four phases every case passes through, in order. */
export const QA_CASE_PHASES = ['Failed', 'Repairing', 'Checking', 'Green'] as const;

/** How far back the history reaches; the server keeps settled cases as long. */
export const QA_HISTORY_DAYS = 30;

export interface QAInProgressView {
  id: string;
  /** The pull request's title or the workflow's name, else its label. */
  title: string;
  subtitle: string;
  icon: 'pull-request' | 'workflow';
  /** Index into {@link QA_CASE_PHASES}. */
  phase: number;
}

export interface QAHistoryView extends Omit<QAInProgressView, 'phase'> {
  intent: 'ready' | 'needsSetup' | 'unknown';
}

const DAY_MS = 86_400_000;

function plural(n: number, one: string, many: string): string {
  return `${String(n)} ${n === 1 ? one : many}`;
}

/** "under a minute", "29 min", "2h 5m", "3 days": how long a case took. */
export function qaDuration(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return `${String(minutes)} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48)
    return minutes % 60 ? `${String(hours)}h ${String(minutes % 60)}m` : `${String(hours)}h`;
  return plural(Math.floor(hours / 24), 'day', 'days');
}

/** "Today", "Yesterday", "Mon" or "Nov 27": the day a case settled. */
export function qaDay(iso: string, now = Date.now()): string {
  const at = new Date(iso);
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(new Date(now)) - day(at)) / DAY_MS);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return at.toLocaleDateString('en', { weekday: 'short' });
  return at.toLocaleDateString('en', { month: 'short', day: 'numeric' });
}

function base(issue: QAIssue): Omit<QAInProgressView, 'phase'> {
  const label = qaIssueLabel(issue.key);
  return {
    id: issue.id,
    title: issue.title ?? label,
    subtitle: [issue.title ? label : null, issue.failing].filter(Boolean).join(' · '),
    icon: issue.key.startsWith('pr:') ? 'pull-request' : 'workflow',
  };
}

const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join(' · ');

/** Why nobody repairs a failed case, as the list says it; one for every reason the server sends. */
const BLOCKER_LABELS: Record<QARepairBlockerKind, (blocker: QARepairBlocker) => string> = {
  qa_off: () => 'QA is off in settings',
  watching: () => 'repairs are off, QA only watches',
  paused: () => 'the project isn’t running',
  brake: () => 'the emergency stop holds repairs',
  own_session: () => 'waiting for its session',
  unauthorized: () => 'QA may not repair in this project',
  exhausted: () => 'no tries left',
  fork: () => 'fork PR, QA can’t push here',
  branch_busy: () => 'its branch is in use in a session',
  queued: ({ ahead }) => (ahead ? `queued, ${String(ahead)} ahead` : 'queued, next in line'),
  next_review: ({ at }) => (at ? `QA looks at it at ${clock(at)}` : 'QA looks at it next'),
};

/** The reason in the list's words. */
export function qaBlockerLabel(blocker: QARepairBlocker): string {
  return BLOCKER_LABELS[blocker.kind](blocker);
}

/**
 * Where an open case stands, as the server sees it: the live revision decides,
 * so checks that came back red after a try show the case failed again, with the
 * reason nobody repairs it yet. Older servers send no stage; their cases keep
 * the estimate from tries and work in progress.
 */
export function qaInProgressView(issue: QAIssue): QAInProgressView {
  const view = base(issue);
  const tries = `try ${String(Math.max(1, issue.roundsUsed))} of ${String(issue.roundsAllowed)}`;
  const stage = issue.stage;
  if (!stage) return estimatedView(issue, view, tries);
  const phase = qaCasePhases.indexOf(stage.phase);
  const after = issue.roundsUsed > 0 ? tries : null;
  switch (stage.phase) {
    case 'repairing':
      return {
        ...view,
        phase,
        subtitle: join(
          view.subtitle,
          `${issue.originSessionId ? 'its session' : 'QA'} repairs, ${tries}`,
        ),
      };
    case 'checking':
      return {
        ...view,
        phase,
        subtitle: join(view.subtitle, after ? `checks running after ${after}` : 'checks running'),
      };
    case 'green':
      return { ...view, phase, subtitle: join(view.subtitle, 'checks pass') };
    case 'failed':
      return {
        ...view,
        phase,
        subtitle: join(
          view.subtitle,
          after ? `failed after ${after}` : null,
          stage.blocker ? qaBlockerLabel(stage.blocker) : null,
        ),
      };
  }
}

/** The estimate for servers without a stage. */
function estimatedView(
  issue: QAIssue,
  view: Omit<QAInProgressView, 'phase'>,
  tries: string,
): QAInProgressView {
  const who = issue.originSessionId ? 'its session' : 'QA';
  if (issue.repairing)
    return { ...view, phase: 1, subtitle: join(view.subtitle, `${who} repairs, ${tries}`) };
  if (issue.roundsUsed > 0)
    return { ...view, phase: 2, subtitle: join(view.subtitle, `checks decide after ${tries}`) };
  if (issue.originSessionId)
    return { ...view, phase: 1, subtitle: join(view.subtitle, 'its session repairs it') };
  return { ...view, phase: 0, subtitle: join(view.subtitle, 'waiting for a repair') };
}

/** The cases still open, newest failure first; stopped ones wait under "Needs you". */
export function qaInProgress(issues: readonly QAIssue[]): QAInProgressView[] {
  return issues
    .filter((issue) => issue.state === 'open')
    .sort((a, b) => Date.parse(b.detectedAt) - Date.parse(a.detectedAt))
    .map(qaInProgressView);
}

/** How a settled case ended, on the day it ended. */
export function qaHistoryView(issue: QAIssue, now = Date.now()): QAHistoryView {
  const view = base(issue);
  const day = qaDay(issue.updatedAt, now);
  const tries = plural(issue.roundsUsed, 'try', 'tries');
  const revisions = issue.incidents > 1 ? `failed on ${String(issue.incidents)} revisions` : null;
  if (issue.state === 'resolved') {
    const by =
      issue.roundsUsed > 0
        ? issue.originSessionId
          ? `by its session, ${tries}`
          : `QA repair, ${tries}`
        : issue.originSessionId
          ? 'by its session'
          : 'without a repair';
    const took = qaDuration(Date.parse(issue.updatedAt) - Date.parse(issue.detectedAt));
    return { ...view, intent: 'ready', subtitle: join(day, revisions, `fixed in ${took}`, by) };
  }
  if (issue.state === 'taken_over')
    return {
      ...view,
      intent: 'needsSetup',
      subtitle: join(day, issue.roundsUsed ? `stopped after ${tries}` : null, 'you took over'),
    };
  return {
    ...view,
    intent: 'unknown',
    subtitle: join(
      day,
      issue.key.startsWith('pr:')
        ? 'put off until the pull request changes'
        : 'put off until the next revision',
    ),
  };
}

/** The settled cases of the last {@link QA_HISTORY_DAYS} days, newest first, with a count line. */
export function qaHistory(
  issues: readonly QAIssue[],
  now = Date.now(),
): { cases: QAHistoryView[]; summary: string } {
  const since = now - QA_HISTORY_DAYS * DAY_MS;
  const settled = issues
    .filter(
      (issue) =>
        issue.state === 'resolved' || issue.state === 'taken_over' || issue.state === 'deferred',
    )
    .filter((issue) => Date.parse(issue.updatedAt) >= since)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const fixed = settled.filter((issue) => issue.state === 'resolved').length;
  return {
    cases: settled.map((issue) => qaHistoryView(issue, now)),
    summary: `${plural(settled.length, 'case', 'cases')} · ${String(fixed)} fixed`,
  };
}
