import type { FastifyInstance } from 'fastify';
import {
  SealedError,
  type EventStore,
  type ProviderConnectionKind,
  type SealableSecretCipher,
} from '@verity/store';
import { z } from 'zod';
import './fastify-augmentation.js';
import type { administratorProviderConnections } from './administrator-provider-connections.js';
import type { AgentLoginService } from './agent-login.js';
import { viewerId } from './view-state-routes.js';

type Store = Pick<EventStore, 'userProviderConnections' | 'sharedOpenCode'>;

const loginProvider = z.object({ provider: z.enum(['claude', 'codex']) }).strict();
const anyProvider = z.object({ provider: z.enum(['claude', 'codex', 'opencode']) }).strict();
const loginSession = z.object({ sessionId: z.string().min(1).max(100) }).strict();
const codeBody = z.object({ code: z.string().trim().min(1).max(4096) }).strict();
const connectionId = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u);
const accountParams = z.object({ connectionId }).strict();
/** Another account, or a new sign-in of one the person already has. */
const loginBody = z
  .union([
    z.object({}).strict(),
    z.object({ account: z.literal('add') }).strict(),
    z.object({ account: connectionId }).strict(),
  ])
  .optional();
const defaultBody = z.object({ connectionId: connectionId.nullable() }).strict();
const renameBody = z.object({ label: z.string().trim().min(1).max(60).nullable() }).strict();
/** The models of an OpenCode account its sessions may not use. */
const disabledModelsBody = z
  .object({ disabled: z.array(z.string().trim().min(1).max(512)).max(5000) })
  .strict();
const openCodeBody = z
  .object({
    baseUrl: z.string().trim().url().max(2048),
    apiKey: z.string().trim().min(1).max(4096).optional(),
    account: z.union([z.literal('add'), connectionId]).optional(),
    label: renameBody.shape.label.optional(),
  })
  .strict();

/** Scheme, host and port of an address, without its path, query or user. */
const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/**
 * A person's own Claude, Codex and OpenCode accounts (ADR 0023 §3). Every route
 * acts for the signed-in person only: no user id is taken from the request, a
 * login session belongs to the person who started it, and no credential is
 * ever returned.
 */
export function registerProviderConnectionRoutes(
  app: FastifyInstance,
  deps: {
    store: Store;
    administratorAccounts: ReturnType<typeof administratorProviderConnections>;
    agentLogin: AgentLoginService;
    namedOpenCodeEnabled?: boolean | undefined;
    secretCipher?: SealableSecretCipher | undefined;
    /** Lists the provider's models with the given address and key, proving both work. */
    listOpenCodeModels: (baseUrl: string, apiKey: string) => Promise<string[]>;
    /** Runs a write in the person's queue beside refreshes of the same login. */
    persist?: (
      userId: string,
      provider: ProviderConnectionKind,
      write: () => Promise<void>,
      connectionId?: string | null,
    ) => Promise<void>;
  },
): void {
  const persist = (
    userId: string,
    provider: ProviderConnectionKind,
    write: () => Promise<void>,
    connectionId?: string | null,
  ): Promise<void> => deps.persist?.(userId, provider, write, connectionId) ?? write();
  const unsealed = () => {
    if (deps.secretCipher?.isSealed() === true) throw new SealedError();
  };

  app.get('/me/provider-connections', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const userId = viewerId(request);
    const ownsInstance = deps.administratorAccounts.owns(userId);
    const own = await deps.store.userProviderConnections.status(userId);
    const instance = ownsInstance ? await deps.administratorAccounts.status() : [];
    const models = (value: string | null) =>
      value === null ? [] : value.split('\n').filter(Boolean);
    const sharedAccess = await deps.store.sharedOpenCode.providerFor(userId);
    const ownOpenCode = own.filter((account) => account.provider === 'opencode');
    const hasInstanceOpenCode = instance.some((account) => account.provider === 'opencode');
    const defaultOpenCode = hasInstanceOpenCode
      ? undefined
      : (ownOpenCode.find((account) => account.isDefault) ?? ownOpenCode[0]);
    return {
      // The instance logins first: they are the administrator's default unless
      // they chose one of their own accounts.
      connections: [
        ...instance.map((connection) => ({
          provider: connection.provider,
          baseUrl: connection.baseUrl,
          models: models(connection.models),
          updatedAt: connection.updatedAt.toISOString(),
          label: null,
          managed: false,
          isDefault:
            connection.provider === 'opencode' ||
            !own.some((account) => account.provider === connection.provider && account.isDefault),
        })),
        ...own.map((connection) => ({
          id: connection.id,
          provider: connection.provider,
          baseUrl: connection.baseUrl,
          models: models(connection.models),
          updatedAt: connection.updatedAt.toISOString(),
          label: connection.label,
          managed: connection.kind === 'managed',
          // The person's own choice of models; a managed account's is not theirs to see.
          ...(connection.provider === 'opencode' && connection.kind === 'personal'
            ? {
                catalogModels: models(connection.catalogModels),
                disabledModels: models(connection.disabledModels),
              }
            : {}),
          isDefault:
            connection.provider === 'opencode'
              ? connection.id === defaultOpenCode?.id
              : connection.isDefault,
          // Instance logins carry none: the administrator's own controls show theirs.
          signIn: connection.signIn,
        })),
        ...(sharedAccess === undefined
          ? []
          : [
              {
                id: sharedAccess.id,
                provider: 'opencode' as const,
                // Only where it goes: a path or query can carry provider secrets.
                baseUrl: originOf(sharedAccess.baseUrl),
                models: models(sharedAccess.models),
                updatedAt: sharedAccess.updatedAt.toISOString(),
                label: sharedAccess.label,
                managed: true,
                shared: true,
                isDefault: !hasInstanceOpenCode && defaultOpenCode === undefined,
                signIn: 'ok' as const,
              },
            ]),
      ],
      // The administrator's turns fall back to the instance login, which was theirs.
      usesInstanceLogins: ownsInstance,
      openCodeNamedAccounts: deps.namedOpenCodeEnabled !== false,
    };
  });

  app.post('/me/provider-connections/:provider/login', async (request, reply) => {
    unsealed();
    const { provider } = loginProvider.parse(request.params);
    const parsed = loginBody.parse(request.body ?? undefined);
    // An empty body is the plain sign-in of the default account.
    const body = parsed !== undefined && 'account' in parsed ? parsed : undefined;
    const userId = viewerId(request);
    reply.header('cache-control', 'no-store');
    if (body !== undefined && body.account !== 'add') {
      const current = await deps.store.userProviderConnections.getById(body.account);
      // Only one's own personal account can be signed in again; a managed one is
      // the administrator's to renew.
      if (
        current?.kind !== 'personal' ||
        current.userId !== userId ||
        current.provider !== provider
      )
        return reply.code(404).send({ error: 'account not found' });
    }
    return {
      login: await deps.agentLogin.start(
        provider,
        userId,
        body === undefined
          ? undefined
          : body.account === 'add'
            ? { kind: 'add' }
            : { kind: 'replace', connectionId: body.account },
      ),
    };
  });

  app.get('/me/provider-connections/logins/:sessionId', async (request, reply) => {
    const { sessionId } = loginSession.parse(request.params);
    reply.header('cache-control', 'no-store');
    try {
      return { login: await deps.agentLogin.get(sessionId, viewerId(request)) };
    } catch {
      return reply.code(404).send({ error: 'login session not found' });
    }
  });

  app.post('/me/provider-connections/logins/:sessionId/code', async (request, reply) => {
    unsealed();
    const { sessionId } = loginSession.parse(request.params);
    const { code } = codeBody.parse(request.body);
    reply.header('cache-control', 'no-store');
    try {
      return { login: await deps.agentLogin.submitCode(sessionId, code, viewerId(request)) };
    } catch (error) {
      return reply
        .code(error instanceof Error && error.message === 'login session not found' ? 404 : 409)
        .send({ error: error instanceof Error ? error.message : 'login failed' });
    }
  });

  app.put('/me/provider-connections/opencode', async (request, reply) => {
    unsealed();
    const input = openCodeBody.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'invalid OpenCode connection' });
    const { account, baseUrl, label } = input.data;
    const userId = viewerId(request);
    const connections = deps.store.userProviderConnections;
    const ownsInstance = deps.administratorAccounts.owns(userId);
    if (deps.namedOpenCodeEnabled === false && (account !== undefined || !ownsInstance))
      return reply
        .code(503)
        .send({ error: 'Personal OpenCode accounts require Runner Supervisor and Agent Gateway.' });
    const id = account === 'add' ? undefined : account;
    if (
      id !== undefined &&
      !(await connections.status(userId)).some(
        (account) =>
          account.id === id && account.kind === 'personal' && account.provider === 'opencode',
      )
    )
      return reply.code(404).send({ error: 'account not found' });
    const current = id === undefined ? undefined : await connections.getById(id);
    if (
      id !== undefined &&
      (current?.kind !== 'personal' || current.userId !== userId || current.provider !== 'opencode')
    )
      return reply.code(404).send({ error: 'account not found' });
    const apiKey =
      input.data.apiKey ?? (current?.baseUrl === baseUrl ? current.credential : undefined);
    if (apiKey === undefined)
      return reply.code(400).send({ error: 'an API key is required for this address' });
    let models: string[];
    try {
      models = await deps.listOpenCodeModels(baseUrl, apiKey);
    } catch {
      return reply
        .code(400)
        .send({ error: 'this address and key did not answer with a model list' });
    }
    const config = { credential: apiKey, baseUrl, models: models.join('\n') };
    let createdId: string | undefined;
    try {
      await persist(
        userId,
        'opencode',
        async () => {
          if (id !== undefined) {
            if (
              !(await connections.updateCredential(
                id,
                { ...config, label },
                current?.credential,
                current?.baseUrl,
                label === undefined ? undefined : current?.label,
              ))
            )
              throw new AccountNotFound();
          } else if (account === 'add') {
            createdId = await connections.add(
              userId,
              'opencode',
              { ...config, label: label ?? null },
              ownsInstance ? 'never' : 'ifNone',
            );
          } else if (ownsInstance) {
            await deps.administratorAccounts.set('opencode', config);
          } else {
            const personal = (await connections.status(userId)).filter(
              (item) => item.provider === 'opencode' && item.kind === 'personal',
            );
            if (personal.length > 1) throw new OpenCodeAccountRequired();
            await connections.set(userId, 'opencode', config);
          }
        },
        id,
      );
    } catch (error) {
      if (error instanceof OpenCodeAccountRequired)
        return reply.code(409).send({ error: 'Choose the OpenCode account to update.' });
      if (error instanceof AccountNotFound)
        return reply.code(409).send({ error: 'account changed; reload and retry' });
      throw error;
    }
    reply.header('cache-control', 'no-store');
    const savedId = createdId ?? id;
    return {
      provider: 'opencode',
      baseUrl,
      models,
      ...(savedId === undefined ? {} : { id: savedId }),
    };
  });

  // Which models of one of the person's own OpenCode accounts their sessions
  // offer. Models the provider lists later stay on.
  app.put('/me/provider-connections/accounts/:connectionId/models', async (request, reply) => {
    const { connectionId: id } = accountParams.parse(request.params);
    const input = disabledModelsBody.safeParse(request.body);
    if (!input.success) return reply.code(400).send({ error: 'invalid model choice' });
    const userId = viewerId(request);
    const outcome = { changed: false };
    // In the person's queue, so their sandboxes are reprojected with the choice.
    await persist(
      userId,
      'opencode',
      async () => {
        outcome.changed = await deps.store.userProviderConnections.setDisabledModels(
          userId,
          id,
          input.data.disabled,
        );
      },
      id,
    );
    if (!outcome.changed) return reply.code(404).send({ error: 'account not found' });
    return reply.code(204).send();
  });

  // One of the person's own accounts (ADR 0023 §3a). A managed account is not
  // theirs to remove; it goes back when the administrator unassigns it.
  app.delete('/me/provider-connections/accounts/:connectionId', async (request, reply) => {
    unsealed();
    const { connectionId: id } = accountParams.parse(request.params);
    const userId = viewerId(request);
    const current = await deps.store.userProviderConnections.getById(id);
    if (current?.kind !== 'personal' || current.userId !== userId)
      return reply.code(404).send({ error: 'account not found' });
    await persist(
      userId,
      current.provider,
      async () => {
        // The administrator's default without one of their own is the instance login.
        await deps.store.userProviderConnections.remove(
          userId,
          id,
          !deps.administratorAccounts.owns(userId),
        );
      },
      id,
    );
    return reply.code(204).send();
  });

  app.patch('/me/provider-connections/accounts/:connectionId', async (request, reply) => {
    unsealed();
    const { connectionId: id } = accountParams.parse(request.params);
    const { label } = renameBody.parse(request.body);
    const current = await deps.store.userProviderConnections.getById(id);
    if (current?.kind !== 'personal' || current.userId !== viewerId(request))
      return reply.code(404).send({ error: 'account not found' });
    await deps.store.userProviderConnections.rename(id, label);
    return reply.code(204).send();
  });

  /** The account the person's new sessions start on for a provider; `null`
   *  gives the administrator their instance login back. */
  app.put('/me/provider-connections/:provider/default', async (request, reply) => {
    unsealed();
    const { provider } = anyProvider.parse(request.params);
    const { connectionId: id } = defaultBody.parse(request.body);
    const userId = viewerId(request);
    const ownsInstance = deps.administratorAccounts.owns(userId);
    if (id === null && !ownsInstance)
      return reply.code(400).send({ error: 'choose one of your accounts' });
    if (provider === 'opencode' && id !== null && ownsInstance) {
      const instance = await deps.administratorAccounts.status();
      if (instance.some((connection) => connection.provider === 'opencode'))
        return reply.code(400).send({ error: 'the instance OpenCode account is the default' });
    }
    const chosen = await persist(
      userId,
      provider,
      () =>
        deps.store.userProviderConnections.setDefault(userId, provider, id).then((ok) => {
          if (!ok) throw new AccountNotFound();
        }),
      null,
    ).then(
      () => true,
      (error: unknown) => {
        if (error instanceof AccountNotFound) return false;
        throw error;
      },
    );
    if (!chosen) return reply.code(404).send({ error: 'account not found' });
    return reply.code(204).send();
  });

  app.delete('/me/provider-connections/:provider', async (request, reply) => {
    const { provider } = anyProvider.parse(request.params);
    const userId = viewerId(request);
    let ambiguousOpenCode = false;
    await persist(userId, provider, async () => {
      if (deps.administratorAccounts.owns(userId)) {
        await deps.administratorAccounts.delete(provider);
        return;
      }
      const connections = deps.store.userProviderConnections;
      if (provider === 'opencode') {
        const personal = (await connections.status(userId)).filter(
          (account) => account.provider === 'opencode' && account.kind === 'personal',
        );
        if (personal.length > 1) {
          ambiguousOpenCode = true;
          return;
        }
        const current = personal[0];
        if (current !== undefined) await connections.remove(userId, current.id, true);
        return;
      }
      await connections.delete(userId, provider);
    });
    if (ambiguousOpenCode)
      return reply.code(409).send({ error: 'Choose the OpenCode account to disconnect.' });
    return reply.code(204).send();
  });
}

class AccountNotFound extends Error {}

class OpenCodeAccountRequired extends Error {}
