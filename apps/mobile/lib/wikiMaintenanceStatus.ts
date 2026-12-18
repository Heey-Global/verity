// The line the Wiki's To review shows about its maintenance: when it last ran,
// what is waiting for it, and why it has not run yet.
import type { WikiMaintenanceStatus } from '@verity/mobile';

const DAY = 24 * 60 * 60 * 1000;

/** Why a run has not started, in the reader's terms. Unknown reasons say nothing. */
const WAITING: Record<string, string> = {
  busy: 'waits while agents are working',
  settling: 'waits for new material to settle',
  interval: 'runs at most once a day',
  sleeping: 'waits until the project is used again',
  state: 'waits until the project runs',
  no_wiki: 'set up the Wiki first',
  could_not_start: 'could not start, tries again',
};

function ago(iso: string, now: number): string {
  const days = Math.floor((now - Date.parse(iso)) / DAY);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${String(days)} days ago`;
}

/**
 * The subtitle of the maintenance row, or undefined when there is nothing to
 * say: no run yet and nothing waiting.
 */
export function wikiMaintenanceLine(
  status: WikiMaintenanceStatus,
  now: number = Date.now(),
): string | undefined {
  if (status.lastRunAt === null && status.open === 0) return undefined;
  const parts = [status.lastRunAt ? `Last run ${ago(status.lastRunAt, now)}` : 'No run yet'];
  if (status.open > 0)
    parts.push(`${String(status.open)} new ${status.open === 1 ? 'occasion' : 'occasions'}`);
  const waiting =
    status.open > 0 && status.waitingReason ? WAITING[status.waitingReason] : undefined;
  if (waiting) parts.push(waiting);
  return parts.join(' · ');
}
