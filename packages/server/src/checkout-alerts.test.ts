import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIsolatedTestDb } from '@verity/store/testing';
import { it, expect } from 'vitest';
import { countUnowned, readAlerts, reconcileAlerts } from './checkout-alerts.js';
import { buildCheckoutReport, checkoutDiagnostics } from './checkout-diagnostics.js';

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
    const count = async (at = Date.now() + 1000) =>
      countUnowned(await buildCheckoutReport(root, data, undefined, at));
    const sessions = join(root, 'team-healthy', '.verity-sessions');
    mkdirSync(sessions, { recursive: true });
    // Zero next to an unreadable clone must not resolve an open incident.
    expect(await count()).toEqual({ count: null, partial: true });
    mkdirSync(join(sessions, 'left-behind'));
    expect(await count()).toEqual({ count: 1, partial: true });
    mkdirSync(join(root, 'team-missing'));
    expect(await count()).toEqual({ count: 1, partial: false });
    // Created after the claims were read: its session may exist by now.
    expect(await count(Date.now() - 60_000)).toEqual({ count: null, partial: true });
    // A deletion whose checkout is already gone costs no coverage.
    const worktree = join(sessions, 'gone');
    const session = { sessionId: 'gone', projectId: 'healthy', worktree };
    data.pending = [{ session_id: 'gone', worktree, payload: JSON.stringify({ session }) }];
    expect(await count()).toEqual({ count: 1, partial: false });
    // Its project may be gone as well. The claim itself is still known.
    const orphan = { ...session, projectId: 'removed' };
    data.pending = [{ session_id: 'gone', worktree, payload: JSON.stringify({ session: orphan }) }];
    expect(await count()).toEqual({ count: 1, partial: true });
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
    ({ owner: 'unknown', conflict, modifiedAt: 1 }) as Report['entries'][number];
  const count = (entries: Report['entries']) =>
    countUnowned({ observedAt: 2, incomplete: false, claimsIncomplete: false, entries });
  expect(count([entry(false), entry(true)])).toEqual({ count: 1, partial: true });
  expect(count([entry(true)])).toEqual({ count: null, partial: true });
});

it('does not count a checkout created after its claims were read', async () => {
  const ctx = await createIsolatedTestDb();
  const root = mkdtempSync(join(tmpdir(), 'alerts-'));
  try {
    await ctx.store.createProject({
      id: 'p',
      owner: 'team',
      repo: 'site',
      containerName: 'site',
      state: 'active',
    });
    const checkout = join(root, 'team-site', '.verity-sessions', 'new');
    // The transaction resolves once the claims are read, right before the walk.
    const db = new Proxy(ctx.db, {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target);
        if (key !== 'transaction')
          return typeof value === 'function' ? (value.bind(target) as unknown) : value;
        return () => ({
          setIsolationLevel: () => ({
            execute: async (
              read: Parameters<ReturnType<typeof ctx.db.transaction>['execute']>[0],
            ) => {
              const claims = await ctx.db.transaction().execute(read);
              mkdirSync(checkout, { recursive: true });
              await new Promise((resolve) => setTimeout(resolve, 20));
              return claims;
            },
          }),
        });
      },
    });
    const report = await checkoutDiagnostics(db, root)();
    expect(report?.entries).toMatchObject([{ owner: 'unknown' }]);
    expect(countUnowned(report!)).toEqual({ count: null, partial: true });
  } finally {
    await ctx.close();
    rmSync(root, { recursive: true, force: true });
  }
});
