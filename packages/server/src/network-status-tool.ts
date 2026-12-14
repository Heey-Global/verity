import { z } from 'zod';
import {
  canonicalEgressTarget,
  egressTargetKey,
  ProjectEgressError,
  type EgressPolicy,
  type EventStore,
  type ProjectRecord,
} from '@verity/store';
import { ControlPlaneSessionAuthorityError } from './session-handoff-tool.js';

export const networkStatusRequestSchema = z
  .object({
    action: z.literal('status'),
    host: z.string().min(1).max(253),
    port: z.number().int().min(1).max(65535),
    protocol: z.enum(['tcp', 'udp']).optional(),
  })
  .strict();

export const NETWORK_STATUS_TOOL_DESCRIPTION =
  "Read whether this project's sandbox may connect to one exact destination (host, port, protocol; protocol defaults to tcp). " +
  'Use it after a DNS lookup or connection fails while network protection may be active. ' +
  'Returns status allowed, allowed_for_now, pending, denied, blocked or not_requested, plus whether the running sandbox is protected. ' +
  'The tool is read-only: it cannot request, approve or unblock a destination. Only a person can approve, in the Verity app. ' +
  'When the status is pending, tell the user which host and port are waiting and retry only after they approve. Do not retry denied or blocked destinations, and do not work around them through another host, port or proxy.';

export type NetworkDestinationStatus =
  'allowed' | 'allowed_for_now' | 'pending' | 'denied' | 'blocked' | 'not_requested';

type SandboxProtection = 'protected' | 'open' | 'stopped' | 'unknown';
type Input = { projectId: string; sessionId: string; turnId: string; request: unknown };

const NOTES: Record<NetworkDestinationStatus, string> = {
  allowed: 'This destination is approved for the project.',
  allowed_for_now:
    'This destination is approved for this session until it ends or the sandbox restarts.',
  pending:
    'A person must approve this destination in the Verity app. Tell the user and retry only after approval.',
  denied: 'A person denied this destination. Do not retry it; ask the user how to proceed.',
  blocked: 'This host is blocked for the project. Do not retry it or route around the block.',
  not_requested:
    'No current request or approval exists. A protected sandbox requests approval when it looks up the host; tell the user if the connection keeps failing.',
};

/** Classify one destination against the stored policy. Lifetime grants of other
 *  sessions are invisible here: they do not let this session connect. */
export function networkDestinationStatus(
  policy: EgressPolicy,
  target: { host: string; protocol: 'tcp' | 'udp'; port: number },
  sessionId: string,
  now: number,
): NetworkDestinationStatus {
  if (policy.blockedHosts?.[target.host]) return 'blocked';
  const key = egressTargetKey(target);
  let lifetime = false;
  for (const grant of policy.grants) {
    if (grant.revokedAt !== undefined || grant.expiredAt !== undefined) continue;
    if (egressTargetKey(grant.target) !== key) continue;
    if (grant.lifetime === undefined) {
      if (grant.expiresAt === null || grant.expiresAt > now) return 'allowed';
    } else if (grant.lifetime.sessionId === sessionId) lifetime = true;
  }
  if (lifetime) return 'allowed_for_now';
  const latest = Object.values(policy.requests)
    .filter((request) => egressTargetKey(request.target) === key)
    .sort((a, b) => b.createdAt - a.createdAt)[0];
  if (latest?.status === 'pending' && latest.revision === policy.revision) return 'pending';
  if (latest?.status === 'denied') return 'denied';
  return 'not_requested';
}

/** Read-only destination status for an agent in a project session. It names no
 *  project or session itself: both come from the authenticated gateway call. */
export function createNetworkStatusTool(deps: {
  store: Pick<EventStore, 'getSession' | 'getProject' | 'projectEgress'>;
  sandboxProtection?: ((project: ProjectRecord) => Promise<SandboxProtection>) | undefined;
  now?: () => number;
}) {
  const authorize = async (input: Input) => {
    const request = networkStatusRequestSchema.parse(input.request);
    const session = await deps.store.getSession(input.sessionId);
    if (session?.projectId !== input.projectId)
      throw new ControlPlaneSessionAuthorityError(
        'Network status is restricted to the calling project session.',
      );
    return request;
  };
  return {
    authorize,
    async invoke(input: Input) {
      const request = await authorize(input);
      let target;
      try {
        target = canonicalEgressTarget({
          host: request.host,
          port: request.port,
          protocol: request.protocol ?? 'tcp',
        });
      } catch (error) {
        if (error instanceof ProjectEgressError)
          throw new ControlPlaneSessionAuthorityError(
            'Use one exact host name or IP address, without a scheme, path or wildcard.',
          );
        throw error;
      }
      // The session's own project, read without a user's management rights: the
      // agent only learns the state of a destination it already tried to reach.
      const policy = await deps.store.projectEgress.readForAdmission(input.projectId);
      const status = networkDestinationStatus(
        policy,
        target,
        input.sessionId,
        (deps.now ?? Date.now)(),
      );
      const project = await deps.store.getProject(input.projectId);
      const sandbox =
        project && deps.sandboxProtection
          ? await deps.sandboxProtection(project).catch(() => 'unknown' as const)
          : 'unknown';
      return { target, status, sandbox, note: NOTES[status] };
    },
  };
}
