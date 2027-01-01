import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ProjectEgressError, type EgressGrant, type ProjectEgressStore } from '@verity/store';
import type { ProjectDestinationState } from './project-egress-lifecycle.js';
import { isPublicEgressTarget } from './project-egress-policy.js';
import { mandatoryEgressRoute } from './project-egress-classification.js';
import type { ProjectEgressResume } from './project-egress-resume.js';
import type { LocalNetworkGuard } from './local-network-guard.js';
import { isLocalNetworkTarget } from './local-network-target.js';

const params = z.object({ id: z.string().min(1) });
const target = z
  .object({
    host: z.string().min(1).max(253),
    protocol: z.enum(['tcp', 'udp']),
    port: z.number().int().min(1).max(65535),
  })
  .strict();
const decision = z
  .object({
    requestId: z.string().uuid(),
    revision: z.number().int().nonnegative(),
    allow: z.boolean(),
    duration: z.union([z.literal('always'), z.literal('for_now'), z.literal('once')]).optional(),
    sessionId: z.string().min(1).max(128).optional(),
    /** The session the person decided from; an approval continues it when it is idle. */
    resumeSessionId: z.string().min(1).max(128).optional(),
  })
  .strict();
const reopen = z.object({ target, revision: z.number().int().nonnegative() }).strict();
const revoke = z
  .object({ grantId: z.string().uuid(), revision: z.number().int().nonnegative() })
  .strict();

/** Built-in broker/system hostnames never become direct rules or cards. IP literals
 * and deployment-specific mandatoryHosts are only known to the host, which refuses
 * them at admission; such requests can still be recorded here but never take effect.
 */
class BrokerRequiredError extends Error {
  constructor(readonly route: string) {
    super('broker required');
  }
}
/** Renewals apply a new rule within moments; only a longer wait is worth showing. */
const SETTLING_MS = 10_000;
const SHOWN_STATES = 200;
/** Marks live internet rules the running sandbox does not have, so a saved rule is never
 * shown as working while connections fail. Unknown stays unmarked. */
async function markInactive(
  grants: readonly EgressGrant[],
  states: (targets: EgressGrant['target'][]) => Promise<ProjectDestinationState[] | undefined>,
): Promise<(EgressGrant & { inactive?: Exclude<ProjectDestinationState, 'active'> })[]> {
  const now = Date.now();
  const live = grants
    .filter(
      (grant) =>
        grant.revokedAt === undefined &&
        grant.expiredAt === undefined &&
        (grant.lifetime !== undefined || grant.expiresAt === null || grant.expiresAt > now) &&
        !isLocalNetworkTarget(grant.target),
    )
    .slice(0, SHOWN_STATES);
  const found = live.length
    ? await states(live.map((grant) => grant.target)).catch(() => undefined)
    : undefined;
  if (!found) return [...grants];
  const inactive = new Map<string, Exclude<ProjectDestinationState, 'active'>>();
  for (const [index, grant] of live.entries()) {
    const state = found[index];
    if (state === undefined || state === 'active') continue;
    const settling = state === 'pending' || state === 'not_granted';
    if (settling && grant.approvedAt > now - SETTLING_MS) continue;
    inactive.set(grant.id, state);
  }
  return grants.map((grant) => {
    const state = inactive.get(grant.id);
    return state ? { ...grant, inactive: state } : grant;
  });
}
const directEligible = (input: z.infer<typeof target>, local: boolean): void => {
  if (local && isLocalNetworkTarget(input)) return;
  if (!isPublicEgressTarget(input)) throw new ProjectEgressError('invalid');
  const route = mandatoryEgressRoute(input.host);
  if (route) throw new BrokerRequiredError(route);
};

/** Draft management only. There is intentionally no protected-mode activation endpoint. */
export function registerProjectEgressRoutes(
  app: FastifyInstance,
  store: ProjectEgressStore,
  status?: (projectId: string) => Promise<{
    protection: 'on' | 'off' | 'unavailable';
    sandboxProtection: 'protected' | 'open' | 'stopped' | 'unknown';
  }>,
  resume?: ProjectEgressResume,
  localNetwork?: Pick<LocalNetworkGuard, 'refresh'> & {
    /** Undefined for a project whose sandbox the guard does not cover. */
    status(projectId: string): Promise<ReturnType<LocalNetworkGuard['status']>>;
    problem: LocalNetworkGuard['problem'];
  },
  /** What the running protected sandbox really has; undefined when there is none. */
  destinations?: (
    projectId: string,
    targets: EgressGrant['target'][],
  ) => Promise<ProjectDestinationState[] | undefined>,
): void {
  const local = localNetwork !== undefined;
  /** A saved rule is enforced before the answer, so a retry right after it already works. */
  const enforce = async (): Promise<void> => localNetwork?.refresh();
  const user = (request: FastifyRequest): string => {
    if (!request.localUserId) throw new ProjectEgressError('forbidden');
    return request.localUserId;
  };
  app.register((app, _options, done) => {
    app.setErrorHandler((error, _request, reply) => {
      if (error instanceof ProjectEgressError) {
        const status = { invalid: 400, forbidden: 403, missing: 404, stale: 409, capacity: 429 }[
          error.code
        ];
        return reply.code(status).send({ error: error.code });
      }
      if (error instanceof BrokerRequiredError)
        return reply.code(403).send({ error: 'broker_required', route: error.route });
      if (error instanceof z.ZodError)
        return reply.code(400).send({ error: 'invalid egress input' });
      throw error;
    });
    app.get('/projects/:id/egress', async (request) => {
      const { id } = params.parse(request.params);
      const policy = await store.read(id, user(request));
      const includeStatus = z.object({ status: z.literal('1').optional() }).parse(request.query);
      const current = status && includeStatus.status ? await status(id) : undefined;
      const read = {
        ...policy,
        ...current,
        ...(destinations && current?.sandboxProtection === 'protected'
          ? {
              grants: await markInactive(policy.grants, (targets) => destinations(id, targets)),
            }
          : {}),
      };
      const covered = await localNetwork?.status(id);
      // Tells newer apps this server accepts "Allow once"; older apps ignore the field.
      return {
        enforcement: 'unavailable',
        policy: {
          ...read,
          allowOnce: true,
          ...(covered === undefined ? {} : { localNetwork: covered }),
          ...(covered === 'open' ? { localNetworkProblem: localNetwork?.problem() } : {}),
        },
      };
    });
    app.post('/projects/:id/egress/requests', async (request) => {
      const input = target.parse(request.body);
      directEligible(input, local);
      return {
        enforcement: 'unavailable',
        request: await store.request(params.parse(request.params).id, user(request), input),
      };
    });
    app.post('/projects/:id/egress/decisions', async (request) => {
      const input = decision.parse(request.body);
      if (
        (input.duration === 'for_now') !== (input.sessionId !== undefined) ||
        (!input.allow && input.duration !== undefined)
      )
        throw new ProjectEgressError('invalid');
      const duration =
        input.sessionId !== undefined
          ? { sessionId: input.sessionId }
          : input.duration === 'always' || input.duration === 'once'
            ? input.duration
            : undefined;
      if (input.allow) {
        // Requests stored before classification existed cannot be approved either.
        const policy = await store.read(params.parse(request.params).id, user(request));
        const pending = Object.values(policy.requests).find((r) => r.id === input.requestId);
        if (!pending) throw new ProjectEgressError('missing');
        directEligible(pending.target, local);
      }
      const projectId = params.parse(request.params).id;
      const userId = user(request);
      const decided = await store.decide(
        projectId,
        userId,
        input.requestId,
        input.revision,
        input.allow,
        duration,
      );
      await enforce();
      // The decision is saved either way; a session that cannot continue is no error.
      const resumed =
        // Only an explicit duration tells the agent truthfully how long the approval lasts.
        input.allow && input.duration !== undefined && input.resumeSessionId !== undefined && resume
          ? await resume({
              projectId,
              sessionId: input.resumeSessionId,
              userId,
              request: decided,
            }).catch((err: unknown) => {
              request.log.warn({ err }, 'Could not continue the session after a network approval');
              return false;
            })
          : false;
      return { enforcement: 'unavailable', request: decided, resumed };
    });
    app.post('/projects/:id/egress/reopen', async (request) => {
      const input = reopen.parse(request.body);
      directEligible(input.target, local);
      return {
        enforcement: 'unavailable',
        request: await store.reopen(
          params.parse(request.params).id,
          user(request),
          input.target,
          input.revision,
        ),
      };
    });
    app.post('/projects/:id/egress/host-block', async (request) => {
      const input = z
        .object({
          host: z.string().min(1).max(253),
          revision: z.number().int().nonnegative(),
          blocked: z.boolean(),
        })
        .strict()
        .parse(request.body);
      await store.setHostBlocked(
        params.parse(request.params).id,
        user(request),
        input.host,
        input.revision,
        input.blocked,
      );
      await enforce();
      return { enforcement: 'unavailable' };
    });
    app.post('/projects/:id/egress/revoke', async (request) => {
      const input = revoke.parse(request.body);
      await store.revoke(
        params.parse(request.params).id,
        user(request),
        input.grantId,
        input.revision,
      );
      await enforce();
      return { enforcement: 'unavailable' };
    });
    app.post('/projects/:id/egress/permanent', async (request) => {
      const input = reopen.parse(request.body);
      directEligible(input.target, local);
      const grant = await store.setPermanent(
        params.parse(request.params).id,
        user(request),
        input.target,
        input.revision,
      );
      await enforce();
      return { enforcement: 'unavailable', grant };
    });
    app.post('/projects/:id/egress/remove-request', async (request) => {
      const input = z
        .object({ requestId: z.string().uuid(), revision: z.number().int().nonnegative() })
        .strict()
        .parse(request.body);
      await store.removeRequest(
        params.parse(request.params).id,
        user(request),
        input.requestId,
        input.revision,
      );
      return { enforcement: 'unavailable' };
    });
    done();
  });
}
