import type { EventStore, ProviderSignInState } from '@verity/store';

import type { AuditRecorder } from './audit-recorder.js';
import type { ServerContext } from './server-context.js';

/**
 * Records what a provider said about an account's sign-in (ADR 0023 §3a), where
 * the server already learns it: resolving a Claude token, a Codex usage reading
 * or the gateway refusing a Codex sign-in. No extra provider call is made.
 *
 * `observedAt` is when the observation started; an account signed in again
 * since then keeps its state. A managed account turning expired is audited once.
 * Never throws: a failed write only delays the state until the next observation.
 */
export type SignInRecorder = (
  connectionId: string,
  state: ProviderSignInState,
  observedAt?: Date,
) => void;

export function createSignInRecorder(options: {
  store: Pick<EventStore, 'userProviderConnections'>;
  audit?: AuditRecorder['managedAccount'] | undefined;
  onError?: (error: unknown) => void;
}): SignInRecorder {
  const connections = options.store.userProviderConnections;
  const record = async (
    connectionId: string,
    state: ProviderSignInState,
    observedAt?: Date,
  ): Promise<void> => {
    const before = await connections.markSignIn(connectionId, state, observedAt);
    if (before === undefined || state !== 'expired' || options.audit === undefined) return;
    const account = await connections.getById(connectionId);
    if (account?.kind !== 'managed' || account.provider === 'opencode') return;
    await options.audit({
      action: 'sign_in_expired',
      connectionId,
      provider: account.provider,
      assigneeId: account.userId,
      previousAssigneeId: account.userId,
      initiator: { kind: 'system', trigger: 'sign_in_check' },
    });
  };
  return (connectionId, state, observedAt) => {
    void record(connectionId, state, observedAt).catch((error: unknown) =>
      options.onError?.(error),
    );
  };
}

/** The server's recorder: its store, its audit log, failures in its log. */
export function serverSignInRecorder(ctx: ServerContext): SignInRecorder {
  const { app, deps } = ctx;
  return createSignInRecorder({
    store: deps.eventStore,
    audit: (event) => deps.audit?.recorder.managedAccount(event) ?? Promise.resolve(),
    onError: (error) => app.log.warn({ err: error }, 'verity: could not record a sign-in state'),
  });
}
