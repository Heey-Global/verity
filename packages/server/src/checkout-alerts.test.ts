import { createIsolatedTestDb } from '@verity/store/testing';
import { it, expect } from 'vitest';
import { readAlerts, reconcileAlerts } from './checkout-alerts.js';

it('keeps one incident through restart and incomplete coverage, ignoring late observations', async () => {
  const ctx = await createIsolatedTestDb();
  try {
    await reconcileAlerts(ctx.db, 1, { unowned: 2, overdue: 1 });
    await reconcileAlerts(ctx.db, 2, { unowned: 2, overdue: 1 }, true);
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
