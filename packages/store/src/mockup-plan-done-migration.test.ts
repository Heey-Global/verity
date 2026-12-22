import { sql } from 'kysely';
import { Migrator } from 'kysely/migration';
import { expect, it } from 'vitest';
import { migrationProvider } from './migrations.js';
import { createRawDb } from './testing.js';

// Without the backfill, a session whose plan review already ended before the
// upgrade would take its next round for the plan's and send the finished plan again.
it("closes the plan's mockup half where the review already ended", async () => {
  const ctx = createRawDb();
  try {
    const pending = '0280_session_mockup_plan_done';
    const migrations = await migrationProvider.getMigrations();
    const released = Object.fromEntries(
      Object.entries(migrations).filter(([name]) => name < pending),
    );
    const before = await new Migrator({
      db: ctx.db,
      provider: { getMigrations: async () => released },
    }).migrateToLatest();
    expect(before.error).toBeUndefined();
    await sql`insert into projects(id,owner,repo,container_name,state,overview_visible)
      values('p1','test','repo','container','absent',true)`.execute(ctx.db);
    await sql`insert into sessions (session_id, worktree, model, project_id, planning,
        planning_revision, planning_plan, mockup_review, mockup_revision)
      values ('ended', '/wt/ended', 'test', 'p1', 'implemented', 4, '## Mockups\n- A', 'approved', 2),
             ('open', '/wt/open', 'test', 'p1', 'implemented', 3, '## Mockups\n- A', 'pending', 1)`.execute(
      ctx.db,
    );

    const after = await new Migrator({ db: ctx.db, provider: migrationProvider }).migrateTo(
      pending,
    );
    expect(after.error).toBeUndefined();
    const rows = await sql<{
      session_id: string;
      mockup_plan_done: number | null;
    }>`select session_id, mockup_plan_done from sessions order by session_id`.execute(ctx.db);
    expect(rows.rows).toEqual([
      { session_id: 'ended', mockup_plan_done: 4 },
      // A round still under review is the plan's own and keeps "Implement plan".
      { session_id: 'open', mockup_plan_done: null },
    ]);
  } finally {
    await ctx.close();
  }
});
