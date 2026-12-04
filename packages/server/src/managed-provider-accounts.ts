import type { FastifyInstance } from 'fastify';
import { SealedError, type EventStore, type ProviderConnectionKind } from '@verity/store';
import { z } from 'zod';
import './fastify-augmentation.js';
import type { AgentLoginService } from './agent-login.js';
import type { AuditRecorder } from './audit-recorder.js';
import { providerAccountLabel } from './provider-account-label.js';
import type { ServerContext } from './server-context.js';
import { viewerId } from './view-state-routes.js';

type Persist = (
  userId: string,
  provider: ProviderConnectionKind,
  write: () => Promise<void>,
  connectionId?: string | null,
) => Promise<void>;

type ManagedProvider = 'claude' | 'codex';

/**
 * Managed AI accounts (ADR 0023 §3a): signed in by an administrator and given
 * to exactly one person, who uses it like their own. Every change runs in the
 * queue of the person it serves, beside that account's refreshes and
 * rotations, so the gateway's next projection serves it to the new holder only.
 * The administrator's turns never fall back to a managed account, so it is
 * never their default unless they hold it and choose it.
 */
export function managedProviderAccounts(deps: {
  store: Pick<EventStore, 'userProviderConnections'>;
  persist: Persist;
  /** The administrator whose turns use the instance login. */
  ownsInstance: (userId: string) => boolean;
  audit?: AuditRecorder['managedAccount'] | undefined;
}) {
  const connections = () => deps.store.userProviderConnections;
  const audit = (event: Parameters<AuditRecorder['managedAccount']>[0]) =>
    deps.audit?.(event) ?? Promise.resolve();

  return {
    /** Store a finished administrator sign-in: a new managed account, or a new
     *  login of one. Returns the account id. */
    async signedIn(
      administratorId: string,
      provider: ManagedProvider,
      credential: string,
      connectionId?: string,
    ): Promise<string> {
      const label = providerAccountLabel(provider, credential);
      if (connectionId === undefined) {
        const id = await connections().addManaged(administratorId, provider, {
          credential,
          label,
        });
        await audit({
          action: 'signed_in',
          connectionId: id,
          provider,
          assigneeId: null,
          previousAssigneeId: null,
          initiator: { kind: 'user', userId: administratorId },
        });
        return id;
      }
      const current = await connections().getById(connectionId);
      if (current?.kind !== 'managed' || current.provider !== provider)
        throw new Error('this managed account no longer exists');
      await deps.persist(
        current.userId ?? administratorId,
        provider,
        async () => {
          await connections().updateCredential(connectionId, { credential });
          // A name the administrator gave the account stays.
          if (label !== null && current.label === null)
            await connections().rename(connectionId, label);
        },
        connectionId,
      );
      await audit({
        action: 'signed_in',
        connectionId,
        provider,
        assigneeId: current.userId,
        previousAssigneeId: current.userId,
        initiator: { kind: 'user', userId: administratorId },
      });
      return connectionId;
    },

    /** Give the account to one person, or with `null` free it. False when no
     *  managed account has this id. */
    async assign(
      administratorId: string,
      connectionId: string,
      assigneeId: string | null,
    ): Promise<boolean> {
      const current = await connections().getById(connectionId);
      if (current?.kind !== 'managed' || current.provider === 'opencode') return false;
      const provider = current.provider;
      let outcome: { previous: string | null } | undefined;
      await deps.persist(
        current.userId ?? assigneeId ?? administratorId,
        provider,
        async () => {
          outcome = await connections().assign(connectionId, assigneeId, {
            // The instance owner's default without an account of their own is
            // the instance login; nothing is promoted for them.
            promotePrevious: (userId) => !deps.ownsInstance(userId),
            newDefault: assigneeId !== null && deps.ownsInstance(assigneeId) ? 'never' : 'ifNone',
          });
        },
        connectionId,
      );
      if (outcome === undefined) return false;
      if (outcome.previous !== assigneeId)
        await audit({
          action: assigneeId === null ? 'unassigned' : 'assigned',
          connectionId,
          provider,
          assigneeId,
          previousAssigneeId: outcome.previous,
          initiator: { kind: 'user', userId: administratorId },
        });
      return true;
    },

    /** Remove the account for good. False when no managed account has this id. */
    async remove(administratorId: string, connectionId: string): Promise<boolean> {
      const current = await connections().getById(connectionId);
      if (current?.kind !== 'managed' || current.provider === 'opencode') return false;
      const provider = current.provider;
      let removed: { holder: string | null } | undefined;
      await deps.persist(
        current.userId ?? administratorId,
        provider,
        async () => {
          removed = await connections().removeManaged(
            connectionId,
            (userId) => !deps.ownsInstance(userId),
          );
        },
        connectionId,
      );
      if (removed === undefined) return false;
      await audit({
        action: 'removed',
        connectionId,
        provider,
        assigneeId: null,
        previousAssigneeId: removed.holder,
        initiator: { kind: 'user', userId: administratorId },
      });
      return true;
    },
  };
}

export type ManagedProviderAccounts = ReturnType<typeof managedProviderAccounts>;

const providerParams = z.object({ provider: z.enum(['claude', 'codex']) }).strict();
const connectionId = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
const accountParams = z.object({ connectionId }).strict();
const loginBody = z.object({ account: connectionId }).strict().optional();
const renameBody = z.object({ label: z.string().trim().min(1).max(60).nullable() }).strict();
const assigneeBody = z.object({ userId: z.string().min(1).max(200).nullable() }).strict();

/**
 * The administrator's routes for managed AI accounts. Unlisted in the paired
 * route policy, so only an active administrator reaches them; each handler
 * checks it again. No credential is ever returned.
 */
export function installManagedProviderAccounts(
  app: FastifyInstance,
  ctx: Pick<ServerContext, 'deps'>,
  services: { agentLogin: AgentLoginService; accounts: ManagedProviderAccounts },
): void {
  const { deps } = ctx;
  const store = deps.eventStore;
  const unsealed = () => {
    if (deps.secretCipher?.isSealed() === true) throw new SealedError();
  };
  const administrator = async (userId: string) => store.isActiveAdministrator(userId);

  app.get('/managed-provider-accounts', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    if (!(await administrator(viewerId(request))))
      return reply.code(403).send({ error: 'forbidden' });
    const accounts = await store.userProviderConnections.listManaged();
    const holders = accounts.flatMap((account) =>
      account.assigneeId === null ? [] : [account.assigneeId],
    );
    const [names, people] = await Promise.all([
      store.userProfiles.displayNames(holders),
      store.userProfiles.listActive(),
    ]);
    return {
      accounts: accounts.map((account) => ({
        id: account.id,
        provider: account.provider,
        label: account.label,
        assignee:
          account.assigneeId === null
            ? null
            : { id: account.assigneeId, name: names.get(account.assigneeId) ?? null },
        signIn: account.signIn,
        updatedAt: account.updatedAt.toISOString(),
      })),
      // Whom an account can go to: every active person, the administrator too.
      people: people.map((person) => ({ id: person.userId, name: person.displayName })),
    };
  });

  // A new managed account, or with `account` a new sign-in of one. The login
  // session is the administrator's and is read through their own login routes.
  app.post('/managed-provider-accounts/:provider/login', async (request, reply) => {
    const userId = viewerId(request);
    reply.header('cache-control', 'no-store');
    if (!(await administrator(userId))) return reply.code(403).send({ error: 'forbidden' });
    unsealed();
    const { provider } = providerParams.parse(request.params);
    const body = loginBody.parse(request.body ?? undefined);
    if (body !== undefined) {
      const current = await store.userProviderConnections.getById(body.account);
      if (current?.kind !== 'managed' || current.provider !== provider)
        return reply.code(404).send({ error: 'account not found' });
    }
    return {
      login: await services.agentLogin.start(provider, userId, {
        kind: 'managed',
        ...(body === undefined ? {} : { connectionId: body.account }),
      }),
    };
  });

  app.patch('/managed-provider-accounts/:connectionId', async (request, reply) => {
    if (!(await administrator(viewerId(request))))
      return reply.code(403).send({ error: 'forbidden' });
    unsealed();
    const { connectionId: id } = accountParams.parse(request.params);
    const { label } = renameBody.parse(request.body);
    const current = await store.userProviderConnections.getById(id);
    if (current?.kind !== 'managed') return reply.code(404).send({ error: 'account not found' });
    await store.userProviderConnections.rename(id, label);
    return reply.code(204).send();
  });

  app.put('/managed-provider-accounts/:connectionId/assignee', async (request, reply) => {
    const userId = viewerId(request);
    if (!(await administrator(userId))) return reply.code(403).send({ error: 'forbidden' });
    unsealed();
    const { connectionId: id } = accountParams.parse(request.params);
    const { userId: assigneeId } = assigneeBody.parse(request.body);
    if (assigneeId !== null && !(await store.isActiveLocalUser(assigneeId)))
      return reply.code(400).send({ error: 'this person is not an active member' });
    if (!(await services.accounts.assign(userId, id, assigneeId)))
      return reply.code(404).send({ error: 'account not found' });
    return reply.code(204).send();
  });

  app.delete('/managed-provider-accounts/:connectionId', async (request, reply) => {
    const userId = viewerId(request);
    if (!(await administrator(userId))) return reply.code(403).send({ error: 'forbidden' });
    unsealed();
    const { connectionId: id } = accountParams.parse(request.params);
    if (!(await services.accounts.remove(userId, id)))
      return reply.code(404).send({ error: 'account not found' });
    return reply.code(204).send();
  });
}
