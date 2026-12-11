import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { ClaudeOAuthResolutionError, type ClaudeOAuthTokenProvider } from './claudeUsage.js';
import { createPersonalProviderCredentials } from './personal-provider-credentials.js';

type Kind = 'claude' | 'codex' | 'opencode';

/** A stable account id per row key, shaped like the store's. */
const idOf = (key: string): string => {
  const hex = createHash('sha256').update(key).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
};

/** Rows keyed `user/provider` (the default account) or `user/provider/extra`. */
function memoryStore(active = new Set(['lena', 'mia'])) {
  const rows = new Map<string, { credential: string; baseUrl?: string | null }>();
  const reads: Array<() => void> = [];
  const connection = (key: string) => {
    const row = rows.get(key);
    if (row === undefined) return undefined;
    const [userId, provider, extra] = key.split('/') as [string, Kind, string | undefined];
    return {
      id: idOf(key),
      userId,
      provider,
      kind: 'personal' as const,
      label: null,
      credential: row.credential,
      baseUrl: row.baseUrl ?? null,
      models: null,
      managedBy: null,
      isDefault: extra === undefined,
      updatedAt: new Date(0),
    };
  };
  const keyOf = (id: string) => [...rows.keys()].find((key) => idOf(key) === id);
  const store = {
    isActiveLocalUser: async (userId: string) => active.has(userId),
    sharedOpenCode: {
      credentialWithGrants: async () => undefined,
      providerFor: async () => undefined,
    },
    userProviderConnections: {
      get: async (userId: string, provider: Kind) => connection(`${userId}/${provider}`),
      getById: async (id: string) => {
        reads.shift()?.();
        const key = keyOf(id);
        return key === undefined ? undefined : connection(key);
      },
      updateCredential: async (id: string, input: { credential: string }, expected?: string) => {
        reads.shift()?.();
        const key = keyOf(id);
        const row = key === undefined ? undefined : rows.get(key);
        if (key === undefined || row === undefined) return false;
        if (expected !== undefined && row.credential !== expected) return false;
        rows.set(key, { ...row, credential: input.credential });
        return true;
      },
      listByProvider: async (provider: Kind) =>
        [...rows.keys()]
          .filter((key) => key.split('/')[1] === provider)
          .map((key) => connection(key)!),
    },
  };
  return { store: store as never, rows, reads };
}

/** A refresher that reads the login and writes back a refreshed one. */
const refreshing =
  (failure?: Error) =>
  (opts: Parameters<typeof import('./claudeUsage.js').createClaudeOAuthTokenProvider>[0]) =>
    (async () => {
      if (failure !== undefined) throw failure;
      const json = await opts.credentialsJsonProvider?.();
      if (json === undefined) return undefined;
      await opts.credentialsJsonUpdater?.(`refreshed:${json}`);
      return `token:${json}`;
    }) as ClaudeOAuthTokenProvider;

const digest = (value: string) => createHash('sha256').update(value).digest('hex');

describe('personal provider credentials', () => {
  // A refresh that started from one login must not overwrite a newer sign-in or
  // bring back a login the person signed out of.
  it("writes a refreshed Claude login back only while it is still the person's stored one", async () => {
    const { store, rows, reads } = memoryStore();
    const credentials = createPersonalProviderCredentials({
      store,
      createClaudeTokenProvider: refreshing(),
    });
    rows.set('lena/claude', { credential: 'login-1' });
    await expect(credentials.claudeAccessToken('lena')).resolves.toBe('token:login-1');
    expect(rows.get('lena/claude')?.credential).toBe('refreshed:login-1');

    // Lena signs in again while the refresh is between its read and its write.
    reads.push(
      () => undefined,
      () => rows.set('lena/claude', { credential: 'login-2' }),
    );
    await credentials.claudeAccessToken('lena');
    expect(rows.get('lena/claude')?.credential).toBe('login-2');
  });

  it('stores a Codex rotation only for the login it was made from', async () => {
    const { store, rows } = memoryStore();
    const credentials = createPersonalProviderCredentials({ store });
    rows.set('lena/codex', { credential: 'codex-1' });
    const rotation = (from: string) => ({
      userId: 'lena',
      sourceRevision: digest(from),
      updatedRevision: digest('codex-1b'),
      authJson: 'codex-1b',
    });
    await expect(credentials.persistCodexUpdate(rotation('codex-0'))).resolves.toBe(false);
    expect(rows.get('lena/codex')?.credential).toBe('codex-1');
    await expect(credentials.persistCodexUpdate(rotation('codex-1'))).resolves.toBe(true);
    expect(rows.get('lena/codex')?.credential).toBe('codex-1b');
    await credentials.persist('lena', 'codex', async () => rows.delete('lena/codex') as never);
    await expect(credentials.persistCodexUpdate(rotation('codex-1b'))).resolves.toBe(false);
    expect(rows.has('lena/codex')).toBe(false);
  });

  // The gateway section lists only active people, and a login that must be
  // signed in again is dropped rather than kept on its last token.
  it('projects only active people and drops a Claude login that needs a new sign-in', async () => {
    const { store, rows } = memoryStore(new Set(['lena']));
    rows.set('lena/opencode', { credential: 'oc-key', baseUrl: 'https://llm.example/v1' });
    rows.set('gone/opencode', { credential: 'old-key', baseUrl: 'https://llm.example/v1' });
    rows.set('lena/claude', { credential: 'login' });
    const relogin = createPersonalProviderCredentials({
      store,
      createClaudeTokenProvider: refreshing(
        new ClaudeOAuthResolutionError('relogin_required', 'invalid_grant' as never),
      ),
    });
    const projected = await relogin.people(new Map([[idOf('lena/claude'), 'stale-token']]));
    expect(projected.people).toEqual([
      {
        userId: 'lena',
        opencode: { baseUrl: 'https://llm.example/v1', apiKey: 'oc-key' },
        openCodeAccounts: [
          {
            connectionId: idOf('lena/opencode'),
            baseUrl: 'https://llm.example/v1',
            apiKey: 'oc-key',
          },
        ],
      },
    ]);

    const transient = createPersonalProviderCredentials({
      store,
      createClaudeTokenProvider: refreshing(new Error('network down')),
    });
    const kept = await transient.people(new Map([[idOf('lena/claude'), 'last-token']]));
    expect(kept.people[0]?.claude).toEqual({
      accessToken: 'last-token',
      connectionId: idOf('lena/claude'),
    });
  });

  // A second account is served only to a turn that names it, and replacing one
  // account's login must not discard another account's pending refresh.
  it('projects each account on its own and drops only the refresher a write touches', async () => {
    const { store, rows } = memoryStore(new Set(['lena']));
    let built = 0;
    const credentials = createPersonalProviderCredentials({
      store,
      createClaudeTokenProvider: (opts) => {
        built += 1;
        return refreshing()(opts);
      },
    });
    rows.set('lena/claude', { credential: 'pro' });
    rows.set('lena/claude/max', { credential: 'max' });
    rows.set('lena/codex/work', { credential: 'codex-work' });
    const { people } = await credentials.people();
    expect(people).toEqual([
      {
        userId: 'lena',
        claude: { accessToken: 'token:pro', connectionId: idOf('lena/claude') },
        accounts: [
          { connectionId: idOf('lena/claude/max'), claude: { accessToken: 'token:max' } },
          {
            connectionId: idOf('lena/codex/work'),
            codex: { sourceRevision: digest('codex-work'), authJson: 'codex-work' },
          },
        ],
      },
    ]);
    expect(built).toBe(2);
    await credentials.persist('lena', 'claude', async () => undefined, idOf('lena/claude/max'));
    await credentials.claudeAccessToken('lena');
    await credentials.claudeAccessToken('lena', idOf('lena/claude/max'));
    // Only the touched account's refresher was rebuilt.
    expect(built).toBe(3);
  });

  // Choosing another default writes no login, yet changes which account the
  // bare placeholder serves: the gateway must hear of it all the same.
  it('announces a write that touches no login, such as a new default', async () => {
    const { store } = memoryStore();
    const credentials = createPersonalProviderCredentials({ store });
    let announced = 0;
    credentials.onChanged(() => {
      announced += 1;
    });
    await credentials.persist('lena', 'claude', async () => undefined, null);
    expect(announced).toBe(1);
  });

  // An account Anthropic will no longer refresh is reported expired, and one it
  // served a token for is reported working. A transient failure says nothing:
  // it must not send anyone to sign in an account that works.
  it("reports each Claude account's sign-in state while resolving its token", async () => {
    const heard = async (failure?: Error) => {
      const { store, rows } = memoryStore(new Set(['lena']));
      rows.set('lena/claude', { credential: 'login' });
      const credentials = createPersonalProviderCredentials({
        store,
        createClaudeTokenProvider: refreshing(failure),
      });
      const states: string[] = [];
      credentials.onSignIn((id, state, observedAt) => {
        expect(id).toBe(idOf('lena/claude'));
        expect(observedAt).toBeInstanceOf(Date);
        states.push(state);
      });
      await credentials.claudeAccessToken('lena', idOf('lena/claude')).catch(() => undefined);
      return states;
    };
    expect(await heard()).toEqual(['ok']);
    expect(
      await heard(new ClaudeOAuthResolutionError('relogin_required', 'invalid_grant' as never)),
    ).toEqual(['expired']);
    expect(await heard(new Error('network down'))).toEqual([]);
  });
});
