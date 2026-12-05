import { describe, expect, it } from 'vitest';
import { VerityClient } from './api.js';

interface Call {
  url: string;
  method: string | undefined;
  body: unknown;
}

/** A client whose requests are recorded and answered from `responses` in order. */
function clientAnswering(...responses: unknown[]): { client: VerityClient; calls: Call[] } {
  const calls: Call[] = [];
  const fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const raw = init?.body;
    calls.push({
      url: url.replace('http://host', ''),
      method: init?.method,
      body: typeof raw === 'string' ? (JSON.parse(raw) as unknown) : undefined,
    });
    const body = responses.shift();
    return Promise.resolve(
      body === undefined
        ? new Response(null, { status: 204 })
        : new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
    );
  }) as typeof globalThis.fetch;
  return { client: new VerityClient({ baseUrl: 'http://host', fetch }), calls };
}

const login = {
  sessionId: 'login-1',
  provider: 'claude',
  status: 'waiting',
  verificationUri: 'https://example.test/verify',
  userCode: null,
  needsCode: true,
  configured: false,
  message: null,
};
const ACCOUNT = '0b7f6e5d-4c3b-4a29-8817-161514131211';

describe('provider accounts', () => {
  // An older server lists one account per provider without ids or labels; the
  // app must still read it as connected and as that provider's default.
  it('reads the account list of an older server as one default account each', async () => {
    const { client } = clientAnswering({
      connections: [
        { provider: 'claude', baseUrl: null, models: [], updatedAt: '2026-11-01T00:00:00.000Z' },
      ],
      usesInstanceLogins: false,
    });
    const listed = await client.listProviderConnections();
    expect(listed.connections[0]).toMatchObject({ label: null, managed: false, isDefault: true });
    expect(listed.connections[0]?.id).toBeUndefined();
    // The defaults above fill in `managed`; the screen must still tell this server
    // apart, or it offers the administrator a second account it would refuse.
    expect(listed.namesAccounts).toBe(false);
  });

  it('reads an id-less instance sign-in of a new server as one that names accounts', async () => {
    const { client } = clientAnswering({
      connections: [
        {
          provider: 'claude',
          baseUrl: null,
          models: [],
          updatedAt: '2026-11-01T00:00:00.000Z',
          label: null,
          managed: false,
          isDefault: true,
        },
      ],
      usesInstanceLogins: true,
    });
    expect((await client.listProviderConnections()).namesAccounts).toBe(true);
  });

  it("sends the person's own account calls where the server expects them", async () => {
    const { client, calls } = clientAnswering({ login }, { login });
    await client.providerAccounts.startOwnLogin('claude', 'add');
    await client.providerAccounts.startOwnLogin('codex', { connectionId: ACCOUNT });
    await client.providerAccounts.setDefault('claude', ACCOUNT);
    await client.providerAccounts.setDefault('claude', null);
    await client.providerAccounts.renameOwn(ACCOUNT, 'Max 20x');
    await client.providerAccounts.removeOwn(ACCOUNT);
    expect(calls).toEqual([
      { url: '/me/provider-connections/claude/login', method: 'POST', body: { account: 'add' } },
      { url: '/me/provider-connections/codex/login', method: 'POST', body: { account: ACCOUNT } },
      {
        url: '/me/provider-connections/claude/default',
        method: 'PUT',
        body: { connectionId: ACCOUNT },
      },
      {
        url: '/me/provider-connections/claude/default',
        method: 'PUT',
        body: { connectionId: null },
      },
      {
        url: `/me/provider-connections/accounts/${ACCOUNT}`,
        method: 'PATCH',
        body: { label: 'Max 20x' },
      },
      { url: `/me/provider-connections/accounts/${ACCOUNT}`, method: 'DELETE', body: undefined },
    ]);
  });

  it("sends the administrator's managed account calls, and reads who can get one", async () => {
    const { client, calls } = clientAnswering(
      {
        accounts: [
          {
            id: ACCOUNT,
            provider: 'claude',
            label: 'Max 20x',
            assignee: { id: 'lena', name: null },
            updatedAt: '2026-11-01T00:00:00.000Z',
          },
        ],
        people: [{ id: 'lena', name: null }],
      },
      { login },
      { login },
    );
    const listed = await client.providerAccounts.listManaged();
    expect(listed.accounts[0]?.assignee).toEqual({ id: 'lena', name: null });
    expect(listed.people).toEqual([{ id: 'lena', name: null }]);
    await client.providerAccounts.startManagedLogin('claude', 'add');
    await client.providerAccounts.startManagedLogin('codex', { connectionId: ACCOUNT });
    await client.providerAccounts.assignManaged(ACCOUNT, 'lena');
    await client.providerAccounts.assignManaged(ACCOUNT, null);
    await client.providerAccounts.renameManaged(ACCOUNT, null);
    await client.providerAccounts.removeManaged(ACCOUNT);
    expect(calls.slice(1)).toEqual([
      // A new managed account is a sign-in without a body.
      { url: '/managed-provider-accounts/claude/login', method: 'POST', body: undefined },
      { url: '/managed-provider-accounts/codex/login', method: 'POST', body: { account: ACCOUNT } },
      {
        url: `/managed-provider-accounts/${ACCOUNT}/assignee`,
        method: 'PUT',
        body: { userId: 'lena' },
      },
      {
        url: `/managed-provider-accounts/${ACCOUNT}/assignee`,
        method: 'PUT',
        body: { userId: null },
      },
      { url: `/managed-provider-accounts/${ACCOUNT}`, method: 'PATCH', body: { label: null } },
      { url: `/managed-provider-accounts/${ACCOUNT}`, method: 'DELETE', body: undefined },
    ]);
  });

  it('chooses a session account with its model, and leaves it out otherwise', async () => {
    const switched = { sessionId: 's1', model: 'claude-opus-5-5', deferred: false };
    const { client, calls } = clientAnswering(switched, switched);
    await client.setSessionModel('s1', 'claude-opus-5-5', ACCOUNT);
    await client.setSessionModel('s1', 'claude-opus-5-5');
    expect(calls.map((call) => call.body)).toEqual([
      { model: 'claude-opus-5-5', account: ACCOUNT },
      { model: 'claude-opus-5-5' },
    ]);
  });

  it('gives an invitation its managed account', async () => {
    const { client, calls } = clientAnswering({
      invitation: {
        id: 'inv-1',
        inviteeName: 'Max',
        canExecute: true,
        state: 'creating',
        expiresAt: '2026-11-08T00:00:00.000Z',
        createdAt: '2026-11-01T00:00:00.000Z',
      },
      linkFields: null,
    });
    await client.people.createProjectInvitation('p1', {
      inviteeName: 'Max',
      canExecute: true,
      managedConnectionId: ACCOUNT,
    });
    expect(calls[0]?.body).toMatchObject({ managedConnectionId: ACCOUNT });
  });

  // `null` is the way back to the person's default; serialised away, the server
  // would read "keep the account" and the session would stay pinned.
  it('sends a session account choice, null for the default, and none to keep it', async () => {
    const switched = { sessionId: 's1', model: 'claude-opus-5-5', deferred: false };
    const { client, calls } = clientAnswering(switched, switched, switched);
    await client.setSessionModel('s1', 'claude-opus-5-5', ACCOUNT);
    await client.setSessionModel('s1', 'claude-opus-5-5', null);
    await client.setSessionModel('s1', 'claude-opus-5-5');
    expect(calls.map((call) => call.body)).toEqual([
      { model: 'claude-opus-5-5', account: ACCOUNT },
      { model: 'claude-opus-5-5', account: null },
      { model: 'claude-opus-5-5' },
    ]);
  });

  // An older server reports no sign-in state, and a newer one may report a state
  // this client does not know; both read as working, since calling an account
  // expired sends someone to sign in again for nothing.
  it('reads the sign-in state of each account, working when unknown', async () => {
    const managed = (signIn?: string) => ({
      id: ACCOUNT,
      provider: 'claude',
      label: null,
      assignee: null,
      updatedAt: '2026-11-01T00:00:00.000Z',
      ...(signIn === undefined ? {} : { signIn }),
    });
    const own = (id: string, signIn?: string) => ({
      id,
      provider: 'claude',
      baseUrl: null,
      models: [],
      updatedAt: '2026-11-01T00:00:00.000Z',
      managed: false,
      ...(signIn === undefined ? {} : { signIn }),
    });
    const { client } = clientAnswering(
      { accounts: [managed('expired'), managed(), managed('revoked')] },
      { connections: [own('a', 'expired'), own('b')], usesInstanceLogins: false },
    );
    expect((await client.providerAccounts.listManaged()).accounts.map((a) => a.signIn)).toEqual([
      'expired',
      'ok',
      'ok',
    ]);
    expect((await client.listProviderConnections()).connections.map((c) => c.signIn)).toEqual([
      'expired',
      'ok',
    ]);
  });

  // The shared OpenCode access (ADR 0023 §3b): the key goes up only when it is
  // replaced, and never comes back.
  it('manages the shared OpenCode access and reads its usage', async () => {
    const access = {
      id: ACCOUNT,
      label: null,
      baseUrl: 'https://openrouter.ai/api/v1',
      models: ['or/a'],
      allMembers: false,
      grantees: ['lena'],
      updatedAt: '2026-12-05T00:00:00.000Z',
    };
    const usage = {
      days: 7,
      tokens: 3,
      people: [
        {
          id: 'lena',
          name: null,
          tokens: 3,
          turns: 1,
          models: [{ model: 'or/a', tokens: 3, inputTokens: 2, outputTokens: 1, turns: 1 }],
        },
      ],
    };
    const { client, calls } = clientAnswering(
      { access, people: [{ id: 'lena', name: 'Lena' }] },
      { id: ACCOUNT, baseUrl: access.baseUrl, models: ['or/a'] },
      undefined,
      undefined,
      usage,
    );
    await expect(client.providerAccounts.getSharedOpenCode()).resolves.toMatchObject({ access });
    await expect(
      client.providerAccounts.saveSharedOpenCode({ baseUrl: access.baseUrl }),
    ).resolves.toEqual({ models: ['or/a'] });
    await client.providerAccounts.setSharedOpenCodeAllMembers(true);
    await client.providerAccounts.setSharedOpenCodeGrant('lena', false);
    await expect(client.providerAccounts.sharedOpenCodeUsage(7)).resolves.toEqual(usage);
    expect(calls.map(({ url, method, body }) => [method, url, body])).toEqual([
      ['GET', '/shared-opencode', undefined],
      ['PUT', '/shared-opencode', { baseUrl: access.baseUrl }],
      ['PUT', '/shared-opencode/all-members', { allMembers: true }],
      ['PUT', '/shared-opencode/grants/lena', { granted: false }],
      ['GET', '/shared-opencode/usage?days=7', undefined],
    ]);
  });

  it('marks the shared OpenCode access among the accounts, and no other', async () => {
    const { client } = clientAnswering({
      connections: [
        {
          id: ACCOUNT,
          provider: 'opencode',
          baseUrl: 'https://openrouter.ai/api/v1',
          models: [],
          updatedAt: '2026-12-05T00:00:00.000Z',
          label: null,
          managed: true,
          shared: true,
          isDefault: true,
          signIn: 'ok',
        },
        {
          id: 'c2',
          provider: 'claude',
          baseUrl: null,
          models: [],
          updatedAt: '2026-12-05T00:00:00.000Z',
          label: null,
          managed: false,
          isDefault: true,
          signIn: 'ok',
        },
      ],
      usesInstanceLogins: false,
    });
    const listed = await client.listProviderConnections();
    expect(listed.connections.map((c) => [c.provider, c.managed, c.shared])).toEqual([
      ['opencode', true, true],
      ['claude', false, false],
    ]);
  });
});
