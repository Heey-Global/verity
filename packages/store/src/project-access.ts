import type { Kysely } from 'kysely';
import type { ProjectPermission } from './project-team.js';
import type { Database } from './schema.js';

/** One person's rights in one project, as {@link ProjectAccessStore.listProjectRights} reads them. */
export interface ProjectRights {
  read: boolean;
  execute: boolean;
  code: boolean;
  manage: boolean;
  creator: boolean;
}

export class ProjectAccessStore {
  constructor(private readonly currentDb: () => Kysely<Database>) {}

  private get db(): Kysely<Database> {
    return this.currentDb();
  }

  /** Whether `userId` created the project (ADR 0023). */
  async isProjectCreator(userId: string, projectId: string): Promise<boolean> {
    const row = await this.db
      .selectFrom('projects')
      .select('created_by_user_id')
      .where('id', '=', projectId)
      .executeTakeFirst();
    return row?.created_by_user_id === userId;
  }

  /** Project permissions come from an active user's membership. */
  async hasProjectPermission(
    userId: string,
    projectId: string,
    permission: ProjectPermission,
  ): Promise<boolean> {
    const membership = await this.db
      .selectFrom('project_memberships as m')
      .innerJoin('users as u', 'u.id', 'm.user_id')
      .innerJoin('projects as p', 'p.id', 'm.project_id')
      .selectAll('m')
      .select(['u.status', 'u.role', 'p.kind', 'p.created_by_user_id'])
      .where('m.user_id', '=', userId)
      .where('m.project_id', '=', projectId)
      .executeTakeFirst();
    if (membership === undefined || membership.status !== 'active') return false;
    if (
      membership.kind === 'control_plane' &&
      (membership.role !== 'administrator' || membership.created_by_user_id !== userId)
    ) {
      return false;
    }
    return membership[`can_${permission}`];
  }

  async isActiveAdministrator(userId: string): Promise<boolean> {
    const user = await this.db
      .selectFrom('users')
      .select(['role', 'status'])
      .where('id', '=', userId)
      .executeTakeFirst();
    return user?.role === 'administrator' && user.status === 'active';
  }

  async isActiveLocalUser(userId: string): Promise<boolean> {
    const user = await this.db
      .selectFrom('users')
      .select('status')
      .where('id', '=', userId)
      .executeTakeFirst();
    return user?.status === 'active';
  }

  /** Keep collection reads consistent with hasProjectPermission's control-plane rule. */
  async listReadableProjectIds(userId: string): Promise<string[]> {
    const memberships = await this.db
      .selectFrom('project_memberships as m')
      .innerJoin('users as u', 'u.id', 'm.user_id')
      .innerJoin('projects as p', 'p.id', 'm.project_id')
      .select([
        'm.project_id',
        'm.can_read',
        'u.status',
        'u.role',
        'p.kind',
        'p.created_by_user_id',
      ])
      .where('m.user_id', '=', userId)
      .execute();
    return memberships
      .filter(
        (membership) =>
          membership.status === 'active' &&
          membership.can_read &&
          (membership.kind !== 'control_plane' ||
            (membership.role === 'administrator' && membership.created_by_user_id === userId)),
      )
      .map((membership) => membership.project_id);
  }

  /** Every project right of `userId` in one read, keyed by project: what
   * {@link hasProjectPermission} would answer per right, plus whether the person
   * created the project. Projects without a usable membership are absent. */
  async listProjectRights(userId: string): Promise<Map<string, ProjectRights>> {
    const memberships = await this.db
      .selectFrom('project_memberships as m')
      .innerJoin('users as u', 'u.id', 'm.user_id')
      .innerJoin('projects as p', 'p.id', 'm.project_id')
      .select([
        'm.project_id',
        'm.can_read',
        'm.can_execute',
        'm.can_code',
        'm.can_manage',
        'u.status',
        'u.role',
        'p.kind',
        'p.created_by_user_id',
      ])
      .where('m.user_id', '=', userId)
      .execute();
    const rights = new Map<string, ProjectRights>();
    for (const membership of memberships) {
      if (membership.status !== 'active') continue;
      const creator = membership.created_by_user_id === userId;
      if (membership.kind === 'control_plane' && (membership.role !== 'administrator' || !creator))
        continue;
      rights.set(membership.project_id, {
        read: membership.can_read,
        execute: membership.can_execute,
        code: membership.can_code,
        manage: membership.can_manage,
        creator,
      });
    }
    return rights;
  }

  /** Delete every standing grant a person gave in a project (ADR 0023 §6). */
  async deleteUserProjectGrants(projectId: string, userId: string): Promise<number> {
    const result = await this.db
      .deleteFrom('secret_provider_permissions')
      .where('project_id', '=', projectId)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    return Number(result.numDeletedRows);
  }

  /** Active users holding a project permission — the notification audience
   * for project work that has no individual initiator. Same control-plane rule
   * as {@link hasProjectPermission}. */
  async listProjectUserIds(
    projectId: string,
    permission: 'read' | 'execute' | 'manage',
  ): Promise<string[]> {
    const rows = await this.db
      .selectFrom('project_memberships as m')
      .innerJoin('users as u', 'u.id', 'm.user_id')
      .innerJoin('projects as p', 'p.id', 'm.project_id')
      .select([
        'm.user_id',
        'm.can_read',
        'm.can_execute',
        'm.can_manage',
        'u.status',
        'u.role',
        'p.kind',
        'p.created_by_user_id',
      ])
      .where('m.project_id', '=', projectId)
      .execute();
    return rows
      .filter(
        (row) =>
          row.status === 'active' &&
          row[`can_${permission}`] &&
          (row.kind !== 'control_plane' ||
            (row.role === 'administrator' && row.created_by_user_id === row.user_id)),
      )
      .map((row) => row.user_id);
  }

  async listActiveAdministratorIds(): Promise<string[]> {
    const rows = await this.db
      .selectFrom('users')
      .select('id')
      .where('role', '=', 'administrator')
      .where('status', '=', 'active')
      .execute();
    return rows.map((row) => row.id);
  }
}
