import { sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { expect, it } from 'vitest';
import { migrationProvider } from './migrations.js';
import { createRawDb } from './testing.js';

// Servers that kept the old always-on default must stop counting after the upgrade.
it('switches background measurement off on existing installations and for new rows', async () => {
  const ctx = createRawDb();
  try {
    const migrations = await migrationProvider.getMigrations();
    const pending = '0278_server_monitoring_off_by_default';
    const released = Object.fromEntries(
      Object.entries(migrations).filter(([name]) => name < pending),
    );
    const before = await new Migrator({
      db: ctx.db,
      provider: { getMigrations: async () => released },
    }).migrateToLatest();
    expect(before.error).toBeUndefined();
    const until = new Date('2026-11-25T15:42:00Z');
    await sql`insert into server_monitoring_settings (id, detail_until, detail_started_by)
      values ('global', ${until}, 'app')`.execute(ctx.db);

    const after = await new Migrator({ db: ctx.db, provider: migrationProvider }).migrateTo(
      pending,
    );
    expect(after.error).toBeUndefined();
    const row = await sql<{
      measurement_enabled: boolean;
      detail_until: Date | string;
      detail_started_by: string;
    }>`select measurement_enabled, detail_until, detail_started_by from server_monitoring_settings`.execute(
      ctx.db,
    );
    expect(row.rows).toHaveLength(1);
    expect(row.rows[0]).toMatchObject({ measurement_enabled: false, detail_started_by: 'app' });
    // A window that was running is left to end by itself.
    expect(new Date(row.rows[0]!.detail_until).getTime()).toBe(until.getTime());

    await sql`delete from server_monitoring_settings`.execute(ctx.db);
    await sql`insert into server_monitoring_settings (id) values ('global')`.execute(ctx.db);
    const fresh = await sql<{
      measurement_enabled: boolean;
    }>`select measurement_enabled from server_monitoring_settings`.execute(ctx.db);
    expect(fresh.rows[0]?.measurement_enabled).toBe(false);
  } finally {
    await ctx.close();
  }
});
