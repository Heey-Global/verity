/**
 * What a `verity_diagnostics` approval card says, in words a person who has never
 * seen the server's diagnostics schema can decide on.
 *
 * The request only ever narrows a read: a time window, optionally one session or one
 * project. Shown as raw JSON, the operator sees `"runtime": {"since": …}` in UTC and
 * has to guess what is being read and whether anything changes. So the card names
 * the window in the device's local time and says plainly what is read and what is not.
 *
 * Null for any field the server's `diagnosticsRequestSchema` does not know, so the
 * card falls back to the raw input rather than a confident summary of a shape it did
 * not understand.
 */
export interface DiagnosticsApprovalSummary {
  title: string;
  /** The time window, already in local time, e.g. "14 Dec, 22:25–22:33". */
  period: string;
  /** One line per narrowing the request adds beyond the server-wide snapshot. */
  scope: string[];
  /** What approving reads and what it leaves alone. */
  explanation: string;
}

export const DIAGNOSTICS_APPROVAL_TITLE = 'Let the agent check the server status?';

export const DIAGNOSTICS_APPROVAL_EXPLANATION =
  'Reads the server version, whether everything is running, memory and disk use, and recent errors. Nothing is changed. Passwords, secrets and chat contents are not included.';

const FIELDS: ReadonlySet<string> = new Set([
  'sessionId',
  'projectId',
  'runtime',
  'matrixEvent',
  'checkoutReviewOffset',
]);

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function optionalText(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function instant(value: unknown): Date | null | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatter(timeZone: string | undefined, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat('en-GB', { ...(timeZone ? { timeZone } : {}), ...options });
}

/** The window as one phrase in local time; the server's default is the last hour. */
function periodText(since: Date | undefined, until: Date | undefined, timeZone?: string): string {
  const day = formatter(timeZone, { day: 'numeric', month: 'short' });
  const time = formatter(timeZone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  if (since === undefined && until === undefined) return 'The last hour';
  if (since === undefined && until !== undefined)
    return `The hour before ${day.format(until)}, ${time.format(until)}`;
  if (since !== undefined && until === undefined)
    return `From ${day.format(since)}, ${time.format(since)} until now`;
  const from = since as Date;
  const to = until as Date;
  return day.format(from) === day.format(to)
    ? `${day.format(from)}, ${time.format(from)}–${time.format(to)}`
    : `${day.format(from)}, ${time.format(from)} – ${day.format(to)}, ${time.format(to)}`;
}

export function diagnosticsApprovalSummary(
  input: unknown,
  options: { timeZone?: string } = {},
): DiagnosticsApprovalSummary | null {
  const fields = record(input);
  if (fields === null || Object.keys(fields).some((key) => !FIELDS.has(key))) return null;
  const sessionId = optionalText(fields.sessionId);
  const projectId = optionalText(fields.projectId);
  if (sessionId === null || projectId === null) return null;

  const offset = fields.checkoutReviewOffset;
  if (offset !== undefined) {
    if (
      !projectId ||
      typeof offset !== 'number' ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset > 1023 ||
      Object.keys(fields).some((key) => key !== 'projectId' && key !== 'checkoutReviewOffset')
    )
      return null;
    return {
      title: 'Review unclaimed checkouts?',
      period: 'Current checkout status',
      scope: [`Project: ${projectId}`, `Starting offset: ${offset}`],
      explanation:
        'Checks up to five checkouts for local work, remote commits and disk usage. Nothing is changed. Retirement requires separate approval.',
    };
  }

  let since: Date | undefined;
  let until: Date | undefined;
  if (fields.runtime !== undefined) {
    const runtime = record(fields.runtime);
    if (runtime === null || Object.keys(runtime).some((key) => key !== 'since' && key !== 'until'))
      return null;
    const from = instant(runtime.since);
    const to = instant(runtime.until);
    if (from === null || to === null) return null;
    since = from;
    until = to;
  }

  const scope: string[] = [];
  if (sessionId !== undefined) scope.push(`Also the errors of session ${sessionId}`);
  if (fields.matrixEvent !== undefined) {
    const event = record(fields.matrixEvent);
    const eventId = event === null ? null : optionalText(event.eventId);
    if (
      event === null ||
      typeof eventId !== 'string' ||
      Object.keys(event).some(
        (key) => key !== 'accountId' && key !== 'sourceId' && key !== 'eventId',
      ) ||
      typeof optionalText(event.accountId) !== 'string' ||
      typeof optionalText(event.sourceId) !== 'string'
    )
      return null;
    scope.push(
      `Delivery status of Matrix message ${eventId} (account ${String(event.accountId)}, source ${String(event.sourceId)})`,
    );
  }
  if (projectId !== undefined) scope.push(`Matrix import status of project ${projectId}`);

  return {
    title: DIAGNOSTICS_APPROVAL_TITLE,
    period: periodText(since, until, options.timeZone),
    scope,
    explanation: DIAGNOSTICS_APPROVAL_EXPLANATION,
  };
}
