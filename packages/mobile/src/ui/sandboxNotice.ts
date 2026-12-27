/**
 * The pure part of how the Sandbox page reports something that went wrong: one
 * short line for the card, and the detail behind it. The server reports these
 * as text, so the figures are read out of that text. A message this module does
 * not recognize — from an older or a newer server — still yields a notice with
 * the message as its detail; only the figures are then absent.
 */
export type SandboxNoticeKind =
  | 'rebuild'
  | 'update'
  /** An automatic update failed earlier and is being tried again. */
  | 'updateRetry'
  | 'start'
  | 'action'
  | 'warning'
  | 'localNetwork'
  | 'verification';

/** One part of the storage a refused operation would have needed. */
interface SandboxStoragePart {
  label: string;
  gib: number;
}

export interface SandboxStorageShortfall {
  availableGiB: number;
  /** Everything admission asked for: estimated growth and the reserve kept free. */
  neededGiB: number;
  parts: SandboxStoragePart[];
  /** What cleanup removed before the operation was refused, when the server said. */
  reclaimed?: { containers: number; images: number; buildCacheGiB: number };
}

export interface SandboxNotice {
  kind: SandboxNoticeKind;
  title: string;
  /** A few words naming the cause, when it was recognized. */
  reason?: string;
  occurredAt?: Date;
  /** One or two sentences for the detail sheet. */
  summary: string;
  storage?: SandboxStorageShortfall;
  /** The server's message, unchanged. */
  detail: string;
}

const GiB = 1024 ** 3;

const TITLES: Record<SandboxNoticeKind, string> = {
  rebuild: 'Rebuild failed',
  update: 'Update failed',
  updateRetry: 'Retrying after a failed update',
  start: 'Start failed',
  action: 'Action failed',
  warning: 'Sandbox warning',
  localNetwork: 'Local network block missing',
  verification: 'Verification outdated',
};

const PART_LABELS: Array<[RegExp, string]> = [
  [/^this operation$/u, 'This operation'],
  [/^the image build in progress$/u, 'Image build in progress'],
  [/^earlier build attempts$/u, 'Earlier build attempts'],
  [/^dependency operations$/u, 'Dependency installs'],
];

const integer = (text: string | undefined): number | undefined => {
  const value = text === undefined ? Number.NaN : Number(text);
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
};

/**
 * The text between the first `start` and the next `end`, when both are there
 * and something is between them. Plain searches rather than a pattern with a
 * wildcard: the message comes from a server, and such a pattern takes quadratic
 * time on a long message that repeats its opening words.
 */
function between(message: string, start: string, end: string): string | undefined {
  const from = message.indexOf(start);
  if (from < 0) return undefined;
  const to = message.indexOf(end, from + start.length);
  return to > from + start.length ? message.slice(from + start.length, to) : undefined;
}

/** Reads the figures of a build storage refusal, or nothing when it is not one. */
export function parseStorageShortfall(message: string): SandboxStorageShortfall | undefined {
  const refusal =
    /Build storage admission rejected: available (\d+) GiB and \d+ free inodes; requires (\d+) GiB estimated growth plus (\d+) GiB reserve and \d+ free inodes\./u.exec(
      message,
    );
  const [availableGiB, growthGiB, reserveGiB] = [1, 2, 3].map((index) => integer(refusal?.[index]));
  if (availableGiB === undefined || growthGiB === undefined || reserveGiB === undefined)
    return undefined;

  let parts: SandboxStoragePart[] = [];
  const breakdown = between(message, 'Estimated growth: ', '.');
  if (breakdown !== undefined) {
    for (const entry of breakdown.split(', ')) {
      const match = /^(\d+) GiB for (.+)$/u.exec(entry);
      const gib = integer(match?.[1]);
      const label = PART_LABELS.find(([pattern]) => pattern.test(match?.[2] ?? ''))?.[1];
      // A part this app cannot name still counts; it keeps the server's words.
      if (gib !== undefined) parts.push({ label: label ?? match?.[2] ?? 'Other', gib });
    }
  } else {
    // Servers before the breakdown reported the total and, separately, what
    // dependency operations and unconfirmed earlier attempts held of it.
    const dependencyBytes = integer(/Dependency operations hold (\d+) bytes/u.exec(message)?.[1]);
    const dependencies = dependencyBytes === undefined ? 0 : Math.ceil(dependencyBytes / GiB);
    const earlier = integer(/ (\d+) GiB of that is held by \d+ earlier/u.exec(message)?.[1]) ?? 0;
    const operation = growthGiB - dependencies - earlier;
    // Rounded figures that do not add up are not presented as a breakdown.
    if (operation >= 0 && (dependencies > 0 || earlier > 0))
      parts = [
        { label: 'This operation', gib: operation },
        ...(earlier > 0 ? [{ label: 'Earlier build attempts', gib: earlier }] : []),
        ...(dependencies > 0 ? [{ label: 'Dependency installs', gib: dependencies }] : []),
      ];
  }
  if (parts.length === 1 && parts[0]!.label === 'This operation') parts = [];
  if (parts.length === 0) parts = [{ label: 'This operation', gib: growthGiB }];
  parts.push({ label: 'Kept free as reserve', gib: reserveGiB });

  const reclamation = between(message, 'Reclamation removed ', ' GiB of build cache.');
  const removed = /^(\d+) container\(s\) and (\d+) image\(s\)/u.exec(reclamation ?? '');
  const containers = integer(removed?.[1]);
  const images = integer(removed?.[2]);
  const cache = reclamation?.slice(reclamation.lastIndexOf(', plus ') + ', plus '.length) ?? '';
  const buildCacheGiB =
    reclamation?.includes(', plus ') && /^\d+(?:\.\d+)?$/u.test(cache) ? Number(cache) : Number.NaN;
  return {
    availableGiB,
    // The sum of the parts as shown: each is rounded up on its own, so the
    // server's rounded total can be a little less than what the rows add up to.
    neededGiB: parts.reduce((sum, part) => sum + part.gib, 0),
    parts,
    ...(containers !== undefined && images !== undefined && Number.isFinite(buildCacheGiB)
      ? { reclaimed: { containers, images, buildCacheGiB } }
      : {}),
  };
}

/** `failed at 2026-12-14 17:10 UTC`, as the server stamps a failed image build. */
function stampedTime(message: string): Date | undefined {
  const stamp = /failed at (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC/u.exec(message);
  if (!stamp) return undefined;
  const at = new Date(`${stamp[1]}T${stamp[2]}:00Z`);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

/** How the server opens a failed image build. Servers released before the
 *  sandbox naming wrote "devcontainer build failed", and projects keep that
 *  stored warning until their next build, so both spellings still count. */
const STAMPED_BUILD_FAILURE =
  /^(?:Sandbox image|devcontainer) build failed at \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC:/u;
const BUILD_FAILURE_PREFIX = /^(?:Sandbox image|devcontainer) build failed(?: at [^:]+ UTC)?: /u;

/** The first sentence of a message, cut to `limit` characters. */
function firstSentence(message: string, limit = 220): string {
  const sentence = /^.*?[.!?](?=\s|$)/su.exec(message.trim())?.[0] ?? message.trim();
  return sentence.length > limit ? `${sentence.slice(0, limit - 1)}…` : sentence;
}

/** A server warning is a failed rebuild when it carries the time stamp the
 *  server puts on exactly that failure; the sandbox then still runs its previous
 *  image. Anything else — a build that failed during a start or an update
 *  included — is reported as the warning it is, without a rebuild to retry. */
export function sandboxWarningKind(message: string): SandboxNoticeKind {
  return STAMPED_BUILD_FAILURE.test(message) ? 'rebuild' : 'warning';
}

/** The sandbox could not start because the server's network protection service did not
 * answer. Servers before 4.143 reported the failed host command itself. */
export function networkProtectionUnreachable(message: string | null | undefined): boolean {
  return (
    !!message &&
    (message.includes('Network protection service is unreachable') ||
      /Host control [a-z-]+ failed \((?:socket_missing|service_unreachable)\)/u.test(message))
  );
}

function mentionsBusySession(message: string): boolean {
  return message.split(/[\r\n\u2028\u2029]/u).some((line) => {
    const text = line.toLowerCase();
    const start = text.indexOf('session ');
    return (
      text.includes('turn is still running') ||
      (start >= 0 && text.includes('busy', start + 'session '.length))
    );
  });
}

/**
 * Describes one sandbox problem. `running` is whether the sandbox is usable
 * right now: a refused rebuild or update leaves it as it was, and saying so is
 * what tells the reader that nothing is broken.
 */
export function sandboxNotice(
  kind: SandboxNoticeKind,
  message: string,
  options: { running?: boolean; occurredAt?: Date } = {},
): SandboxNotice {
  const storage = parseStorageShortfall(message);
  const explanation = networkProtectionUnreachable(message)
    ? 'The firewall on your server isn’t responding.'
    : /upstream unavailable/i.test(message)
      ? 'The sandbox service is temporarily unavailable.'
      : /internal error/i.test(message)
        ? 'Verity couldn’t complete the sandbox operation.'
        : mentionsBusySession(message)
          ? 'A session is still running. Wait for it to finish or stop it first.'
          : /running dev server/i.test(message)
            ? 'A dev server is still running. Stop it before changing the sandbox.'
            : /already (changing|provisioning)|mutation in progress/i.test(message)
              ? 'The sandbox is already changing. Check its current status before trying again.'
              : undefined;
  // An unparseable time from the server is no time, not a reason to fail.
  const given =
    options.occurredAt && !Number.isNaN(options.occurredAt.getTime())
      ? options.occurredAt
      : undefined;
  const occurredAt = given ?? stampedTime(message);
  const unchanged = options.running ? ' Your sandbox keeps running as before.' : '';
  return {
    kind,
    title: TITLES[kind],
    // The refusal is recognized by its opening words; a message cut short
    // before its figures still names the cause.
    ...(storage || /Build storage admission rejected/u.test(message)
      ? { reason: 'not enough storage' }
      : explanation
        ? { reason: explanation }
        : {}),
    ...(occurredAt ? { occurredAt } : {}),
    summary: storage
      ? `The server had too little free storage, so nothing was started.${unchanged}`
      : kind === 'verification'
        ? message
        : `${explanation ?? firstSentence(message)}${unchanged}`,
    ...(storage ? { storage } : {}),
    detail: message,
  };
}

/** The line under a notice's title: when it happened and, if known, why. */
export function sandboxNoticeSubtitle(
  notice: SandboxNotice,
  now: Date = new Date(),
  timeZone?: string,
): string {
  const zone = timeZone === undefined ? {} : { timeZone };
  let when: string | undefined;
  if (notice.occurredAt) {
    const day = new Intl.DateTimeFormat('en-CA', { dateStyle: 'short', ...zone });
    const time = new Intl.DateTimeFormat('en-GB', { timeStyle: 'short', ...zone });
    when =
      day.format(notice.occurredAt) === day.format(now)
        ? `Today ${time.format(notice.occurredAt)}`
        : new Intl.DateTimeFormat('en-GB', {
            day: 'numeric',
            month: 'short',
            // Named only when it differs: a failure from last year is not this year's.
            ...(day.format(notice.occurredAt).slice(0, 4) === day.format(now).slice(0, 4)
              ? {}
              : { year: 'numeric' as const }),
            hour: '2-digit',
            minute: '2-digit',
            ...zone,
          }).format(notice.occurredAt);
  }
  // Without a recognized cause the line starts the server's own first sentence.
  const cause = notice.reason ?? firstSentence(notice.detail.replace(BUILD_FAILURE_PREFIX, ''), 80);
  return [when, cause || 'tap for details'].filter(Boolean).join(' · ');
}
