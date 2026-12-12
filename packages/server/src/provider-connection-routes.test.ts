import Fastify, { type FastifyInstance } from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import type { AgentLoginPublic, AgentLoginService } from './agent-login.js';
import { administratorProviderConnections } from './administrator-provider-connections.js';
import { legacyAdministratorId } from './view-state-routes.js';
import { authorizePairedRoute } from './paired-route-policy.js';
import { registerProviderConnectionRoutes } from './provider-connection-routes.js';

function harness(namedOpenCodeEnabled = true) {
  const stored = new Map<
    string,
    { credential: string; baseUrl?: string | null; models?: string | null }
  >();
  const login = (sessionId: string): AgentLoginPublic => ({
    sessionId,
    provider: 'codex',
    status: 'ready',
    verificationUri: 'https://auth.openai.com/codex/device',
    userCode: 'K7QF-2MXR',
    needsCode: false,
    configured: false,
    message: null,
  });
  const agentLogin = {
    start: vi.fn(async () => login('s1')),
    get: vi.fn(async (sessionId: string, requester?: string) => {
      if (requester !== 'lena') throw new Error('login session not found');
      return login(sessionId);
    }),
    submitCode: vi.fn(async () => login('s1')),
    close: () => undefined,
  } satisfies AgentLoginService;
  const instance = {
    claudeCodeOauthCredentialsJson: 'stored-claude',
    codexAuthJson: 'stored-codex',
    opencodeApiKey: 'stored-key',
    opencodeBaseUrl: 'https://llm.example/v1',
    opencodeModels: 'm1',
  };
  const updateInstance = vi.fn(async (patch) => {
    Object.assign(instance, patch);
  });
  const administratorAccounts = administratorProviderConnections(
    {
      getVeritySettingsRaw: async () => instance as never,
      getVeritySettings: async () => instance as never,
    },
    updateInstance,
  );
  const app = Fastify();
  app.decorateRequest('localUserId', null);
  app.addHook('onRequest', async (request) => {
    request.localUserId = String(request.headers['x-test-user']);
  });
  app.addHook('preHandler', async (request, reply) => {
    const outcome = await authorizePairedRoute(
      {
        isActiveLocalUser: async (id) => id !== 'disabled',
        isActiveAdministrator: async (id) => id === 'admin' || id === legacyAdministratorId,
        hasProjectPermission: async () => false,
        getSession: async () => undefined,
      },
      request.localUserId!,
      request.method,
      request.routeOptions.url!,
      request.params as Record<string, unknown>,
    );
    if (outcome !== 'allow') return reply.code(403).send();
  });
  registerProviderConnectionRoutes(app, {
    store: {
      isActiveAdministrator: async (id: string) => id === 'admin' || id === legacyAdministratorId,
      sharedOpenCode: {
        credentialWithGrants: async () => undefined,
        providerFor: async () => undefined,
      },
      userProviderConnections: {
        status: async (userId: string) =>
          [...stored.entries()]
            .filter(([key]) => key.startsWith(`${userId}/`))
            .map(([key, value]) => ({
              id: '00000000-0000-4000-8000-00000000000a',
              provider: key.split('/')[1],
              kind: 'personal',
              label: null,
              isDefault: true,
              baseUrl: value.baseUrl ?? null,
              models: value.models ?? null,
              catalogModels: value.models ?? null,
              disabledModels: null,
              updatedAt: new Date(0),
            })),
        set: async (userId: string, provider: string, value: { credential: string }) => {
          stored.set(`${userId}/${provider}`, value);
        },
        delete: async (userId: string, provider: string) => {
          stored.delete(`${userId}/${provider}`);
        },
        remove: async (userId: string) => {
          stored.delete(`${userId}/opencode`);
        },
      },
    } as never,
    agentLogin,
    administratorAccounts,
    namedOpenCodeEnabled,
    listOpenCodeModels: async (_baseUrl, apiKey) => {
      if (apiKey !== 'sk-good') throw new Error('401');
      return ['m1', 'm2'];
    },
  });
  return { app, agentLogin, stored, updateInstance };
}

const as = (
  app: FastifyInstance,
  user: string,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  url: string,
  payload?: object,
) => app.inject({ method, url, headers: { 'x-test-user': user }, ...(payload ? { payload } : {}) });

describe('personal provider connection routes', () => {
  // A login started by one person belongs to them: it is started for them, and
  // another person cannot read its code or finish it.
  it('starts a login for the signed-in person and keeps it from others', async () => {
    const { app, agentLogin } = harness();
    expect((await as(app, 'lena', 'POST', '/me/provider-connections/codex/login')).statusCode).toBe(
      200,
    );
    expect(agentLogin.start).toHaveBeenCalledWith('codex', 'lena', undefined);
    expect((await as(app, 'lena', 'GET', '/me/provider-connections/logins/s1')).statusCode).toBe(
      200,
    );
    expect((await as(app, 'mia', 'GET', '/me/provider-connections/logins/s1')).statusCode).toBe(
      404,
    );
    expect((await as(app, 'disabled', 'GET', '/me/provider-connections')).statusCode).toBe(403);
  });

  // An OpenCode key is stored only after it answered with models, for its owner
  // alone, and is never returned.
  it("checks and stores a person's OpenCode connection without returning the key", async () => {
    const { app, stored } = harness();
    const bad = await as(app, 'lena', 'PUT', '/me/provider-connections/opencode', {
      baseUrl: 'https://llm.example/v1',
      apiKey: 'sk-bad',
    });
    expect(bad.statusCode).toBe(400);
    expect(stored.size).toBe(0);
    const good = await as(app, 'lena', 'PUT', '/me/provider-connections/opencode', {
      baseUrl: 'https://llm.example/v1',
      apiKey: 'sk-good',
    });
    expect(good.statusCode).toBe(200);
    expect(good.body).not.toContain('sk-good');
    expect([...stored.keys()]).toEqual(['lena/opencode']);
    const listed = await as(app, 'lena', 'GET', '/me/provider-connections');
    expect(listed.json()).toEqual({
      connections: [
        {
          id: '00000000-0000-4000-8000-00000000000a',
          provider: 'opencode',
          baseUrl: 'https://llm.example/v1',
          models: ['m1', 'm2'],
          updatedAt: new Date(0).toISOString(),
          label: null,
          managed: false,
          // Its own account: the person sees the whole catalog and their choice.
          catalogModels: ['m1', 'm2'],
          disabledModels: [],
          isDefault: true,
        },
      ],
      usesInstanceLogins: false,
      openCodeNamedAccounts: true,
    });
    expect(listed.body).not.toContain('sk-good');
    expect((await as(app, 'lena', 'DELETE', '/me/provider-connections/opencode')).statusCode).toBe(
      204,
    );
    expect(stored.size).toBe(0);
  });
});

it('advertises named accounts only with the required turn runtime', async () => {
  const { app, updateInstance } = harness(false);
  try {
    const status = await as(app, 'lena', 'GET', '/me/provider-connections');
    expect(status.json().openCodeNamedAccounts).toBe(false);
    const body = { baseUrl: 'https://llm.example/v1', apiKey: 'sk-good' };
    expect(
      (
        await as(app, 'lena', 'PUT', '/me/provider-connections/opencode', {
          ...body,
          account: 'add',
        })
      ).statusCode,
    ).toBe(503);
    expect(
      (await as(app, legacyAdministratorId, 'PUT', '/me/provider-connections/opencode', body))
        .statusCode,
    ).toBe(200);
    expect(updateInstance).toHaveBeenCalledOnce();
  } finally {
    await app.close();
  }
});

it('exposes original administrator logins only to their owner and disconnects the actual runtime login', async () => {
  const { app, stored, updateInstance } = harness();
  try {
    const response = await as(app, legacyAdministratorId, 'GET', '/me/provider-connections');
    expect(response.statusCode).toBe(200);
    expect(
      response
        .json<{ connections: { provider: string }[] }>()
        .connections.map((entry) => entry.provider),
    ).toEqual(['claude', 'codex', 'opencode']);
    expect(response.body).not.toMatch(/stored-claude|stored-codex|stored-key/);
    expect((await as(app, 'lena', 'GET', '/me/provider-connections')).json().connections).toEqual(
      [],
    );
    expect(
      (await as(app, legacyAdministratorId, 'DELETE', '/me/provider-connections/claude'))
        .statusCode,
    ).toBe(204);
    expect(updateInstance).toHaveBeenLastCalledWith({ claudeCodeOauthCredentialsJson: null });
    expect(
      (await as(app, legacyAdministratorId, 'GET', '/me/provider-connections')).json().connections,
    ).not.toEqual(expect.arrayContaining([expect.objectContaining({ provider: 'claude' })]));
    const openCode = await as(
      app,
      legacyAdministratorId,
      'PUT',
      '/me/provider-connections/opencode',
      { baseUrl: 'https://new.example/v1', apiKey: 'sk-good' },
    );
    expect(openCode.statusCode).toBe(200);
    expect(updateInstance).toHaveBeenLastCalledWith({
      opencodeBaseUrl: 'https://new.example/v1',
      opencodeApiKey: 'sk-good',
      opencodeModels: 'm1\nm2',
      opencodeDisabledModels: null,
    });
    expect(stored.size).toBe(0);
  } finally {
    await app.close();
  }
});

it('keeps another administrator on their own accounts rather than the original administrator controls', async () => {
  const { app, stored } = harness();
  stored.set('admin/claude', { credential: 'another-admin' });
  try {
    const response = await as(app, 'admin', 'GET', '/me/provider-connections');
    expect(response.json().usesInstanceLogins).toBe(false);
    expect(response.json().connections).toEqual([expect.objectContaining({ provider: 'claude' })]);
  } finally {
    await app.close();
  }
});
