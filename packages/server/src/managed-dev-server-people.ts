import type { ManagedDevServerRecord } from '@verity/store';

import { ManagedDevServerError } from './managed-dev-server-error.js';
import type { ManagedDevServerManagerOptions } from './managed-dev-server-options.js';
import { originalSandboxUser } from './project-sandbox.js';

export type StartedBy = 'agent' | 'operator' | 'recovery';

/** The person a start acts for: the requester, or for the agent its running turn's. */
export async function personFor(
  options: Pick<ManagedDevServerManagerOptions, 'agentPerson' | 'store'>,
  sessionId: string,
  projectId: string,
  by: StartedBy,
  requester: string | null | undefined,
): Promise<string | null> {
  if (by !== 'agent') return requester ?? null;
  if (options.agentPerson === undefined) return null;
  const person = await options.agentPerson(sessionId);
  if (person === undefined)
    throw new ManagedDevServerError('the session has no running turn to act for', 409);
  // The session in the request can only name a turn running in the authenticated sandbox.
  if (
    requester != null &&
    requester !== (person ?? (await originalSandboxUser(options.store, projectId)))
  )
    throw new ManagedDevServerError('The session is running in a different sandbox.', 403);
  return person;
}

/** Secret-bearing starts require the runner’s own approval (ADR 0023 §3). */
export function assertOwnApproval(
  entry: ManagedDevServerRecord,
  by: StartedBy,
  person: string | null,
): void {
  if (
    by !== 'recovery' &&
    person !== null &&
    entry.secretBindings.length > 0 &&
    entry.approvedBy !== person
  )
    throw new ManagedDevServerError(
      'Review and approve this server yourself before starting it with its secrets.',
      409,
    );
}
