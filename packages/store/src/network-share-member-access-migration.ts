import { sql, type Kysely } from 'kysely';
import type { Migration } from 'kysely/migration';

/**
 * Network share access per team member. The folder's own access level becomes
 * the level of the project's owners and administrators, and may now be none;
 * every other member with Edit gets their own level per folder, and a missing
 * row means no access. Invitations carry the levels the invitee receives.
 */
export const networkShareMemberAccessMigration: Migration = {
  async up(db: Kysely<unknown>): Promise<void> {
    await sql`alter table project_network_share_folders
      drop constraint if exists project_network_share_folders_access_mode_check`.execute(db);
    await sql`alter table project_network_share_folders
      add constraint project_network_share_folders_access_mode_check
      check (access_mode in ('none', 'read-only', 'read-write'))`.execute(db);
    // Lets member rows name their folder and project together, so a row can
    // never pair one project's folder with another project's membership.
    await sql`alter table project_network_share_folders
      add constraint project_network_share_folders_id_project unique (id, project_id)`.execute(db);
    await sql`create table project_network_share_member_access (
      folder_id text not null,
      project_id text not null,
      user_id text not null,
      access_mode text not null check (access_mode in ('read-only', 'read-write')),
      created_at timestamptz not null default now(),
      primary key (folder_id, user_id),
      foreign key (folder_id, project_id)
        references project_network_share_folders(id, project_id) on delete cascade,
      foreign key (project_id, user_id)
        references project_memberships(project_id, user_id) on delete cascade
    )`.execute(db);
    await sql`create index project_network_share_member_access_member
      on project_network_share_member_access(project_id, user_id)`.execute(db);
    // A member who loses Edit, or starts managing and so takes the owners'
    // level, loses their own folder levels; becoming a plain member with Edit
    // again later starts from no access instead of reviving old levels. A
    // trigger, so a server that predates member levels clears them too.
    await sql`create function clear_network_share_member_access() returns trigger as $$
      begin
        if not new.can_execute or new.can_manage then
          delete from project_network_share_member_access
            where project_id = new.project_id and user_id = new.user_id;
        end if;
        return new;
      end;
      $$ language plpgsql`.execute(db);
    await sql`create trigger project_memberships_network_share_access
      after update of can_execute, can_manage on project_memberships
      for each row execute function clear_network_share_member_access()`.execute(db);
    await sql`create table project_invitation_network_share_access (
      invitation_id text not null references project_invitations(id) on delete cascade,
      folder_id text not null references project_network_share_folders(id) on delete cascade,
      access_mode text not null check (access_mode in ('read-only', 'read-write')),
      primary key (invitation_id, folder_id)
    )`.execute(db);
    // Nobody loses access with the update: every member who may work with
    // agents keeps each existing folder at the level the project had, and so
    // does everyone an open invitation would have let in.
    await sql`insert into project_network_share_member_access
        (folder_id, project_id, user_id, access_mode)
      select f.id, f.project_id, m.user_id, f.access_mode
      from project_network_share_folders f
      join projects p on p.id = f.project_id
      join project_memberships m on m.project_id = f.project_id and m.can_execute
      join users u on u.id = m.user_id
      -- Owners and administrators hold the folder's own level already.
      where not m.can_manage and m.user_id <> p.created_by_user_id
        and u.role <> 'administrator'`.execute(db);
    await sql`insert into project_invitation_network_share_access
        (invitation_id, folder_id, access_mode)
      select i.id, f.id, f.access_mode
      from project_invitations i
      join project_network_share_folders f on f.project_id = i.project_id
      where i.can_execute and i.state in ('creating', 'open')`.execute(db);
  },
  async down(db: Kysely<unknown>): Promise<void> {
    await sql`drop table if exists project_invitation_network_share_access`.execute(db);
    await sql`drop trigger if exists project_memberships_network_share_access
      on project_memberships`.execute(db);
    await sql`drop function if exists clear_network_share_member_access()`.execute(db);
    await sql`drop table if exists project_network_share_member_access`.execute(db);
    await sql`alter table project_network_share_folders
      drop constraint if exists project_network_share_folders_id_project`.execute(db);
    // Before member levels a folder could not be closed to everyone; removing
    // it is the closest the older schema can express.
    await sql`delete from project_network_share_folders where access_mode = 'none'`.execute(db);
    await sql`alter table project_network_share_folders
      drop constraint if exists project_network_share_folders_access_mode_check`.execute(db);
    await sql`alter table project_network_share_folders
      add constraint project_network_share_folders_access_mode_check
      check (access_mode in ('read-only', 'read-write'))`.execute(db);
  },
};
