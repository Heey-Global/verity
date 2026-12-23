import type { Backend, RunnerSupervisorBackend } from '@verity/session';
import type { EventStore } from '@verity/store';
import type { ControlProvider } from '@verity/vault';
import { openCodeProviderFor, parseOpenCodeModel } from './opencode-access.js';
import { SESSION_ACCOUNT_UNAVAILABLE, resolveTurnAccount } from './turn-sandbox.js';
import { legacyAdministratorId } from './view-state-routes.js';

export const controlTurnProvider: Record<RunnerSupervisorBackend, ControlProvider> = {
  'claude-acp': 'claude',
  'codex-acp': 'codex',
  'opencode-acp': 'opencode',
};

export interface PreparedControlProvider {
  connectionId: string;
  sharedOpenCode?: string;
}

export async function resolveControlProvider(
  store: EventStore,
  provider: ControlProvider,
  sessionId: string,
  model: string | undefined,
  userId: string | undefined,
): Promise<PreparedControlProvider> {
  const instance = userId === undefined || userId === legacyAdministratorId;
  if (provider === 'opencode') {
    const selection = parseOpenCodeModel(model);
    if (selection?.connectionId === undefined) {
      if (instance) return { connectionId: 'instance' };
      throw new Error(SESSION_ACCOUNT_UNAVAILABLE);
    }
    const account =
      userId === undefined
        ? undefined
        : await openCodeProviderFor(store, userId, selection.connectionId);
    if (account === undefined || !account.models?.split('\n').includes(selection.model))
      throw new Error(SESSION_ACCOUNT_UNAVAILABLE);
    return {
      connectionId: account.id,
      ...(account.source === 'shared' ? { sharedOpenCode: account.id } : {}),
    };
  }
  if (userId === undefined) return { connectionId: 'instance' };
  const account = await resolveTurnAccount(
    store,
    { userId, projectDefault: instance },
    provider,
    sessionId,
    model,
  );
  if (account.refusal !== undefined) throw new Error(account.refusal);
  if (account.connectionId !== undefined) return { connectionId: account.connectionId };
  const primary = await store.userProviderConnections.get(userId, provider);
  if (primary !== undefined) return { connectionId: primary.id };
  if (instance) return { connectionId: 'instance' };
  throw new Error(SESSION_ACCOUNT_UNAVAILABLE);
}

/** Carries the trusted Server-selected account into the supervised launch. */
export class ControlProviderBackend implements Backend {
  readonly runnerSupervisorBackend: Backend['runnerSupervisorBackend'];
  readonly beforeTurnDispatch: Backend['beforeTurnDispatch'];

  constructor(
    private readonly backend: Backend,
    readonly connectionId: string,
    beforeTurnDispatch?: Backend['beforeTurnDispatch'],
  ) {
    this.runnerSupervisorBackend = backend.runnerSupervisorBackend;
    this.beforeTurnDispatch = beforeTurnDispatch ?? backend.beforeTurnDispatch?.bind(backend);
  }

  run: Backend['run'] = (opts) => this.backend.run(opts);
  closeSession: NonNullable<Backend['closeSession']> = (id) => this.backend.closeSession?.(id);
}
