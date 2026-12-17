// How a paired device's activity reads in the Devices list.
//
// The server stamps `last_seen_at` at most once every five minutes per device
// (see TOUCH_INTERVAL_MS in packages/server/src/auth.ts), so this deliberately
// never claims a precision the stamp does not have: anything inside that window
// is "just now", and the buckets widen from there.

/** The stamp's own granularity. Below it, a minute count would be invented. */
const STAMP_RESOLUTION_MINUTES = 5;
const MINUTE = 60_000;

function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? '' : 's'} ago`;
}

/** A device unused this long is marked in the list. It keeps working until removed. */
export const INACTIVE_AFTER_DAYS = 90;
const DAY = 24 * 60 * MINUTE;

/** Whether a device has documented activity, but none for {@link INACTIVE_AFTER_DAYS}. */
export function isInactiveDevice(
  device: { lastSeenAt: number | null },
  now: number = Date.now(),
): boolean {
  return device.lastSeenAt !== null && now - device.lastSeenAt >= INACTIVE_AFTER_DAYS * DAY;
}

/**
 * Describe when a device was last authenticated against this server.
 *
 * `lastSeenAt` is null for a device the server has never stamped: one paired
 * before the server learned to stamp, or on a server too old to stamp at all.
 * Nothing is known about its use then, and the row says so rather than showing
 * the pairing date, which read like activity. A stamp in the future (clock skew
 * between server and phone) reads as current rather than as a negative age.
 */
export function deviceActivityLabel(
  device: { lastSeenAt: number | null },
  now: number = Date.now(),
): string {
  if (device.lastSeenAt === null) return 'Activity unknown';
  const minutes = Math.floor((now - device.lastSeenAt) / MINUTE);
  if (minutes < STAMP_RESOLUTION_MINUTES) return 'Active just now';
  if (minutes < 60) return `Active ${plural(minutes, 'minute')}`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Active ${plural(hours, 'hour')}`;
  const days = Math.floor(hours / 24);
  if (days <= 30) return `Active ${plural(days, 'day')}`;
  const date = new Date(device.lastSeenAt).toLocaleDateString();
  return isInactiveDevice(device, now) ? `Last active ${date}` : `Active ${date}`;
}

/** Whether to list a device under Pending pairing. The device asking is in use by
 *  definition, even before its first request is recorded, so it never is. */
export function isPendingPairing(device: { pendingUntil?: number | null; isCurrent: boolean }) {
  return device.pendingUntil != null && !device.isCurrent;
}

/** A pairing that has not connected yet, and how long until it lapses. */
export function pendingPairingLabel(pendingUntil: number, now: number = Date.now()): string {
  const hours = Math.ceil((pendingUntil - now) / (60 * MINUTE));
  if (hours <= 1) return 'Never connected · expires within an hour';
  return `Never connected · expires in ${hours} hours`;
}
