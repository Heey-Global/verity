import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';
import {
  installSecretAuditEventConstraints,
  secretAuditKindRecorded,
} from './secret-audit-constraints.js';

/**
 * Built-in Safe storage (ADR 0035). Owner keys are data keys wrapped by the Safe's
 * master key, one per project or person; secrets hold metadata and ciphertext. Both
 * follow their project or person out: deleting either removes what only it could use.
 * A secret's name is unique in its project. Its data key is kept while a secret
 * still needs it, so a key is never deleted under a value it encrypts.
 *
 * Adding, replacing and deleting a secret is recorded as `secret_changed` in the
 * project's secret audit chain.
 */
export const safeSecretsMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table safe_owner_keys (
      key_id text primary key,
      project_id text references projects(id) on delete cascade,
      person_id text references users(id) on delete cascade,
      wrapped text not null check (wrapped <> ''),
      created_at timestamptz not null default now(),
      check ((project_id is null) <> (person_id is null))
    )`.execute(db);
    await sql`create unique index safe_owner_keys_project
      on safe_owner_keys(project_id) where project_id is not null`.execute(db);
    await sql`create unique index safe_owner_keys_person
      on safe_owner_keys(person_id) where person_id is not null`.execute(db);
    await sql`create table safe_secrets (
      id text primary key,
      project_id text not null references projects(id) on delete cascade,
      name text not null check (name ~ '^[A-Z][A-Z0-9_]*$' and length(name) <= 128),
      usage text not null check (usage in ('everyone', 'code', 'owner')),
      owner_kind text not null check (owner_kind in ('project', 'person')),
      owner_id text not null,
      created_by text not null,
      version integer not null check (version > 0),
      key_id text not null references safe_owner_keys(key_id) on delete cascade,
      nonce text not null,
      ciphertext text not null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      updated_by text not null,
      unique (project_id, name),
      check ((usage = 'owner') = (owner_kind = 'person')),
      check (owner_kind = 'person' or owner_id = project_id)
    )`.execute(db);
    await sql`create index safe_secrets_key on safe_secrets(key_id)`.execute(db);
    await installSecretAuditEventConstraints(db, ['secret_used', 'secret_changed']);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    // As for 0256: a recorded change sits inside a hash chain, and deleting it would
    // break every link after it. Refuse instead.
    if (await secretAuditKindRecorded(db, 'secret_changed')) {
      throw new Error(
        '0261_safe_secrets cannot be reverted: changes to built-in secrets are recorded, and removing them would break the audit chain they are part of',
      );
    }
    await installSecretAuditEventConstraints(db, ['secret_used']);
    await sql`drop table safe_secrets`.execute(db);
    await sql`drop table safe_owner_keys`.execute(db);
  },
};

/**
 * The preceding release only created project-owned Code secrets through the Safe routes.
 * Protect the new personal keys from automatic deletion when their account is removed.
 */
export const restrictSafeSecretDeletionMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`create table safe_secret_id_reservations (
      id text primary key,
      project_id text not null references projects(id) on delete cascade,
      private_name text
    )`.execute(db);
    await sql`create index safe_secret_id_reservations_project
      on safe_secret_id_reservations(project_id)`.execute(db);
    await sql`insert into safe_secret_id_reservations (id, project_id)
      select id, project_id from safe_secrets`.execute(db);
    await sql`insert into safe_secret_id_reservations (id, project_id)
      select event_json::jsonb #>> '{change,secretId}', e.project_id
      from secret_audit_events e join projects p on p.id = e.project_id
      where e.kind = 'secret_changed' and event_json::jsonb #>> '{change,secretId}' is not null
      order by recorded_at desc
      on conflict (id) do nothing`.execute(db);
    await sql`alter table safe_owner_keys drop constraint safe_owner_keys_person_id_fkey,
      add constraint safe_owner_keys_person_id_fkey
      foreign key (person_id) references users(id) on delete restrict`.execute(db);
    // Both the project key and its secrets are removed with a whole project.
    // Check at the end of the statement after the project's cascades have run.
    await sql`alter table safe_secrets drop constraint safe_secrets_key_id_fkey,
      add constraint safe_secrets_key_id_fkey
      foreign key (key_id) references safe_owner_keys(key_id) on delete no action`.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    const newRules = await sql`select 1 from safe_secrets where usage <> 'code' limit 1`.execute(
      db,
    );
    if (newRules.rows.length > 0)
      throw new Error(
        '0263_restrict_safe_secret_deletion cannot be reverted while secrets with non-Code rules exist',
      );
    const ruleChanges = await sql`select 1 from secret_audit_events
      where kind = 'secret_changed' and event_json::jsonb #>> '{change,action}' = 'rule_changed'
      limit 1`.execute(db);
    if (ruleChanges.rows.length > 0)
      throw new Error(
        '0263_restrict_safe_secret_deletion cannot be reverted while rule changes are recorded',
      );
    const privateAliases = await sql`select 1 from safe_secret_id_reservations
      where private_name is not null limit 1`.execute(db);
    if (privateAliases.rows.length > 0)
      throw new Error(
        '0263_restrict_safe_secret_deletion cannot be reverted while private aliases are reserved',
      );
    await sql`drop table safe_secret_id_reservations`.execute(db);
    await sql`alter table safe_secrets drop constraint safe_secrets_key_id_fkey,
      add constraint safe_secrets_key_id_fkey
      foreign key (key_id) references safe_owner_keys(key_id) on delete cascade`.execute(db);
    await sql`alter table safe_owner_keys drop constraint safe_owner_keys_person_id_fkey,
      add constraint safe_owner_keys_person_id_fkey
      foreign key (person_id) references users(id) on delete cascade`.execute(db);
  },
};

/** "Use in other projects" (ADR 0035): the further projects a secret is available in. */
export const safeSecretSharesMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    // Deleting the secret or either project ends the share.
    await sql`create table safe_secret_shares (
      secret_id text not null references safe_secrets(id) on delete cascade,
      project_id text not null references projects(id) on delete cascade,
      shared_by text not null,
      created_at timestamptz not null default now(),
      primary key (secret_id, project_id)
    )`.execute(db);
    await sql`create index safe_secret_shares_project on safe_secret_shares(project_id)`.execute(
      db,
    );
  },
  async down(db: Kysely<unknown>): Promise<void> {
    // The previous release cannot parse share records in the audit chain.
    const recorded = await sql`select 1 from secret_audit_events
      where kind = 'secret_changed'
        and event_json::jsonb #>> '{change,action}' in ('shared', 'unshared')
      limit 1`.execute(db);
    if (recorded.rows.length > 0)
      throw new Error('0264_safe_secret_shares cannot be reverted while shares are recorded');
    await sql`drop table safe_secret_shares`.execute(db);
  },
};
