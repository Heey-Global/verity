import type { ProjectQASummary, QAActivity } from '../project-qa-api.js';

/**
 * The states of a project's QA row (docs/ci-supervision.md): it needs you, it
 * watches failing work, or all is clear. `access` replaces green when a source
 * cannot be read; paused and off make no claim about the project.
 */
export type QARowState = 'needsYou' | 'watching' | 'clear' | 'access' | 'paused' | 'off';
type QASourceIntent = 'ready' | 'needsSetup' | 'optional' | 'unknown';

export interface QARowView {
  state: QARowState;
  subtitle: string;
  /** PRs and CI as read at the last check; empty when QA makes no claim. */
  sources: { label: string; intent: QASourceIntent }[];
  /** "Checked 08:12", only after a fresh, complete check. */
  checked: string | null;
}

/** A check older than this cannot vouch for a green row (sweeps run every 2 min). */
export const QA_FRESH_MS = 10 * 60_000;
const UNREADABLE = new Set(['unavailable', 'access-revoked', 'pending']);

/** "05:37": the time of day, on the device's clock. */
export function clock(iso: string): string {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function plural(n: number, one: string, many: string): string {
  return `${String(n)} ${n === 1 ? one : many}`;
}

/** What QA does right now, in a few words: its own repair first, then who owns the rest. */
function watching(summary: ProjectQASummary): string {
  const failing = summary.failingPullRequests + summary.failingWorkflows;
  const parts: string[] = [];
  if (summary.qaRepair)
    parts.push(
      `Repairing ${qaIssueLabel(summary.qaRepair.key)} · try ${String(Math.max(1, summary.qaRepair.tries))} of ${String(summary.qaRepair.allowed)}`,
    );
  if (summary.withSessions > 0)
    parts.push(`${plural(summary.withSessions, 'PR', 'PRs')} with their sessions`);
  const rest = failing - summary.withSessions - (summary.qaRepair ? 1 : 0);
  if (rest > 0)
    parts.push(parts.length ? `${String(rest)} more failing` : `${String(rest)} failing`);
  return parts.length ? parts.join(' · ') : 'Waiting for the next check';
}

/**
 * What the QA row says. Green only after a fresh and complete check of every
 * source; an unreadable or stale source shows "Check access" instead, and a
 * paused or switched-off QA states nothing about the project.
 */
export function qaRowView(summary: ProjectQASummary, now = Date.now()): QARowView {
  if (summary.mode === 'off')
    return { state: 'off', subtitle: 'Off for this project', sources: [], checked: null };
  if (summary.mode === 'paused')
    return { state: 'paused', subtitle: 'Paused · not watching', sources: [], checked: null };
  const fresh = summary.checkedAt !== null && now - Date.parse(summary.checkedAt) < QA_FRESH_MS;
  const prsReadable = fresh && !UNREADABLE.has(summary.health);
  const ciReadable = prsReadable && summary.health !== 'workflow-monitoring-unsupported';
  const source = (name: string, readable: boolean, failing: number) =>
    !readable
      ? { label: `${name} unreadable`, intent: 'unknown' as const }
      : failing > 0
        ? { label: `${name} ${String(failing)}`, intent: 'needsSetup' as const }
        : { label: `${name} ok`, intent: 'ready' as const };
  const sources = [
    source('PRs', prsReadable, summary.failingPullRequests),
    source('CI', ciReadable, summary.failingWorkflows),
  ];
  const checked = fresh ? `Checked ${clock(summary.checkedAt!)}` : null;
  if (summary.needsYou > 0) {
    const first = summary.stopped[0];
    return {
      state: 'needsYou',
      subtitle:
        summary.needsYou === 1 && first
          ? qaIssueTitle(first.key, first.title)
          : plural(summary.needsYou, 'decision', 'decisions'),
      sources,
      checked,
    };
  }
  if (!prsReadable || !ciReadable)
    return {
      state: 'access',
      subtitle: !fresh
        ? summary.checkedAt
          ? `Not checked since ${clock(summary.checkedAt)}`
          : 'Not checked yet'
        : !prsReadable
          ? "Can't read pull requests"
          : "Can't read Actions",
      sources,
      checked: null,
    };
  const busy =
    summary.repairing > 0 ||
    summary.open > 0 ||
    summary.failingPullRequests + summary.failingWorkflows > 0;
  return busy
    ? { state: 'watching', subtitle: watching(summary), sources, checked }
    : { state: 'clear', subtitle: checked!, sources, checked };
}

/** "PR #88", "Workflow ci": an issue's resource as people read it. */
export function qaIssueLabel(key: string): string {
  if (key.startsWith('pr:')) return `PR #${key.slice(3)}`;
  if (key.startsWith('workflow:')) return `Workflow ${key.slice(9)}`;
  return key;
}

/** "PR #85 “Bump x-wing to 0.4”": the label with the title people recognize. */
export function qaIssueTitle(key: string, title: string | null | undefined): string {
  const label = qaIssueLabel(key);
  if (!title) return label;
  // A workflow's name is usually its label already.
  if (key.startsWith('workflow:') && label.toLowerCase().includes(title.toLowerCase()))
    return label;
  return `${label} “${title}”`;
}

const REASONS: Record<string, string> = {
  'rounds-exhausted': 'QA tried and it still fails.',
  'beyond-mandate': 'This needs more than QA may change on its own.',
  'emergency-brake': 'QA paused all repairs.',
};

/** Why QA stopped, for the issue and the Home item. */
export function qaStopReason(reason: string | null): string {
  return (reason && REASONS[reason]) ?? 'QA needs your decision.';
}

/** The answers to a stopped issue, in plain words. */
export const QA_DECISION_LABELS = {
  another_round: 'Try again',
  take_over: 'Take over',
  defer: 'Later',
} as const;

const DECIDED: Record<string, string> = {
  another_round: 'You asked QA to try again',
  take_over: 'You took it over',
  defer: 'You put it off until it changes',
  repair_now: 'You asked QA to repair it now',
};

/** "09:13", "Yesterday 18:20" or "Mon 18:20": when a step happened. */
export function qaWhen(iso: string, now = Date.now()): string {
  const at = new Date(iso);
  const today = new Date(now);
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(today) - day(at)) / 86_400_000);
  const time = clock(iso);
  if (days <= 0) return time;
  if (days === 1) return `Yesterday ${time}`;
  if (days < 7) return `${at.toLocaleDateString('en', { weekday: 'short' })} ${time}`;
  return at.toLocaleDateString('en', { month: 'short', day: 'numeric' });
}

export interface QAActivityView {
  title: string;
  subtitle: string;
  icon: 'pull-request' | 'workflow' | 'fixed' | 'needs-you' | 'decided';
  intent: 'ready' | 'needsSetup' | 'transient' | 'unknown';
}

/** One step of QA's activity in plain words. */
export function qaActivityView(entry: QAActivity, now = Date.now()): QAActivityView {
  const what = qaIssueTitle(entry.key, entry.title);
  const when = qaWhen(entry.at, now);
  const icon = entry.key.startsWith('pr:') ? ('pull-request' as const) : ('workflow' as const);
  const session = entry.sessionName ? `“${entry.sessionName}”` : 'its session';
  switch (entry.kind) {
    case 'failed':
      return {
        title: `${what} failed`,
        subtitle:
          entry.sessionId || entry.owned
            ? `${when} · ${session} is fixing it, QA watches`
            : `${when} · no session owns it, QA takes care of it`,
        icon,
        intent: 'unknown',
      };
    case 'repair_started': {
      const [tried, allowed] = (entry.detail ?? '').split('/');
      return {
        title: `QA started repairing ${qaIssueLabel(entry.key)}`,
        subtitle: `${when} · try ${tried || '1'}${allowed ? ` of ${allowed}` : ''}${entry.sessionName ? ` in ${session}` : ''}`,
        icon,
        intent: 'transient',
      };
    }
    case 'fixed':
      return {
        title: `${what} is green again`,
        subtitle: `${when} · ${entry.sessionId || entry.owned ? `fixed by ${session}` : 'checks pass'}`,
        icon: 'fixed',
        intent: 'ready',
      };
    case 'needs_you':
      return {
        title: `${what} needs you`,
        subtitle: `${when} · ${qaStopReason(entry.detail)}`,
        icon: 'needs-you',
        intent: 'needsSetup',
      };
    case 'decided':
      return {
        title: DECIDED[entry.detail ?? ''] ?? 'You answered QA',
        subtitle: `${when} · ${qaIssueLabel(entry.key)}`,
        icon: 'decided',
        intent: 'unknown',
      };
  }
}
