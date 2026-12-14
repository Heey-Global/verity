import { legacyAdministratorId } from './view-state-routes.js';
import { SharedOpenCodeDecryptionError, type EventStore } from '@verity/store';
import { isProviderConnectionId } from '@verity/vault';

type Store = Pick<EventStore, 'userProviderConnections' | 'sharedOpenCode'>;

/** The OpenCode provider that serves one person, and whose it is. */
export interface OpenCodeAccess {
  /** `own`: the person's own key; `shared`: the administrator's shared access. */
  source: 'own' | 'shared';
  /** The account id, or the shared access's id. */
  id: string;
  baseUrl: string | null;
  apiKey: string;
  models: string | null;
}

/** {@link OpenCodeAccess} without the key, read without decrypting anything. */
export type OpenCodeProvider =
  | (Omit<OpenCodeAccess, 'apiKey' | 'source'> & { source: 'own' })
  | (Omit<OpenCodeAccess, 'apiKey' | 'source' | 'baseUrl'> & {
      source: 'shared';
      baseUrl: string;
      label: string | null;
      updatedAt: Date;
    });

/** Parse an OpenCode model ID while retaining support for saved legacy IDs. */
export function parseOpenCodeModel(
  value: string | undefined,
): { model: string; connectionId?: string } | undefined {
  if (value === undefined) return undefined;
  const slash = value.indexOf('/');
  if (slash < 0 || slash === value.length - 1) return undefined;
  const provider = value.slice(0, slash);
  const model = value.slice(slash + 1);
  if (provider === 'verity') return { model };
  const id = provider.slice('verity-'.length);
  return provider.startsWith('verity-') && isProviderConnectionId(id)
    ? { model, connectionId: id }
    : undefined;
}

export const CONTROL_OPEN_CODE_MODEL_ERROR =
  'Choose a model configured for the Verity Control runner.';
export const CONTROL_OPEN_CODE_OWNER_ERROR =
  'Only the instance owner can use OpenCode in Verity Control.';

export function controlOpenCodeSelectionRefusal(
  model: string | undefined,
  viewer?: string,
): string | undefined {
  const openCode = parseOpenCodeModel(model);
  if (openCode === undefined) return undefined;
  if (openCode.connectionId !== undefined) return CONTROL_OPEN_CODE_MODEL_ERROR;
  if (viewer !== undefined && viewer !== legacyAdministratorId)
    return CONTROL_OPEN_CODE_OWNER_ERROR;
  return undefined;
}

export async function controlOpenCodeModelRefusal(
  store: Pick<EventStore, 'getProject'>,
  model: string | undefined,
  projectId: string | null,
  viewer?: string,
): Promise<string | undefined> {
  const refusal = controlOpenCodeSelectionRefusal(model, viewer);
  if (
    refusal !== undefined &&
    (projectId === null || (await store.getProject(projectId))?.kind === 'control_plane')
  )
    return refusal;
  return undefined;
}

export function openCodeModelIds(provider: { id?: string; models: string | null }): string[] {
  const name = provider.id === undefined ? 'verity' : `verity-${provider.id}`;
  return (provider.models ?? '')
    .split('\n')
    .filter(Boolean)
    .map((model) => `${name}/${model}`);
}

/** Assigned accounts, ordered with the person's default first and shared access last. */
export async function openCodeProvidersFor(
  store: {
    userProviderConnections: Pick<Store['userProviderConnections'], 'status'>;
    sharedOpenCode: Pick<Store['sharedOpenCode'], 'providerFor'>;
  },
  userId: string,
): Promise<OpenCodeProvider[]> {
  const connections = await store.userProviderConnections.status(userId);
  const own: OpenCodeProvider[] = connections
    .filter((connection) => connection.provider === 'opencode')
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
    .map(({ id, baseUrl, models }) => ({ source: 'own', id, baseUrl, models }));
  const shared = await store.sharedOpenCode.providerFor(userId);
  return shared === undefined ? own : [...own, { source: 'shared', ...shared }];
}

export async function openCodeProviderFor(
  store: Store,
  userId: string,
  connectionId?: string,
): Promise<OpenCodeProvider | undefined> {
  const providers = await openCodeProvidersFor(store, userId);
  return connectionId === undefined
    ? providers[0]
    : providers.find(({ id }) => id === connectionId);
}

export async function openCodeAccessFor(
  store: Store,
  userId: string,
  connectionId?: string,
): Promise<OpenCodeAccess | undefined> {
  const provider = await openCodeProviderFor(store, userId, connectionId);
  if (provider === undefined) return undefined;
  const own =
    provider.source === 'own'
      ? await store.userProviderConnections.getById(provider.id)
      : undefined;
  if (own?.userId === userId && own.provider === 'opencode')
    return {
      source: 'own',
      id: own.id,
      baseUrl: own.baseUrl,
      apiKey: own.credential,
      models: own.models,
    };
  if (provider.source !== 'shared') return undefined;
  const shared = await readSharedCredential(() => store.sharedOpenCode.credentialFor(userId));
  return shared === undefined || shared.id !== provider.id
    ? undefined
    : { source: 'shared', ...shared };
}

/** A credential encrypted with an old key cannot serve requests. A sealed store still says so. */
async function readSharedCredential<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof SharedOpenCodeDecryptionError)) throw error;
    console.warn(`verity: the shared OpenCode key cannot be read: ${String(error)}`);
    return undefined;
  }
}

/** Each account projected only to the people entitled to use it. */
export async function openCodeAccessByPerson(
  store: Store,
): Promise<Array<OpenCodeAccess & { userId: string }>> {
  const connections = await store.userProviderConnections.listByProvider('opencode');
  const result: Array<OpenCodeAccess & { userId: string }> = connections
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
    .map(({ userId, id, baseUrl, credential, models }) => ({
      userId,
      source: 'own',
      id,
      baseUrl,
      apiKey: credential,
      models,
    }));
  const shared = await readSharedCredential(() => store.sharedOpenCode.credentialWithGrants());
  if (shared !== undefined) {
    for (const userId of shared.userIds)
      result.push({ userId, source: 'shared', ...shared.credential });
  }
  return result;
}

/** Without a pairing gate the direct HTTP caller has the account settings' instance authority. */
export function interactiveTurnUser(
  localUserId: string | null | undefined,
  model: string | undefined,
  authEnabled: boolean,
): string | undefined {
  return (
    localUserId ??
    (!authEnabled && parseOpenCodeModel(model)?.connectionId !== undefined
      ? legacyAdministratorId
      : undefined)
  );
}
