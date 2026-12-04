import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Event deletions maintain `session_event_stats` once per statement instead of
 * once per row.
 *
 * The row trigger updated the same counter row for every deleted event. Inside
 * one transaction each update adds a row version the next one has to walk past,
 * so deleting a session's log grew superlinearly: about 28 s for 40,000 events
 * against about 0.2 s without the trigger, all of it holding a pool connection
 * and the session's locks. The statement trigger reads the deleted rows from a
 * transition table and writes each affected counter once, with the same result:
 * the count drops by the deleted agent-text rows, the revision advances by the
 * number of deleted rows, and a deleted head is replaced by the newest
 * surviving event (or reset when none survives).
 *
 * Inserts and updates keep the row trigger; transition tables allow one event
 * per trigger, and those paths touch one row at a time anyway.
 */
export const sessionEventStatsDeleteMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create function maintain_session_event_stats_on_delete() returns trigger
      language plpgsql as $$
      begin
        -- Same deterministic lock order as session moves in the row trigger.
        perform session_id from session_event_stats
          where session_id in (select session_id from deleted_events)
          order by session_id for update;
        update session_event_stats s set
            event_count = s.event_count - d.text_events,
            revision = s.revision + d.deleted
          from (select session_id,
                  count(*) filter (where type = 'text'
                    and coalesce(payload->>'delta', '') <> '') as text_events,
                  count(*) as deleted
                from deleted_events group by session_id) d
          where s.session_id = d.session_id;
        update session_event_stats s set
            last_event_seq = coalesce((select e.id from events e
              where e.session_id = s.session_id order by e.id desc limit 1), 0),
            last_activity_at = (select e.created_at from events e
              where e.session_id = s.session_id order by e.id desc limit 1)
          where exists (select 1 from deleted_events d
            where d.session_id = s.session_id and d.id = s.last_event_seq);
        return null;
      end
      $$`.execute(db);
    await sql`drop trigger events_session_stats on events`.execute(db);
    await sql`create trigger events_session_stats after insert or update on events
      for each row execute function maintain_session_event_stats()`.execute(db);
    await sql`create trigger events_session_stats_delete after delete on events
      referencing old table as deleted_events
      for each statement execute function maintain_session_event_stats_on_delete()`.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`drop trigger events_session_stats_delete on events`.execute(db);
    await sql`drop function maintain_session_event_stats_on_delete()`.execute(db);
    await sql`drop trigger events_session_stats on events`.execute(db);
    // The row function still handles DELETE; it only needs the event back.
    await sql`create trigger events_session_stats after insert or delete or update on events
      for each row execute function maintain_session_event_stats()`.execute(db);
  },
};
