import { sql, type Kysely } from 'kysely';
import type { Database } from '@verity/store';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { checkoutDiagnostics } from './checkout-diagnostics.js';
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
  unknownAge = false,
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
        incomplete: value === null || (kind === 'overdue' && unknownAge),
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
    const incomplete =
      !root ||
      !report ||
      report.incomplete ||
      report.entries.some((e) => e.conflict) ||
      report.projects.some((p) => p.incomplete || p.unmatchedPending > 0);
    await reconcileAlerts(
      db,
      observedAt,
      {
        unowned: incomplete ? null : report.entries.filter((e) => e.owner === 'unknown').length,
        overdue:
          deletions && (!deletions.unknownAge || deletions.overdue > 0) ? deletions.overdue : null,
      },
      !!deletions?.unknownAge,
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
