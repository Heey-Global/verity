import { wikiMaintenanceLine } from './wikiMaintenanceStatus';

const NOW = Date.parse('2026-12-18T12:00:00Z');
const status = {
  lastRunAt: '2026-12-15T09:00:00Z',
  open: 12,
  waitingReason: 'busy',
  waitingSince: '2026-12-18T08:00:00Z',
};

it('says when maintenance last ran, what waits and why', () => {
  expect(wikiMaintenanceLine(status, NOW)).toBe(
    'Last run 3 days ago · 12 new occasions · waits while agents are working',
  );
});

it('names a project whose Wiki was never maintained', () => {
  // The silent failure this row exists for: occasions piling up with no run at all.
  expect(wikiMaintenanceLine({ ...status, lastRunAt: null, open: 1 }, NOW)).toBe(
    'No run yet · 1 new occasion · waits while agents are working',
  );
});

it('says nothing while nothing waits, and leaves out reasons it does not know', () => {
  // Nothing open: an up-to-date Wiki gets no To review section of its own.
  expect(wikiMaintenanceLine({ ...status, open: 0 }, NOW)).toBeUndefined();
  expect(
    wikiMaintenanceLine({ lastRunAt: null, open: 0, waitingReason: null, waitingSince: null }, NOW),
  ).toBeUndefined();
  expect(wikiMaintenanceLine({ ...status, waitingReason: 'something-new' }, NOW)).toBe(
    'Last run 3 days ago · 12 new occasions',
  );
});
