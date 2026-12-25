import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIsolatedTestDb } from '@verity/store/testing';
import { it, expect } from 'vitest';
import { countUnowned, readAlerts, reconcileAlerts } from './checkout-alerts.js';
import { buildCheckoutReport } from './checkout-diagnostics.js';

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

it('counts what it can vouch for when part of the installation is unreadable', async () => {
  const root = mkdtempSync(join(tmpdir(), 'alerts-'));
  try {
    const data: Parameters<typeof buildCheckoutReport>[1] = {
      projects: ['healthy', 'missing'].map((repo) => ({
        id: repo,
        owner: 'team',
        repo,
        clone_dir: null,
      })),
      sessions: [],
      reservations: [],
      moves: [],
      repositories: [],
      extras: [],
      pending: [],
    };
    const count = async () => countUnowned(await buildCheckoutReport(root, data));
    const sessions = join(root, 'team-healthy', '.verity-sessions');
    mkdirSync(sessions, { recursive: true });
    // Zero next to an unreadable clone must not resolve an open incident.
    expect(await count()).toEqual({ count: null, partial: true });
    mkdirSync(join(sessions, 'left-behind'));
    expect(await count()).toEqual({ count: 1, partial: true });
    mkdirSync(join(root, 'team-missing'));
    expect(await count()).toEqual({ count: 1, partial: false });
    // A deletion whose checkout is already gone costs no coverage.
    const worktree = join(sessions, 'gone');
    const session = { sessionId: 'gone', projectId: 'healthy', worktree };
    data.pending = [{ session_id: 'gone', worktree, payload: JSON.stringify({ session }) }];
    expect(await count()).toEqual({ count: 1, partial: false });
    // Without its claim, a checkout only looks unowned.
    data.pending = [{ session_id: 'gone', worktree, payload: 'broken' }];
    expect(await count()).toEqual({ count: null, partial: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('reports a lower bound next to a contested checkout', () => {
  type Report = Parameters<typeof countUnowned>[0];
  const entry = (conflict: boolean) =>
    ({ owner: 'unknown', conflict }) as Report['entries'][number];
  const count = (entries: Report['entries']) =>
    countUnowned({ incomplete: false, claimsIncomplete: false, entries });
  expect(count([entry(false), entry(true)])).toEqual({ count: 1, partial: true });
  expect(count([entry(true)])).toEqual({ count: null, partial: true });
});
