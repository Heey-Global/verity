// What the signed-in person may do in a project, as the settings screens show
// it (ADR 0023 §1). The app only leaves out what the server would refuse; every
// route checks again. A server that predates a field reports nothing for it,
// and the app then keeps offering what it offered before.
import type { ProjectDetail } from '@verity/mobile';

export interface ProjectAccess {
  /** Instance administration: sandbox, allowed agents, design, connections. */
  administrator: boolean;
  /** Execute: starting sessions, and with that a default model. */
  execute: boolean;
  /** Code: Doppler, the person's own GitHub account, vulnerability findings. */
  code: boolean;
  /** Manage: the team, repositories, Assistant and QA. */
  manage: boolean;
  /** Deleting the project: its creator or an administrator. */
  remove: boolean;
}

export function projectAccess(viewer: ProjectDetail['viewer']): ProjectAccess {
  return {
    administrator: viewer?.isAdministrator ?? true,
    execute: viewer?.canExecute ?? true,
    code: viewer?.canCode ?? true,
    manage: viewer?.canManage ?? true,
    remove: viewer?.canDelete ?? true,
  };
}

/**
 * What the person may do with a session: its project's rights, or, for a
 * session outside any project this person can see, what an administrator may,
 * since the server gives those sessions to administrators alone.
 * `administrator` is the profile's role, `undefined` until it answered.
 */
export function sessionProjectAccess(
  project: { viewer?: ProjectDetail['viewer'] } | undefined,
  administrator: boolean | undefined,
): ProjectAccess {
  if (project !== undefined) return projectAccess(project.viewer);
  const allowed = administrator !== false;
  return {
    administrator: allowed,
    execute: allowed,
    code: allowed,
    manage: allowed,
    remove: allowed,
  };
}

/**
 * What a session row offers: renaming needs Execute, deleting Manage, and a
 * star only read access, which a session outside a project gives an
 * administrator alone (ADR 0023 §1).
 */
export function sessionRowRights(
  project: { viewer?: ProjectDetail['viewer'] } | undefined,
  administrator: boolean | undefined,
): { canRun: boolean; canRemove: boolean; canStar: boolean } {
  const access = sessionProjectAccess(project, administrator);
  return {
    canRun: access.execute,
    canRemove: access.manage,
    canStar: project !== undefined || administrator !== false,
  };
}
