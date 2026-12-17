import {
  deviceActivityLabel,
  INACTIVE_AFTER_DAYS,
  isInactiveDevice,
  pendingPairingLabel,
} from './deviceActivity';

const NOW = Date.parse('2026-09-18T12:00:00Z');

const ago = (ms: number): number => NOW - ms;

it('never reports finer than the five-minute stamp the server writes', () => {
  // A stamp is refreshed at most every five minutes, so "Active 2 minutes ago"
  // would be a number the server never measured — the device may well have been
  // active thirty seconds ago and the row would still read the same.
  expect(deviceActivityLabel({ lastSeenAt: ago(0) }, NOW)).toBe('Active just now');
  expect(deviceActivityLabel({ lastSeenAt: ago(4 * 60_000) }, NOW)).toBe('Active just now');
  expect(deviceActivityLabel({ lastSeenAt: ago(5 * 60_000) }, NOW)).toBe('Active 5 minutes ago');
});

it('widens the unit as the stamp ages, and falls back to a date past a month', () => {
  expect(deviceActivityLabel({ lastSeenAt: ago(59 * 60_000) }, NOW)).toBe('Active 59 minutes ago');
  expect(deviceActivityLabel({ lastSeenAt: ago(60 * 60_000) }, NOW)).toBe('Active 1 hour ago');
  expect(deviceActivityLabel({ lastSeenAt: ago(25 * 3_600_000) }, NOW)).toBe('Active 1 day ago');
  expect(deviceActivityLabel({ lastSeenAt: ago(30 * 86_400_000) }, NOW)).toBe('Active 30 days ago');
  const old = ago(60 * 86_400_000);
  expect(deviceActivityLabel({ lastSeenAt: old }, NOW)).toBe(
    `Active ${new Date(old).toLocaleDateString()}`,
  );
});

it('reads a skewed future stamp as current rather than as a negative age', () => {
  // The stamp comes from the server's clock and the comparison runs on the
  // phone's. A few seconds of skew must not render "Active -1 minutes ago".
  expect(deviceActivityLabel({ lastSeenAt: NOW + 90_000 }, NOW)).toBe('Active just now');
});

it('says the activity is unknown when the server has never stamped the device', () => {
  // Null means "not seen since the server learned to stamp" — which includes a
  // server too old to stamp at all. The pairing date used to stand here and read
  // as activity; neither "never active" nor a date would be true.
  expect(deviceActivityLabel({ lastSeenAt: null }, NOW)).toBe('Activity unknown');
  expect(isInactiveDevice({ lastSeenAt: null }, NOW)).toBe(false);
});

it('marks a device inactive only after documented activity stopped for 90 days', () => {
  const day = 86_400_000;
  const edge = ago(INACTIVE_AFTER_DAYS * day);
  expect(isInactiveDevice({ lastSeenAt: edge + 1 }, NOW)).toBe(false);
  expect(isInactiveDevice({ lastSeenAt: edge }, NOW)).toBe(true);
  expect(deviceActivityLabel({ lastSeenAt: edge }, NOW)).toBe(
    `Last active ${new Date(edge).toLocaleDateString()}`,
  );
});

it('counts down a pending pairing in whole hours', () => {
  const hour = 3_600_000;
  expect(pendingPairingLabel(NOW + 22 * hour, NOW)).toBe('Never connected · expires in 22 hours');
  expect(pendingPairingLabel(NOW + 21 * hour + 1, NOW)).toBe(
    'Never connected · expires in 22 hours',
  );
  expect(pendingPairingLabel(NOW + hour, NOW)).toBe('Never connected · expires within an hour');
});
