import { createIsolatedTestDb } from '@verity/store/testing';
import { it, expect } from 'vitest';
import { countUnowned, readAlerts, reconcileAlerts } from './checkout-alerts.js';

it('keeps one incident through restart and incomplete coverage, ignoring late observations', async () => {
  const ctx = await createIsolatedTestDb();
  try {
    await reconcileAlerts(ctx.db, 1, { unowned: 2, overdue: 1 });
    await reconcileAlerts(ctx.db, 2, { unowned: 2, overdue: 1 }, { overdue: true });
    expect((await readAlerts(ctx.db))[0]).toMatchObject({ incomplete: true, count: 1, since: 1 });
    await reconcileAlerts(ctx.db, 3, { unowned: 3, overdue: 0 });
    await reconcileAlerts(ctx.db, 4, { unowned: null, overdue: null });
    await reconcileAlerts(ctx.db, 3, { unowned: 0, overdue: 1 });
    expect(await readAlerts(ctx.db)).toMatchObject([
      { kind: 'overdue', count: 0, since: null, incomplete: true },
      { kind: 'unowned', count: 3, since: 1, incomplete: true, lastConfirmed: 3 },
    ]);
    await reconcileAlerts(ctx.db, 5, { unowned: 0, overdue: 1 });
    expect(await readAlerts(ctx.db)).toMatchObject([{ since: 5 }, { since: null, count: 0 }]);
  } finally {
    await ctx.close();
  }
});

it('keeps counting while a deletion is stuck or another checkout is contested', () => {
  type Report = Parameters<typeof countUnowned>[0];
  const entry = (owner: string, conflict = false) =>
    ({ owner, conflict }) as Report['entries'][number];
  const project = (values: object) =>
    ({ incomplete: false, unmatchedPending: 0, ...values }) as Report['projects'][number];
  const count = (entries: Report['entries'], values = {}, incomplete = false) =>
    countUnowned({ incomplete, entries, projects: [project(values)] });
  const unknown = entry('unknown');
  expect(count([unknown], { unmatchedPending: 1 })).toEqual({ count: 1, partial: false });
  expect(count([], { unmatchedPending: 1 })).toEqual({ count: 0, partial: false });
  expect(count([unknown, entry('unknown', true)])).toEqual({ count: 1, partial: true });
  // Zero next to a contested checkout must not resolve an open incident.
  expect(count([entry('unknown', true)])).toEqual({ count: null, partial: true });
  expect(count([unknown], { incomplete: true })).toEqual({ count: null, partial: true });
  expect(count([unknown], {}, true)).toEqual({ count: null, partial: true });
});
