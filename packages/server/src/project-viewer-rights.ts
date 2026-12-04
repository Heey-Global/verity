import type { EventStore, ProjectRights } from '@verity/store';

/**
 * What a person may do in one project, so the app offers only that (ADR 0023
 * §1). The routes check again; this only spares an action the server would
 * refuse. Project detail, the project list and session detail all carry it in
 * this one shape, so a screen gates a button the same way wherever it sits.
 */
export interface ProjectViewer {
  canExecute: boolean;
  canCode: boolean;
  canManage: boolean;
  isAdministrator: boolean;
  /** As `DELETE /projects/:id` decides: an administrator, or the creator while still a member. */
  canDelete: boolean;
}

export type ProjectViewerStore = Pick<
  EventStore,
  'isActiveAdministrator' | 'hasProjectPermission' | 'isProjectCreator' | 'listProjectRights'
>;

/** Without accounts the one operator may do everything, and the route policy
 *  lets an administrator use every route. */
export const ADMINISTRATOR_VIEWER: ProjectViewer = Object.freeze({
  canExecute: true,
  canCode: true,
  canManage: true,
  isAdministrator: true,
  canDelete: true,
});

const NO_RIGHTS: ProjectRights = {
  read: false,
  execute: false,
  code: false,
  manage: false,
  creator: false,
};

function memberViewer(rights: ProjectRights): ProjectViewer {
  return {
    canExecute: rights.execute,
    canCode: rights.code,
    canManage: rights.manage,
    isAdministrator: false,
    canDelete: rights.read && rights.creator,
  };
}

export interface ProjectViewerRights {
  /** The viewer's rights in one project. */
  inProject(viewer: string, projectId: string): Promise<ProjectViewer>;
  /** The viewer's rights in each listed project, from one membership read. */
  inProjects(viewer: string, projectIds: readonly string[]): Promise<Map<string, ProjectViewer>>;
  /** Outside any project only administrators act, as the route policy decides. */
  outsideProjects(viewer: string): Promise<ProjectViewer>;
}

export function createProjectViewerRights(
  store: ProjectViewerStore,
  accountsEnabled: () => boolean,
): ProjectViewerRights {
  const unrestricted = async (viewer: string): Promise<boolean> =>
    !accountsEnabled() || (await store.isActiveAdministrator(viewer));
  return {
    inProject: async (viewer, projectId) => {
      if (await unrestricted(viewer)) return ADMINISTRATOR_VIEWER;
      const [canExecute, canCode, canManage, canRead] = await Promise.all(
        (['execute', 'code', 'manage', 'read'] as const).map((permission) =>
          store.hasProjectPermission(viewer, projectId, permission),
        ),
      );
      return memberViewer({
        execute: canExecute!,
        code: canCode!,
        manage: canManage!,
        read: canRead!,
        creator: canRead! && (await store.isProjectCreator(viewer, projectId)),
      });
    },
    inProjects: async (viewer, projectIds) => {
      if (await unrestricted(viewer))
        return new Map(projectIds.map((id) => [id, ADMINISTRATOR_VIEWER]));
      const rights = await store.listProjectRights(viewer);
      return new Map(projectIds.map((id) => [id, memberViewer(rights.get(id) ?? NO_RIGHTS)]));
    },
    outsideProjects: async (viewer) =>
      (await unrestricted(viewer)) ? ADMINISTRATOR_VIEWER : memberViewer(NO_RIGHTS),
  };
}
