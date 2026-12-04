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

/** What comes next for a failed case, by the reason nobody repairs it yet. */
const NEXT_WHEN_BLOCKED: Record<QARepairBlockerKind, (blocker: QARepairBlocker) => string> = {
  qa_off: () => 'Nothing until QA is switched on in settings.',
  watching: () => 'Nothing. Repairs are off, QA only watches this project.',
  paused: () => 'Nothing while the project isn’t running.',
  brake: () => 'Nothing until an administrator releases the emergency stop.',
  own_session: () => 'The session that opened the pull request repairs it.',
  unauthorized: () => 'Nothing. QA may not repair in this project.',
  exhausted: () => 'Nothing. No tries are left.',
  fork: () => 'Nothing. The pull request comes from a fork QA can’t push to.',
  branch_busy: () => 'QA waits until the session using its branch is done.',
  queued: ({ ahead }) =>
    ahead
      ? `QA repairs it once a slot is free, ${String(ahead)} ahead.`
      : 'QA repairs it once a slot is free, next in line.',
  next_review: ({ at }) =>
    at ? `QA starts a repair at ${clock(at)}.` : 'QA starts a repair at its next look.',
};

/**
 * The case page's one sentence on what happens next, after "Next:"; null when
 * the case is fixed or an older server sends too little to say.
 */
export function qaNextStep(issue: QAIssue): string | null {
  const tries = `try ${String(Math.max(1, issue.roundsUsed))} of ${String(issue.roundsAllowed)}`;
  const who = issue.originSessionId ? 'Its session' : 'QA';
  switch (issue.state) {
    case 'needs_you':
      return 'Your answer. QA does nothing until then.';
    case 'deferred':
      return issue.key.startsWith('pr:')
        ? 'QA looks again when the pull request changes.'
        : 'QA looks again at the next revision.';
    case 'taken_over':
      return 'Nothing from QA. You took it over.';
    case 'resolved':
      return null;
    case 'open':
      break;
  }
  const stage = issue.stage;
  if (!stage) return null;
  switch (stage.phase) {
    case 'repairing':
      return `${who} is repairing it, ${tries}.`;
    case 'checking':
      return issue.roundsUsed > 0
        ? `The checks decide whether ${tries} worked.`
        : 'The checks of the new revision decide.';
    case 'green':
      return 'QA closes the case at its next look.';
    case 'failed':
      return stage.blocker
        ? NEXT_WHEN_BLOCKED[stage.blocker.kind](stage.blocker)
        : 'QA starts a repair at its next look.';
  }
}

/** Where a case of any state stands on the phase bar; -1 when it left the bar. */
export function qaCasePhase(issue: QAIssue): number {
  if (issue.state === 'open') return qaInProgressView(issue).phase;
  if (issue.state === 'resolved') return QA_CASE_PHASES.indexOf('Green');
  if (issue.state === 'needs_you') return QA_CASE_PHASES.indexOf('Failed');
  return -1;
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

/**
 * A settled case green again without a repair by QA or its session. A fix pushed
 * by hand looks the same; Verity cannot tell it apart.
 */
function fixedOnItsOwn(issue: QAIssue): boolean {
  return issue.state === 'resolved' && issue.roundsUsed === 0 && !issue.originSessionId;
}

/**
 * The settled cases of the last {@link QA_HISTORY_DAYS} days, newest first. Only
 * cases someone worked on (QA, the session that owns the pull request, or the
 * user) get a row of their own; the ones that turned green by themselves are
 * gathered in `quiet`, behind one row the page can open.
 */
export function qaHistory(
  issues: readonly QAIssue[],
  now = Date.now(),
): { cases: QAHistoryView[]; quiet: QAHistoryView[]; summary: string } {
  const since = now - QA_HISTORY_DAYS * DAY_MS;
  const settled = issues
    .filter(
      (issue) =>
        issue.state === 'resolved' || issue.state === 'taken_over' || issue.state === 'deferred',
    )
    .filter((issue) => Date.parse(issue.updatedAt) >= since)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const quiet = settled.filter(fixedOnItsOwn);
  const repaired = settled.filter(
    (issue) => issue.state === 'resolved' && !fixedOnItsOwn(issue),
  ).length;
  return {
    cases: settled
      .filter((issue) => !fixedOnItsOwn(issue))
      .map((issue) => qaHistoryView(issue, now)),
    quiet: quiet.map((issue) => qaHistoryView(issue, now)),
    summary: [
      plural(settled.length, 'case', 'cases'),
      repaired ? `${String(repaired)} repaired` : null,
      quiet.length ? qaFixedOnTheirOwn(quiet.length) : null,
    ]
      .filter(Boolean)
      .join(' · '),
  };
}

/** "41 fixed on their own": the cases that turned green without anyone. */
export function qaFixedOnTheirOwn(count: number): string {
  return `${String(count)} fixed on ${count === 1 ? 'its' : 'their'} own`;
}
