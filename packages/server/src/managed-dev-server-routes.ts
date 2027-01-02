import { managedServerProviderSnapshotSchema } from '@verity/events';
import { deviceSignedApprovalSchema } from '@verity/secret-contracts';
import type { EventStore } from '@verity/store';
import { viewerId } from './view-state-routes.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { bearerToken } from './auth.js';
import type { GhTokenCapabilityRegistry } from './github-token-broker.js';
import { internalConnectionIdentity } from './internal-listener.js';
import {
  ManagedDevServerError,
  type ManagedDevServerManager,
  type ManagedServerView,
} from './managed-dev-server-manager.js';
import { MANAGED_PLAINTEXT_AUTHORITY_PREFIX } from './managed-dev-server-secrets.js';
import type { PreviewLifecycle } from './preview-lifecycle.js';
import { signedForOnce } from './managed-dev-server-approval-scope.js';

const sessionParams = z.object({ sessionId: z.string().min(1) });
/** Start from Shared online leaves Local off; absent keeps what the instance had. */
const startBody = z.object({ local: z.boolean().optional() }).strict();
const serverParams = sessionParams.extend({ serverId: z.string().min(1) });

async function respond<T>(reply: FastifyReply, operation: () => Promise<T>): Promise<T | void> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof z.ZodError) return reply.code(400).send({ error: error.message });
    if (error instanceof ManagedDevServerError)
      return reply.code(error.statusCode).send({ error: error.message });
    throw error;
  }
}

/** Each server tells the app it may answer Allow once or Allow for this session. */
const answers = <T extends object>(server: T) => ({ ...server, allowOnce: true as const });

/** The app's view of the agent-configured servers (concept 2.6). */
export function registerManagedDevServerRoutes(
  app: FastifyInstance,
  deps: {
    manager?: ManagedDevServerManager | undefined;
    /** Brings back what was paused beside the server being started. */
    startGroup?: PreviewLifecycle['startGroup'] | undefined;
  },
): void {
  const startGroup: PreviewLifecycle['startGroup'] =
    deps.startGroup ?? ((_sessionId, _serverId, start) => start());
  const manager = (reply: FastifyReply) => {
    if (!deps.manager) {
      void reply.code(503).send({ error: 'managed dev servers are unavailable' });
      return undefined;
    }
    return deps.manager;
  };
  app.get('/sessions/:sessionId/managed-dev-servers', async (request, reply) => {
    const m = manager(reply);
    if (!m) return;
    return respond(reply, async () => ({
      servers: (await m.view(sessionParams.parse(request.params).sessionId)).map(answers),
    }));
  });
  const startWith = (
    m: ManagedDevServerManager,
    sessionId: string,
    serverId: string,
    request: FastifyRequest,
  ) => {
    const { local } = startBody.parse(request.body ?? {});
    return startGroup(sessionId, serverId, () =>
      m.start(sessionId, serverId, 'operator', { local, person: viewerId(request) }),
    );
  };
  const lifecycle =
    (action: 'start' | 'stop' | 'restart') =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      const m = manager(reply);
      if (!m) return;
      return respond(reply, async () => {
        const { sessionId, serverId } = serverParams.parse(request.params);
        const server =
          action === 'stop'
            ? await m.stop(
                sessionId,
                serverId,
                z
                  .object({ onlyIfUnshared: z.boolean().optional() })
                  .strict()
                  .parse(request.body ?? {}),
              )
            : action === 'restart'
              ? await m.restart(sessionId, serverId, 'operator', viewerId(request))
              : await startWith(m, sessionId, serverId, request);
        return { server: answers(server) };
      });
    };
  app.post('/sessions/:sessionId/managed-dev-servers/:serverId/local', async (request, reply) => {
    const m = manager(reply);
    if (!m) return;
    return respond(reply, async () => {
      const { sessionId, serverId } = serverParams.parse(request.params);
      const { on } = z.object({ on: z.boolean() }).strict().parse(request.body);
      return { server: answers(await m.setLocal(sessionId, serverId, on, viewerId(request))) };
    });
  });
  // Spelled out: the route-scope scan reads literal paths only.
  app.post('/sessions/:sessionId/managed-dev-servers/:serverId/start', lifecycle('start'));
  app.post('/sessions/:sessionId/managed-dev-servers/:serverId/stop', lifecycle('stop'));
  app.post('/sessions/:sessionId/managed-dev-servers/:serverId/restart', lifecycle('restart'));
  app.post('/sessions/:sessionId/managed-dev-servers/:serverId/approve', async (request, reply) => {
    const m = manager(reply);
    if (!m) return;
    return respond(reply, async () => {
      const { sessionId, serverId } = serverParams.parse(request.params);
      const { local, plaintextAcknowledged, deviceApproval, scope, ...seen } = z
        .object({
          command: z.string().min(1),
          workdir: z.string().min(1),
          secretBindings: z
            .array(z.object({ secretAlias: z.string(), env: z.string() }).strict())
            .max(16)
            .optional(),
          providerSnapshot: managedServerProviderSnapshotSchema
            .extend({
              authority: z
                .string()
                .regex(/^managed-doppler-v[12]:[a-f0-9]{64}$/)
                .optional(),
            })
            .strict()
            .nullable()
            .optional(),
          local: z.boolean().optional(),
          /** The app showed the plaintext warning (ADR 0036). */
          plaintextAcknowledged: z.literal(true).optional(),
          /** A statement signed on a registered device, for protected secrets (ADR 0038). */
          deviceApproval: deviceSignedApprovalSchema.optional(),
          /** Allow once (five minutes) or Allow for this session; absent from older apps. */
          scope: z.enum(['once', 'session']).optional(),
        })
        .strict()
        .parse(request.body);
      // An authority naming plaintext is approved only by an app that warned about it; the
      // manager refuses any other authority than the current one.
      // Allow once is signed for the five minutes it covers, so the Safe ends it too.
      if (scope === 'once' && deviceApproval && !signedForOnce(deviceApproval.statement))
        return reply.code(400).send({ error: 'Allow once must be signed for five minutes.' });
      if (
        seen.providerSnapshot?.authority?.startsWith(MANAGED_PLAINTEXT_AUTHORITY_PREFIX) &&
        plaintextAcknowledged !== true
      )
        return reply.code(409).send({
          code: 'plaintext_update_required',
          error: 'Update the app to allow plaintext. Nothing was approved.',
        });
      return {
        servers: (
          await m.approve(sessionId, serverId, seen, {
            local,
            approvedBy: viewerId(request),
            deviceApproval,
            scope,
          })
        ).map(answers),
      };
    });
  });
  app.get('/sessions/:sessionId/managed-dev-servers/:serverId/logs', async (request, reply) => {
    const m = manager(reply);
    if (!m) return;
    return respond(reply, async () => {
      const { sessionId, serverId } = serverParams.parse(request.params);
      return { logs: await m.logs(sessionId, serverId, viewerId(request)) };
    });
  });
  app.delete('/sessions/:sessionId/managed-dev-servers/:serverId', async (request, reply) => {
    const m = manager(reply);
    if (!m) return;
    return respond(reply, async () => {
      const { sessionId, serverId } = serverParams.parse(request.params);
      await m.remove(sessionId, serverId);
      return reply.code(204).send();
    });
  });
  app.post(
    '/sessions/:sessionId/managed-dev-server-instances/:instanceId/stop',
    async (request, reply) => {
      const m = manager(reply);
      if (!m) return;
      return respond(reply, async () => {
        const { sessionId, instanceId } = sessionParams
          .extend({ instanceId: z.string().min(1) })
          .parse(request.params);
        return { servers: (await m.stopElsewhere(sessionId, instanceId)).map(answers) };
      });
    },
  );
}

const agentBody = z
  .object({
    action: z.enum([
      'list',
      'add',
      'update',
      'remove',
      'start',
      'stop',
      'restart',
      'status',
      'logs',
    ]),
    sessionId: z.string().min(1),
    name: z.string().min(1).optional(),
    newName: z.string().min(1).optional(),
    command: z.string().min(1).optional(),
    workdir: z.string().optional(),
    secretBindings: z
      .array(z.object({ secretAlias: z.string(), env: z.string() }).strict())
      .max(16)
      .optional(),
  })
  .strict()
  .refine((value) => value.action === 'list' || value.name !== undefined, 'name is required')
  .refine((value) => value.action !== 'add' || value.command !== undefined, 'command is required');

/** One line the agent can repeat to the operator. Never names a sandbox port. */
export function describeForAgent(server: ManagedServerView): string {
  const instance = server.instance;
  if (!instance || instance.state === 'stopped') return `${server.name}: stopped`;
  if (instance.state === 'crashed')
    return `${server.name}: crashed. ${instance.detail ?? ''} Read the output with: verity-dev-server logs "${server.name}"`.trim();
  if (instance.state === 'starting') return `${server.name}: starting`;
  if (instance.url) {
    // Without VERITY_LOCAL_PREVIEW_HOST the server only knows itself as
    // localhost, which is wrong on the operator's devices; the app corrects the
    // host, the agent names the port on the Verity server instead.
    const url = new URL(instance.url);
    if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      return `${server.name}: running on port ${url.port} of the Verity server. Show it to the user as a preview.`;
    return `${server.name}: running at ${url.origin}`;
  }
  if (instance.awaitingApproval)
    return `${server.name}: running. The user approves its command when they open its preview`;
  return `${server.name}: running${instance.detail ? `. ${instance.detail}` : ''}`;
}

/**
 * `POST /internal/dev-servers`, called by the sandbox's `verity-dev-server`. Like
 * the memory broker it authenticates with the per-container capability and binds
 * to the project that capability resolves to; the session id in the body is only
 * attribution and must belong to that project.
 */
export function registerManagedDevServerAgentRoute(
  app: FastifyInstance,
  deps: {
    manager?: ManagedDevServerManager | undefined;
    /** Brings back what was paused beside the server being started. */
    startGroup?: PreviewLifecycle['startGroup'] | undefined;
    capabilities?: GhTokenCapabilityRegistry | undefined;
    eventStore: EventStore;
  },
): void {
  if (deps.capabilities === undefined) return;
  const capabilities = deps.capabilities;
  const withGroup = async <T>(
    m: ManagedDevServerManager,
    sessionId: string,
    name: string,
    start: () => Promise<T>,
  ): Promise<T> =>
    deps.startGroup
      ? deps.startGroup(sessionId, (await m.status(sessionId, name)).id, start)
      : start();
  app.post('/internal/dev-servers', async (request, reply) => {
    const presented = bearerToken(request.headers.authorization) ?? '';
    const binding = presented === '' ? undefined : await capabilities.resolve(presented);
    const socket = internalConnectionIdentity(request);
    if (
      binding === undefined ||
      socket === undefined ||
      socket.projectId !== binding.projectId ||
      socket.userId !== binding.userId ||
      socket.containerGeneration !== binding.containerGeneration
    )
      return reply.code(401).send({ error: 'unauthorized' });
    if (!deps.manager)
      return reply.code(503).send({ error: 'managed dev servers are unavailable on this server' });
    const m = deps.manager;
    return respond(reply, async () => {
      const body = agentBody.parse(request.body);
      const session = await deps.eventStore.getSession(body.sessionId);
      if (!session || session.projectId !== binding.projectId)
        return reply.code(404).send({ error: 'session not found in this project' });
      const name = body.name ?? '';
      switch (body.action) {
        case 'list': {
          const servers = await m.view(body.sessionId);
          if (servers.length === 0) return { servers: [] };
          const running = (await deps.eventStore.listRunningTurns()).find(
            ({ sessionId }) => sessionId === body.sessionId,
          );
          const person = running?.turnId
            ? await deps.eventStore.runningTurnInitiator(body.sessionId, running.turnId)
            : undefined;
          const privateAliases = new Set(
            await deps.eventStore.safeSecrets.hiddenPrivateNames(
              binding.projectId,
              person?.userId === binding.userId ? binding.userId : null,
            ),
          );
          return {
            servers: servers.map((server) => ({
              name: server.name,
              command: server.command,
              workdir: server.workdir,
              secretBindings: server.secretBindings.filter(
                ({ secretAlias }) => !privateAliases.has(secretAlias),
              ),
              status: describeForAgent(server),
            })),
          };
        }
        case 'add': {
          const created = await m.add(
            body.sessionId,
            {
              name,
              command: body.command ?? '',
              workdir: body.workdir,
              secretBindings: body.secretBindings,
            },
            binding.userId,
          );
          return {
            message: `Added ${created.name}.${created.secretBindings?.length ? ' The user approves its command, directory and secret mappings when they open its preview; show it first.' : ''} Start it with: verity-dev-server start "${created.name}"`,
          };
        }
        case 'update': {
          const updated = await m.update(
            body.sessionId,
            name,
            {
              name: body.newName,
              command: body.command,
              workdir: body.workdir,
              secretBindings: body.secretBindings,
            },
            binding.userId,
          );
          return {
            message: `Updated ${updated.name}. A running instance keeps its old configuration until restarted. The user approves changes to the command, directory or secret mappings when they next open its preview.`,
          };
        }
        case 'remove':
          await m.remove(body.sessionId, name);
          return { message: `Removed ${name}.` };
        case 'start':
          return {
            server: describeForAgent(
              await withGroup(m, body.sessionId, name, () =>
                m.start(body.sessionId, name, 'agent', { person: binding.userId }),
              ),
            ),
          };
        case 'restart':
          return {
            server: describeForAgent(
              await withGroup(m, body.sessionId, name, () =>
                m.restart(body.sessionId, name, 'agent', binding.userId),
              ),
            ),
          };
        case 'stop':
          return { server: describeForAgent(await m.stop(body.sessionId, name)) };
        case 'status': {
          const server = await m.status(body.sessionId, name);
          return {
            server: describeForAgent(server),
            state: server.instance?.state ?? 'stopped',
          };
        }
        case 'logs':
          return { logs: await m.logs(body.sessionId, name, binding.userId) };
      }
    });
  });
}
