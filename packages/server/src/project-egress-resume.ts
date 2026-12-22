import type { Conductor } from '@verity/session';
import type { EgressRequest, EventStore } from '@verity/store';

export type ProjectEgressResume = (input: {
  projectId: string;
  sessionId: string;
  userId: string;
  request: EgressRequest;
}) => Promise<boolean>;

const protocolLabel = (request: EgressRequest) =>
  `${request.target.host}, port ${request.target.port} (${request.target.protocol.toUpperCase()})`;

/** The turn that continues a session after a person approved the destination it needed. */
function formatEgressApprovedTurn(request: EgressRequest): string {
  return [
    `Network access approved: ${protocolLabel(request)}.`,
    request.temporary
      ? 'The approval lasts until this session ends or the sandbox restarts.'
      : request.expiresAt !== null
        ? 'The approval was given once and lasts five minutes; connect now.'
        : 'The approval is permanent for this project.',
    'Retry the step that needed this destination and continue the task. If it still fails, check the network status tool before retrying again.',
  ].join(' ');
}

/** Continue an idle session for the person who approved one of its destinations from that
 *  session. A busy session is left alone: its running turn can read the status itself.
 *  The approver needs execute permission, because the continued turn runs as them. */
export function createProjectEgressResume(deps: {
  store: Pick<EventStore, 'getSession' | 'hasProjectPermission'>;
  conductor: Pick<Conductor, 'dispatchTurnWhenIdle'>;
}): ProjectEgressResume {
  return async ({ projectId, sessionId, userId, request }) => {
    if (request.status !== 'allowed') return false;
    const session = await deps.store.getSession(sessionId);
    if (session?.projectId !== projectId) return false;
    if (!(await deps.store.hasProjectPermission(userId, projectId, 'execute'))) return false;
    const { accepted } = await deps.conductor.dispatchTurnWhenIdle(
      sessionId,
      formatEgressApprovedTurn(request),
      {},
      {
        durableDispatchId: `network-approval:${request.id}`,
        initiatedBy: { userId },
        validateSession: (current) => Promise.resolve(current.projectId === projectId),
      },
    );
    return accepted;
  };
}
