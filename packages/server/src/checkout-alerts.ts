import { sql, type Kysely } from 'kysely';
import type { Database } from '@verity/store';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { checkoutDiagnostics, type checkoutDiagnosticsSchema } from './checkout-diagnostics.js';
import { deletionDiagnostics, pendingDeletionRows } from './deletion-diagnostics.js';

const count = z.number().int().nonnegative();
export const cleanupAlertsSchema = z
  .array(
    z.object({
      kind: z.enum(['unowned', 'overdue']),
      since: count.nullable(),
      lastConfirmed: count.nullable(),
      observedAt: count,
      count: count.nullable(),
      incomplete: z.boolean(),
    }),
  )
  .max(2);
type Alert = z.infer<typeof cleanupAlertsSchema>[number];

export async function readAlerts(db: Kysely<Database>) {
  const result = await sql<{
    state: Alert;
  }>`select state from checkout_alerts order by kind`.execute(db);
  return cleanupAlertsSchema.parse(result.rows.map((r) => r.state));
}

export async function reconcileAlerts(
  db: Kysely<Database>,
  observedAt: number,
  counts: Record<Alert['kind'], number | null>,
  partial: Partial<Record<Alert['kind'], boolean>> = {},
) {
  return db.transaction().execute(async (tx) => {
    await sql`select pg_advisory_xact_lock(hashtext('checkout-alerts'))`.execute(tx);
    const previous = await readAlerts(tx);
    for (const kind of ['overdue', 'unowned'] as const) {
      const last = previous.find((a) => a.kind === kind);
      if (last && last.observedAt >= observedAt) continue;
      const value = counts[kind];
      const state: Alert = {
        kind,
        observedAt,
        incomplete: value === null || !!partial[kind],
        count: value ?? last?.count ?? null,
        since: value === 0 ? null : (last?.since ?? (value === null ? null : observedAt)),
        lastConfirmed: value === null ? (last?.lastConfirmed ?? null) : observedAt,
      };
      await sql`insert into checkout_alerts(kind,state) values (${kind},${JSON.stringify(state)}::jsonb) on conflict(kind) do update set state=excluded.state`.execute(
        tx,
      );
    }
  });
}

/**
 * Unclaimed checkouts the report can vouch for. An unreadable clone or a
 * contested checkout only makes the count a lower bound: treating either as no
 * coverage would silence the alert for every healthy project.
 */
export function countUnowned(
  report: Pick<
    z.infer<typeof checkoutDiagnosticsSchema>,
    'incomplete' | 'claimsIncomplete' | 'entries' | 'observedAt'
  >,
): { count: number | null; partial: boolean } {
  if (report.claimsIncomplete !== false) return { count: null, partial: true };
  // Claims are read before the directories, so a checkout created in between
  // has an owner this report does not know yet. The next pass settles it.
  const settled = report.entries.filter(
    (e) => !e.conflict && e.modifiedAt !== null && e.modifiedAt < report.observedAt,
  );
  const partial = report.incomplete || settled.length < report.entries.length;
  const count = settled.filter((e) => e.owner === 'unknown').length;
  return { count: partial && count === 0 ? null : count, partial };
}

export function installCleanupAlerts(
  app: FastifyInstance,
  db: Kysely<Database>,
  root: string | undefined,
) {
  const inventory = checkoutDiagnostics(db, root);
  let active: Promise<void> | undefined;
  const run = async () => {
    const observedAt = Date.now();
    const report = await inventory();
    const deletions = await deletionDiagnostics(pendingDeletionRows(db), observedAt).catch(
      () => null,
    );
    const unowned = root && report ? countUnowned(report) : { count: null, partial: true };
    await reconcileAlerts(
      db,
      observedAt,
      {
        unowned: unowned.count,
        overdue:
          deletions && (!deletions.unknownAge || deletions.overdue > 0) ? deletions.overdue : null,
      },
      { unowned: unowned.partial, overdue: !!deletions?.unknownAge },
    );
  };
  const tick = () => {
    active ??= run()
      .catch(() => {
        app.log.warn('Checkout alert reconciliation unavailable');
      })
      .finally(() => {
        active = undefined;
      });
  };
  const timer = setInterval(tick, 5 * 60_000);
  timer.unref();
  app.addHook('onReady', () => {
    tick();
    return Promise.resolve();
  });
  app.addHook('onClose', async () => {
    clearInterval(timer);
    await active;
  });
}
