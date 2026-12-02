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
