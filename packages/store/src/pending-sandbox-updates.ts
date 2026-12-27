import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import type { Database } from './schema.js';

/** An update a person asked for that waits until project activity is verified. */
export interface PendingSandboxUpdateRecord {
  state: 'checking' | 'timed_out' | 'failed';
  attemptId: string;
  /** When the person asked, ms since the epoch; the deadline counts from here. */
  since: number;
  attempts: number;
  userId?: string;
  forceRebuild: boolean;
  /** Whether the person accepted devcontainer warnings; never assumed for them. */
  confirmWarnings: boolean;
  interruptServices: boolean;
  /** What the person agreed to interrupt. Anything else needs a new decision. */
  consent: { services: string[]; previews: string[] };
  /** When waiting ended without an update, ms since the epoch. */
  settledAt?: number;
  error?: string;
}

export interface PendingSandboxUpdatesTable {
  project_id: string;
  value: PendingSandboxUpdateRecord;
}

export class PendingSandboxUpdateStore {
  constructor(private readonly db: Kysely<Database>) {}
  async list(): Promise<Map<string, PendingSandboxUpdateRecord>> {
    const result = await sql<{
      project_id: string;
      value: PendingSandboxUpdateRecord;
    }>`select project_id, value from pending_sandbox_updates`.execute(this.db);
    return new Map(result.rows.map((row) => [row.project_id, row.value]));
  }
  async set(projectId: string, value: PendingSandboxUpdateRecord): Promise<void> {
    await sql`insert into pending_sandbox_updates(project_id, value)
      select ${projectId}, ${JSON.stringify(value)}::jsonb
      where exists(select 1 from projects where id = ${projectId})
      on conflict(project_id) do update set value = excluded.value`.execute(this.db);
  }
  async clear(projectId: string): Promise<void> {
    await sql`delete from pending_sandbox_updates where project_id = ${projectId}`.execute(this.db);
  }
}

export const pendingSandboxUpdatesMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table pending_sandbox_updates (
      project_id text primary key references projects(id) on delete cascade,
      value jsonb not null
    )`.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`drop table pending_sandbox_updates`.execute(db);
  },
};
