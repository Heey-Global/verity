import { SealedError, type EventStore } from '@verity/store';
import { legacyAdministratorId } from './view-state-routes.js';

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
export type OpenCodeProvider = Omit<OpenCodeAccess, 'apiKey'>;

/**
 * Which OpenCode provider serves a person, as {@link openCodeAccessFor} decides,
 * without its key: for model lists and a sandbox's configuration file, which
 * must work while the store's secrets are sealed.
 */
export async function openCodeProviderFor(
  store: Store,
  userId: string,
): Promise<OpenCodeProvider | undefined> {
  // OpenCode is one account per person; their oldest, as everywhere here.
  const own = (await store.userProviderConnections.status(userId)).find(
    (connection) => connection.provider === 'opencode',
  );
  if (own !== undefined)
    return { source: 'own', id: own.id, baseUrl: own.baseUrl, models: own.models };
  if (userId === legacyAdministratorId || !(await store.sharedOpenCode.isGranted(userId)))
    return undefined;
  const shared = await store.sharedOpenCode.status();
  return shared === undefined
    ? undefined
    : { source: 'shared', id: shared.id, baseUrl: shared.baseUrl, models: shared.models };
}

/**
 * Which OpenCode provider serves a person (ADR 0023 §3b): their own key, else
 * the shared access when it is granted to them, else none. The instance owner's
 * OpenCode is the instance settings, which stay theirs; the shared access never
 * replaces it and is never theirs by fallback.
 */
export async function openCodeAccessFor(
  store: Store,
  userId: string,
): Promise<OpenCodeAccess | undefined> {
  const [own] = await store.userProviderConnections.connectionsOf(userId, 'opencode');
  if (own !== undefined)
    return {
      source: 'own',
      id: own.id,
      baseUrl: own.baseUrl,
      apiKey: own.credential,
      models: own.models,
    };
  if (userId === legacyAdministratorId || !(await store.sharedOpenCode.isGranted(userId)))
    return undefined;
  const shared = await sharedCredential(store);
  return shared === undefined ? undefined : { source: 'shared', ...shared };
}

/**
 * The shared key, or none when it cannot be read (a key from before a key
 * rotation): granted people then have no OpenCode rather than every turn and
 * projection failing. A sealed store still says so.
 */
async function sharedCredential(store: Store) {
  try {
    return await store.sharedOpenCode.credential();
  } catch (error) {
    if (error instanceof SealedError) throw error;
    console.warn(`verity: the shared OpenCode key cannot be read: ${String(error)}`);
    return undefined;
  }
}

/**
 * Every person an OpenCode provider serves, own or shared, for the gateway's
 * personal section and the people's sandbox files. Own keys first; a person
 * with one never appears twice.
 */
export async function openCodeAccessByPerson(
  store: Store,
): Promise<Array<OpenCodeAccess & { userId: string }>> {
  const result: Array<OpenCodeAccess & { userId: string }> = [];
  const seen = new Set<string>();
  for (const own of await store.userProviderConnections.listByProvider('opencode')) {
    // OpenCode is one account per person.
    if (seen.has(own.userId)) continue;
    seen.add(own.userId);
    result.push({
      userId: own.userId,
      source: 'own',
      id: own.id,
      baseUrl: own.baseUrl,
      apiKey: own.credential,
      models: own.models,
    });
  }
  const granted = await store.sharedOpenCode.grantedUserIds();
  const shared = granted.length === 0 ? undefined : await sharedCredential(store);
  if (shared === undefined) return result;
  for (const userId of granted) {
    if (seen.has(userId) || userId === legacyAdministratorId) continue;
    result.push({ userId, source: 'shared', ...shared });
  }
  return result;
}
