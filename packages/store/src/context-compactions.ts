import type { Kysely } from 'kysely';
import type { Database } from './schema.js';

/** When agents compacted a session's context, read from its event log. */
export class ContextCompactionStore {
  constructor(private readonly getDb: () => Kysely<Database>) {}

  /** Whether the agent compacted its context after this event. */
  async happenedAfter(sessionId: string, afterSeq: number): Promise<boolean> {
    const row = await this.getDb()
      .selectFrom('events')
      .select('id')
      .where('session_id', '=', sessionId)
      .where('id', '>', afterSeq)
      .where('type', '=', 'compaction')
      .limit(1)
      .executeTakeFirst();
    return row !== undefined;
  }
}
