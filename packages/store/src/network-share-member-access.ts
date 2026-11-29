import { randomUUID } from 'node:crypto';
import type { Kysely, Transaction } from 'kysely';
import type { Database } from './schema.js';
import type { NetworkShareAccessMode, NetworkShareFolderAccess } from './network-shares.js';

/** A project member whose network share access is set per folder. */
export interface NetworkShareTeamMember {
  userId: string;
  displayName: string | null;
}

export interface NetworkShareMemberLevel {
  folderId: string;
  userId: string;
  accessMode: NetworkShareAccessMode;
}

/**
 * Whose level applies to a person in a project: owners and administrators
 * take the folder's own level, team members their own one, everyone else
 * none.
 */
export type NetworkShareRole = 'owner' | 'member' | 'none';

export class NetworkShareMemberError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NetworkShareMemberError';
  }
}

/**
 * Per-member levels in a project's network share folders (ADR 0023). The
 * project's creator, its managers and instance administrators are not team
 * members here: the folder's own level is theirs.
 */
export class NetworkShareMemberAccessStore {
  constructor(private readonly getDb: () => Kysely<Database>) {}

  private get db(): Kysely<Database> {
    return this.getDb();
  }

  private teamMembersQuery(db: Kysely<Database>, projectId: string) {
    return db
      .selectFrom('project_memberships as m')
      .innerJoin('users as u', 'u.id', 'm.user_id')
      .innerJoin('projects as p', 'p.id', 'm.project_id')
      .where('m.project_id', '=', projectId)
      .where('u.status', '=', 'active')
      .where('u.role', '<>', 'administrator')
      .where('m.can_execute', '=', true)
      .where('m.can_manage', '=', false)
      .whereRef('m.user_id', '<>', 'p.created_by_user_id');
  }

  /** The members whose access is set per folder, in the order they joined. */
  async teamMembers(projectId: string): Promise<NetworkShareTeamMember[]> {
    const rows = await this.teamMembersQuery(this.db, projectId)
      .select(['m.user_id', 'u.display_name'])
      .orderBy('m.created_at')
      .orderBy('m.user_id')
      .execute();
    return rows.map((row) => ({ userId: row.user_id, displayName: row.display_name }));
  }

  /** Every team member's level in the project's folders; owners are not listed. */
  async levels(projectId: string): Promise<NetworkShareMemberLevel[]> {
    const rows = await this.teamMembersQuery(this.db, projectId)
      .innerJoin('project_network_share_member_access as a', (join) =>
        join.onRef('a.project_id', '=', 'm.project_id').onRef('a.user_id', '=', 'm.user_id'),
      )
      .select(['a.folder_id', 'a.user_id', 'a.access_mode'])
      .execute();
    return rows.map((row) => ({
      folderId: row.folder_id,
      userId: row.user_id,
      accessMode: row.access_mode,
    }));
  }

  /** How the person's level in the project's folders is decided. */
  async role(projectId: string, userId: string): Promise<NetworkShareRole> {
    const row = await this.db
      .selectFrom('users as u')
      .leftJoin('project_memberships as m', (join) =>
        join.onRef('m.user_id', '=', 'u.id').on('m.project_id', '=', projectId),
      )
      .select([
        'u.role',
        'u.status',
        'm.can_execute',
        'm.can_manage',
        (eb) =>
          eb
            .selectFrom('projects')
            .select('created_by_user_id')
            .where('id', '=', projectId)
            .as('created_by_user_id'),
      ])
      .where('u.id', '=', userId)
      .executeTakeFirst();
    if (row === undefined || row.status !== 'active') return 'none';
    // The creator always holds the project, whatever their membership row says.
    if (row.role === 'administrator' || row.created_by_user_id === userId) return 'owner';
    if (row.can_execute !== true) return 'none';
    if (row.can_manage === true) return 'owner';
    return 'member';
  }

  /** The person's own levels by folder; a folder without one is no access. */
  async memberLevels(
    projectId: string,
    userId: string,
  ): Promise<Map<string, NetworkShareAccessMode>> {
    const rows = await this.db
      .selectFrom('project_network_share_member_access')
      .select(['folder_id', 'access_mode'])
      .where('project_id', '=', projectId)
      .where('user_id', '=', userId)
      .execute();
    return new Map(rows.map((row) => [row.folder_id, row.access_mode]));
  }

  /**
   * Sets team members' levels in one folder; members not named keep theirs.
   * Every change gives the folder a new revision, so a card approved under
   * the old levels no longer matches. Returns false when the folder is not
   * the project's.
   */
  async setLevels(
    projectId: string,
    folderId: string,
    levels: readonly { userId: string; accessMode: NetworkShareFolderAccess }[],
  ): Promise<boolean> {
    return this.db.transaction().execute(async (tx) => {
      const folder = await tx
        .selectFrom('project_network_share_folders')
        .select('id')
        .where('project_id', '=', projectId)
        .where('id', '=', folderId)
        .forUpdate()
        .executeTakeFirst();
      if (!folder) return false;
      await this.write(tx, projectId, folderId, levels);
      return true;
    });
  }

  /** Writes levels inside the caller's transaction; the folder must be locked by then. */
  async write(
    tx: Transaction<Database>,
    projectId: string,
    folderId: string,
    levels: readonly { userId: string; accessMode: NetworkShareFolderAccess }[],
  ): Promise<void> {
    if (levels.length === 0) return;
    const members = new Set(
      (await this.teamMembersQuery(tx, projectId).select('m.user_id').execute()).map(
        (row) => row.user_id,
      ),
    );
    for (const level of levels)
      if (!members.has(level.userId))
        throw new NetworkShareMemberError(
          'Access can only be set for team members who may work with agents in this project.',
        );
    for (const level of levels) {
      const accessMode = level.accessMode;
      if (accessMode === 'none') {
        await tx
          .deleteFrom('project_network_share_member_access')
          .where('folder_id', '=', folderId)
          .where('user_id', '=', level.userId)
          .execute();
        continue;
      }
      await tx
        .insertInto('project_network_share_member_access')
        .values({
          folder_id: folderId,
          project_id: projectId,
          user_id: level.userId,
          access_mode: accessMode,
        })
        .onConflict((conflict) =>
          conflict.columns(['folder_id', 'user_id']).doUpdateSet({ access_mode: accessMode }),
        )
        .execute();
    }
    await tx
      .updateTable('project_network_share_folders')
      .set({ revision: randomUUID() })
      .where('id', '=', folderId)
      .execute();
  }
}
