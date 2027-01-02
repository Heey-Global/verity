import { randomUUID } from 'node:crypto';
import { sql, type Kysely, type Selectable } from 'kysely';
import type { Database } from './schema.js';

export type SessionPreviewKind = 'page' | 'folder' | 'website' | 'api';

/** One thing an agent built and showed: a file, a folder or a managed server. */
export interface SessionPreviewRecord {
  id: string;
  sessionId: string;
  name: string;
  kind: SessionPreviewKind | 'helper';
  path: string | null;
  serverId: string | null;
  /** Where the preview opens, an absolute path such as `/` or `/docs`. */
  startPage: string;
  updatedAt: Date;
}

type Row = Selectable<Database['session_previews']>;
const record = (row: Row): SessionPreviewRecord => ({
  id: row.id,
  sessionId: row.session_id,
  name: row.name,
  kind: row.kind,
  path: row.path,
  serverId: row.server_id,
  startPage: row.start_page,
  updatedAt: row.updated_at,
});

export class SessionPreviewStore {
  private readonly listeners = new Set<(sessionId: string) => void>();

  constructor(private readonly db: Kysely<Database>) {}

  /** Announces each preview shown, so devices with the session open read it. */
  onChange(listener: (sessionId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Showing the same name again updates that preview; its id and links stay. */
  async show(input: Omit<SessionPreviewRecord, 'id' | 'updatedAt'>): Promise<SessionPreviewRecord> {
    const values = {
      kind: input.kind,
      path: input.path,
      server_id: input.serverId,
      start_page: input.startPage,
    };
    const row = await this.db
      .insertInto('session_previews')
      .values({ id: randomUUID(), session_id: input.sessionId, name: input.name, ...values })
      .onConflict((conflict) =>
        conflict
          .columns(['session_id', 'name'])
          .doUpdateSet({ ...values, updated_at: sql<Date>`now()` }),
      )
      .returningAll()
      .executeTakeFirstOrThrow();
    for (const listener of this.listeners) listener(input.sessionId);
    return record(row);
  }

  /**
   * Everything reported in a session, helpers included, oldest first. A server stays behind
   * when its session moves to another project, so its preview could never open there.
   */
  async list(sessionId: string): Promise<SessionPreviewRecord[]> {
    const rows = await this.db
      .selectFrom('session_previews')
      .selectAll()
      .where('session_id', '=', sessionId)
      .where((where) =>
        where.or([
          where('server_id', 'is', null),
          where.exists(
            where
              .selectFrom('managed_dev_servers as server')
              .innerJoin('sessions as session', 'session.project_id', 'server.project_id')
              .select('server.id')
              .whereRef('server.id', '=', 'session_previews.server_id')
              .whereRef('session.session_id', '=', 'session_previews.session_id'),
          ),
        ]),
      )
      .orderBy('created_at', 'asc')
      .orderBy('id', 'asc')
      .execute();
    return rows.map(record);
  }

  async get(sessionId: string, id: string): Promise<SessionPreviewRecord | undefined> {
    const row = await this.db
      .selectFrom('session_previews')
      .selectAll()
      .where('session_id', '=', sessionId)
      .where('id', '=', id)
      .executeTakeFirst();
    return row ? record(row) : undefined;
  }

  async listUsage(): Promise<Map<string, Date>> {
    const rows = await this.db.selectFrom('preview_usage').selectAll().execute();
    return new Map(rows.map((row) => [row.target, row.last_used_at]));
  }

  async recordUsage(target: string, sessionId: string, at: Date): Promise<void> {
    await this.db
      .insertInto('preview_usage')
      .values({ target, session_id: sessionId, last_used_at: at.toISOString() })
      .onConflict((conflict) =>
        conflict.column('target').doUpdateSet({ last_used_at: at.toISOString() }),
      )
      .execute();
  }

  async forgetUsage(target: string): Promise<void> {
    await this.db.deleteFrom('preview_usage').where('target', '=', target).execute();
  }

  /** True for the one caller that may send the reminder. */
  async claimReminder(sessionId: string, serverKey: string): Promise<boolean> {
    const row = await this.db
      .insertInto('preview_reminders')
      .values({ session_id: sessionId, server_key: serverKey })
      .onConflict((conflict) => conflict.doNothing())
      .returning('server_key')
      .executeTakeFirst();
    return row !== undefined;
  }

  /** The reminder could not be sent after all. */
  async releaseReminder(sessionId: string, serverKey: string): Promise<void> {
    await this.db
      .deleteFrom('preview_reminders')
      .where('session_id', '=', sessionId)
      .where('server_key', '=', serverKey)
      .execute();
  }
}
