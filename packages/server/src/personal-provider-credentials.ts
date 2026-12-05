import { createHash } from 'node:crypto';
import type { EventStore, ProviderConnectionKind } from '@verity/store';
import type { AgentGatewayAccount, AgentGatewayPerson, CodexCredentialUpdate } from '@verity/vault';
import { openCodeAccessByPerson } from './opencode-access.js';
import type { SignInRecorder } from './provider-sign-in-recorder.js';
import {
  ClaudeOAuthResolutionError,
  createClaudeOAuthTokenProvider,
  type ClaudeOAuthTokenProvider,
} from './claudeUsage.js';

type Store = Pick<EventStore, 'userProviderConnections' | 'sharedOpenCode' | 'isActiveLocalUser'>;

const digest = (value: string): string => createHash('sha256').update(value).digest('hex');

/**
 * Each person's own provider logins on the Server side (ADR 0023 §3).
 *
 * Every write to one person's logins — their own sign-in, sign-out, a refreshed
 * Claude login or a rotated Codex login coming back from the gateway — runs in
 * that person's queue, so two of them never interleave. A refresh or rotation is
 * written back only while the stored login is still the one it started from: a
 * sign-out or a new sign-in in the meantime wins, and the old account never
 * comes back.
 */
export function createPersonalProviderCredentials(options: {
  store: Store;
  /** Builds one person's Claude refresher; replaced in tests. */
  createClaudeTokenProvider?: typeof createClaudeOAuthTokenProvider;
  onError?: (error: unknown) => void;
}) {
  const createProvider = options.createClaudeTokenProvider ?? createClaudeOAuthTokenProvider;
  const tails = new Map<string, Promise<void>>();
  const claude = new Map<string, ClaudeOAuthTokenProvider>();
  const listeners = new Set<() => void>();
  const signInListeners = new Set<SignInRecorder>();

  const exclusive = <T>(userId: string, task: () => Promise<T>): Promise<T> => {
    const run = (tails.get(userId) ?? Promise.resolve()).then(task, task);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    tails.set(userId, tail);
    void tail.then(() => {
      if (tails.get(userId) === tail) tails.delete(userId);
    });
    return run;
  };
  const changed = (): void => {
    for (const listener of listeners) {
      try {
        listener();
      } catch (error) {
        options.onError?.(error);
      }
    }
  };

  /** Which person each Claude refresher's account serves, so a sign-in or
   *  sign-out drops exactly the refreshers it affects. */
  const claudeOwners = new Map<string, { userId: string }>();

  const claudeProvider = (userId: string, connectionId: string): ClaudeOAuthTokenProvider => {
    const existing = claude.get(connectionId);
    // An account that now serves someone else gets a refresher of its own for
    // them; the old one reads nothing for a person it no longer serves.
    if (existing !== undefined && claudeOwners.get(connectionId)?.userId === userId)
      return existing;
    if (existing !== undefined) dropClaude(connectionId);
    // The login this refresher last read. Its refresh is written back only while
    // it is still the stored one, and only to this account.
    let source: string | undefined;
    const provider = createProvider({
      // Never a file on this host: the person's login lives only in the store.
      credentialsPath: '/dev/null',
      expirySkewMs: 10 * 60_000,
      credentialsJsonProvider: async () => {
        const connection = await options.store.userProviderConnections.getById(connectionId);
        source =
          connection?.userId === userId && connection.provider === 'claude'
            ? connection.credential
            : undefined;
        return source !== undefined && source.trim().length > 0 ? source : undefined;
      },
      credentialsJsonUpdater: async (credentialsJson) => {
        if (source === undefined) return;
        if (
          await options.store.userProviderConnections.updateCredential(
            connectionId,
            { credential: credentialsJson },
            source,
          )
        ) {
          source = credentialsJson;
          changed();
        }
      },
    });
    claude.set(connectionId, provider);
    claudeOwners.set(connectionId, { userId });
    return provider;
  };

  const dropClaude = (connectionId: string): void => {
    // The old refresher holds the old account's pending rotation; it must never
    // be retried over a new login.
    claude.get(connectionId)?.discardPendingCredentials?.();
    claude.delete(connectionId);
    claudeOwners.delete(connectionId);
  };

  const signedIn: SignInRecorder = (connectionId, state, observedAt) => {
    for (const listener of signInListeners) {
      try {
        listener(connectionId, state, observedAt);
      } catch (error) {
        options.onError?.(error);
      }
    }
  };

  /**
   * A fresh Claude access token for one of this person's accounts, or their
   * default. A token resolved, or a login Anthropic no longer refreshes, is
   * reported as the account's sign-in state; a transient failure says nothing.
   */
  const claudeAccessToken = (userId: string, connectionId?: string): Promise<string | undefined> =>
    exclusive(userId, async () => {
      const id =
        connectionId ?? (await options.store.userProviderConnections.get(userId, 'claude'))?.id;
      if (id === undefined) return undefined;
      const observedAt = new Date();
      try {
        const token = await claudeProvider(userId, id)();
        if (token !== undefined) signedIn(id, 'ok', observedAt);
        return token;
      } catch (error) {
        if (error instanceof ClaudeOAuthResolutionError && error.state === 'relogin_required')
          signedIn(id, 'expired', observedAt);
        throw error;
      }
    });

  return {
    claudeAccessToken,

    /**
     * Run a sign-in or sign-out of this person's login in their queue.
     * `connectionId` names the account the write replaces or removes; `null` for
     * a write that touches no existing account (a new one); absent for one that
     * may touch any of theirs for the provider.
     */
    persist(
      userId: string,
      provider: ProviderConnectionKind,
      write: () => Promise<void>,
      connectionId?: string | null,
    ): Promise<void> {
      return exclusive(userId, async () => {
        await write();
        if (provider !== 'claude' || connectionId === null) return;
        if (connectionId !== undefined) {
          dropClaude(connectionId);
          return;
        }
        for (const [id, owner] of claudeOwners) if (owner.userId === userId) dropClaude(id);
      }).finally(changed);
    },

    /** Store a Codex rotation the gateway made for this person, if it still applies. */
    persistCodexUpdate(update: CodexCredentialUpdate & { userId: string }): Promise<boolean> {
      return exclusive(update.userId, async () => {
        const connections = options.store.userProviderConnections;
        // A gateway that predates accounts reports its person's default.
        const current =
          update.connectionId === undefined
            ? await connections.get(update.userId, 'codex')
            : await connections.getById(update.connectionId);
        if (
          current === undefined ||
          current.userId !== update.userId ||
          current.provider !== 'codex' ||
          digest(current.credential) !== update.sourceRevision
        )
          return false;
        if (digest(update.authJson) !== update.updatedRevision)
          throw new Error('Codex gateway credential update revision mismatch');
        const written = await connections.updateCredential(
          current.id,
          { credential: update.authJson },
          current.credential,
        );
        if (written) changed();
        return written;
      });
    },

    /**
     * Every active person's own accounts, as the gateway's personal section. A
     * person whose Claude login cannot be refreshed keeps their other logins; a
     * transient failure keeps the token projected last time. `previous` and the
     * returned tokens are keyed by account id.
     */
    async people(previous: ReadonlyMap<string, string> = new Map()): Promise<{
      people: AgentGatewayPerson[];
      claudeTokens: Map<string, string>;
    }> {
      const byUser = new Map<string, AgentGatewayPerson>();
      const person = (userId: string): AgentGatewayPerson => {
        const entry = byUser.get(userId) ?? { userId };
        byUser.set(userId, entry);
        return entry;
      };
      const account = (userId: string, entry: AgentGatewayAccount): void => {
        const target = person(userId);
        target.accounts = [...(target.accounts ?? []), entry];
      };
      const connections = options.store.userProviderConnections;
      const claudeTokens = new Map<string, string>();
      const claudeConnections = await connections.listByProvider('claude');
      for (const connection of claudeConnections) {
        let token: string | undefined;
        try {
          token = await claudeAccessToken(connection.userId, connection.id);
        } catch (error) {
          if (!(error instanceof ClaudeOAuthResolutionError && error.state === 'relogin_required'))
            token = previous.get(connection.id);
          options.onError?.(error);
        }
        if (token === undefined) continue;
        claudeTokens.set(connection.id, token);
        if (connection.isDefault)
          person(connection.userId).claude = { accessToken: token, connectionId: connection.id };
        else
          account(connection.userId, {
            connectionId: connection.id,
            claude: { accessToken: token },
          });
      }
      for (const connection of await connections.listByProvider('codex')) {
        if (connection.credential.trim().length === 0) continue;
        const login = {
          sourceRevision: digest(connection.credential),
          authJson: connection.credential,
        };
        if (connection.isDefault)
          person(connection.userId).codex = { ...login, connectionId: connection.id };
        else account(connection.userId, { connectionId: connection.id, codex: login });
      }
      // OpenCode is one provider per person: their own key, else the shared
      // access granted to them (ADR 0023 §3b).
      for (const access of await openCodeAccessByPerson(options.store)) {
        const baseUrl = access.baseUrl?.trim();
        const apiKey = access.apiKey.trim();
        if (!baseUrl || apiKey.length === 0) continue;
        person(access.userId).opencode = { baseUrl, apiKey };
      }
      // Accounts no longer projected drop their refreshers.
      const live = new Set(claudeConnections.map((c) => c.id));
      for (const id of [...claude.keys()]) if (!live.has(id)) dropClaude(id);
      const people: AgentGatewayPerson[] = [];
      for (const entry of byUser.values()) {
        // A removed or disabled person's logins serve nothing.
        if (await options.store.isActiveLocalUser(entry.userId)) people.push(entry);
      }
      return { people, claudeTokens };
    },

    onChanged(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Hears what Anthropic said about an account's sign-in while resolving its token. */
    onSignIn(listener: SignInRecorder): () => void {
      signInListeners.add(listener);
      return () => signInListeners.delete(listener);
    },
  };
}
