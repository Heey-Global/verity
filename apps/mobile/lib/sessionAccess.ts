// What the signed-in person may do on a session's screen (ADR 0023 §1). The
// server checks every action again; the screen only leaves out what it would
// refuse, so a member is not offered a button that fails when pressed.
import type { SessionDetail } from '@verity/mobile';

import { projectAccess } from './projectAccess';

export interface SessionAccess {
  /** Execute: sending, answering the agent's requests, changing files,
   *  starting a preview and renaming the session. */
  run: boolean;
  /** Manage: deleting the session, which removes it for everyone. Not
   *  `viewer.canDelete`: that answers for deleting the project. */
  remove: boolean;
  /** Instance administration: Google accounts and their connectors, Google
   *  Drive, meeting calendars and moving a session between projects. */
  administrator: boolean;
}

/**
 * `viewer` comes with the session detail; `administrator` is the signed-in
 * person's role from their profile, `undefined` until it answered. A server
 * that predates `viewer` reports nothing, and the screen then keeps offering
 * what it offered before; the profile alone still withholds what only
 * administrators use.
 */
export function sessionAccess(
  viewer: SessionDetail['viewer'],
  administrator: boolean | undefined,
): SessionAccess {
  const access = projectAccess(viewer);
  return {
    run: access.execute,
    remove: access.manage,
    administrator: access.administrator && administrator !== false,
  };
}
