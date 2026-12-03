// What the signed-in person may do on a session's screen (ADR 0023 §1). The
// server checks every action again; the screen only leaves out what it would
// refuse, so a member is not offered a button that fails when pressed.
import type { SessionDetail } from '@verity/mobile';

import { projectAccess } from './projectAccess';

export interface SessionAccess {
  /** Whether the session detail has answered. Until then nothing is offered,
   *  but the screen does not yet tell the person they may only read. */
  known: boolean;
  /** Execute: sending, answering the agent's requests, plan and mockup
   *  decisions, changing files, starting a preview and renaming the session. */
  run: boolean;
  /** Code: switching branches, adding the session's changes to the project,
   *  merging its pull request and restoring its code workspace. */
  code: boolean;
  /** Manage: deleting the session, which removes it for everyone. Not
   *  `viewer.canDelete`: that answers for deleting the project. */
  remove: boolean;
  /** Instance administration: Google accounts and their connectors, Google
   *  Drive, meeting calendars and moving a session between projects. */
  administrator: boolean;
}

/**
 * `viewer` comes with the session detail, `loaded` says whether that detail has
 * answered; `administrator` is the signed-in person's role from their profile,
 * `undefined` until it answered. A server that predates `viewer` reports
 * nothing, and the screen then keeps offering what it offered before; the
 * profile alone still withholds what only administrators use.
 */
export function sessionAccess(
  viewer: SessionDetail['viewer'],
  administrator: boolean | undefined,
  loaded: boolean,
): SessionAccess {
  if (!loaded)
    return { known: false, run: false, code: false, remove: false, administrator: false };
  const access = projectAccess(viewer);
  return {
    known: true,
    run: access.execute,
    code: access.code,
    remove: access.manage,
    administrator: access.administrator && administrator !== false,
  };
}
