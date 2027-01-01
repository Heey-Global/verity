import { z } from 'zod';
import { auditEventListSchema } from './audit.js';

/** Why the local network block is missing. A reason from a newer Server reads as `internal`. */
const localNetworkProblem = z
  .enum([
    'no_container_image',
    'other_installation',
    'guard_container',
    'guard_unreachable',
    'firewall_rules',
    'internal',
  ])
  .catch('internal');
export type LocalNetworkProblem = z.infer<typeof localNetworkProblem>;

/** What the Server's settings say about networks. */
export const networkSettingsShape = {
  /** System-wide network protection, and whether this host's egress service answers. */
  projectEgressEnabled: z.boolean().optional(),
  projectEgressAvailable: z.boolean().optional(),
  projectEgressStatus: z.object({ available: z.boolean(), reason: z.string().max(64) }).optional(),
  /** Set where an update closed the local network to projects that already existed. */
  localNetworkChanged: z.boolean().optional(),
  /** Set while sandboxes reach the local network because the block could not be set up. */
  localNetworkProblem: localNetworkProblem.optional(),
};

const target = z.object({
  host: z.string().min(1),
  protocol: z.enum(['tcp', 'udp']),
  port: z.number().int().min(1).max(65535),
});
const projectEgressRequestSchema = z.object({
  id: z.string().uuid(),
  target,
  revision: z.number().int().nonnegative(),
  requestedBy: z.array(z.string()),
  createdAt: z.number(),
  expiresAt: z.number().nullable(),
  status: z.enum(['pending', 'allowed', 'denied']),
  decidedBy: z.string().optional(),
  decidedAt: z.number().optional(),
  sandboxGeneration: z.string().optional(),
});
const destinationInactive = z
  .enum([
    'pending',
    'not_granted',
    'dns_failed',
    'not_public',
    'broker_required',
    'protected_address',
    'check_failed',
  ])
  .catch('pending');
export type ProjectDestinationInactive = z.infer<typeof destinationInactive>;
export const projectEgressPolicySchema = z.object({
  protection: z.enum(['on', 'off', 'unavailable']).optional(),
  sandboxProtection: z.enum(['protected', 'open', 'stopped', 'unknown']).optional(),
  /** Whether the local network needs approvals; absent from servers that cannot block it. */
  localNetwork: z.enum(['enforced', 'open']).optional(),
  localNetworkProblem: localNetworkProblem.optional(),
  revision: z.number().int().nonnegative(),
  /** Absent from servers that predate "Allow once"; they accept only always and for_now. */
  allowOnce: z.literal(true).optional(),
  requests: z.record(z.string(), projectEgressRequestSchema),
  blockedHosts: z
    .record(z.string(), z.object({ blockedBy: z.string(), blockedAt: z.number() }))
    .optional(),
  grants: z.array(
    z.object({
      id: z.string().uuid(),
      target,
      approvedBy: z.string(),
      approvedAt: z.number(),
      expiresAt: z.number().nullable(),
      revokedAt: z.number().optional(),
      lifetime: z.object({ sessionId: z.string(), sandboxGeneration: z.string() }).optional(),
      /** Why the running sandbox does not have this rule; a newer reason reads as `pending`. */
      inactive: destinationInactive.optional(),
    }),
  ),
});
export type ProjectEgressPolicy = z.infer<typeof projectEgressPolicySchema>;

type Request = (path: string, init: RequestInit) => Promise<Response>;

export function createProjectEgressClient(request: Request) {
  return {
    projectNetworkActivity: async (id: string, before?: string) => {
      const suffix = before === undefined ? '' : `?before=${encodeURIComponent(before)}`;
      const res = await request(`/projects/${encodeURIComponent(id)}/egress/activity${suffix}`, {
        method: 'GET',
      });
      return auditEventListSchema.parse(await res.json());
    },

    getProjectEgress: async (id: string, includeStatus = false): Promise<ProjectEgressPolicy> => {
      const suffix = includeStatus ? '?status=1' : '';
      const res = await request(`/projects/${encodeURIComponent(id)}/egress${suffix}`, {
        method: 'GET',
      });
      return z.object({ policy: projectEgressPolicySchema }).parse(await res.json()).policy;
    },

    decideProjectEgress: async (
      id: string,
      input: {
        requestId: string;
        revision: number;
        allow: boolean;
        /** `once` admits the target for five minutes; `for_now` needs `sessionId`. */
        duration?: 'always' | 'once' | 'for_now';
        sessionId?: string;
        /** Continue this idle session after an approval, as the deciding person. */
        resumeSessionId?: string;
      },
    ): Promise<void> => {
      const res = await request(`/projects/${encodeURIComponent(id)}/egress/decisions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
      z.object({ request: projectEgressRequestSchema }).parse(await res.json());
    },

    reopenProjectEgress: async (
      id: string,
      input: { target: { host: string; protocol: 'tcp' | 'udp'; port: number }; revision: number },
    ): Promise<void> => {
      const res = await request(`/projects/${encodeURIComponent(id)}/egress/reopen`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
      z.object({ request: projectEgressRequestSchema }).parse(await res.json());
    },

    setProjectEgressHostBlocked: async (
      id: string,
      input: { host: string; revision: number; blocked: boolean },
    ): Promise<void> => {
      await request(`/projects/${encodeURIComponent(id)}/egress/host-block`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
    },

    /** A permanent rule before anything asked for it. */
    allowProjectEgress: async (
      id: string,
      input: { target: { host: string; protocol: 'tcp' | 'udp'; port: number }; revision: number },
    ): Promise<void> => {
      await request(`/projects/${encodeURIComponent(id)}/egress/permanent`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
    },

    revokeProjectEgress: async (
      id: string,
      input: { grantId: string; revision: number },
    ): Promise<void> => {
      await request(`/projects/${encodeURIComponent(id)}/egress/revoke`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
    },
  };
}
