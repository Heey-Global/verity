/**
 * The non-secret bearer a sandbox agent sends to the agent gateway names which
 * of its person's accounts the turn runs on (ADR 0023 §3a). The bare
 * placeholder means the person's default account; `<placeholder>.<id>` names
 * one account by its id.
 *
 * The id is not a secret and not an authorization: the gateway serves a named
 * account only when it belongs to the person behind the authenticated peer, so
 * a sandbox that writes someone else's id gets nothing, never that account and
 * never a fallback.
 */

const CONNECTION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export function isProviderConnectionId(value: string): boolean {
  return CONNECTION_ID.test(value);
}

/** The bearer for a turn on `connectionId`, or on the default account. */
export function connectionPlaceholder(base: string, connectionId: string | undefined): string {
  if (connectionId === undefined) return base;
  if (!isProviderConnectionId(connectionId)) throw new Error('invalid provider connection id');
  return `${base}.${connectionId}`;
}

/**
 * The account a bearer names: `{}` for the default, `{ connectionId }` for one
 * account, `undefined` when the value is not this placeholder at all.
 */
export function parseConnectionPlaceholder(
  base: string,
  value: string | null | undefined,
): { connectionId?: string } | undefined {
  if (value === base) return {};
  if (value === null || value === undefined || !value.startsWith(`${base}.`)) return undefined;
  const connectionId = value.slice(base.length + 1);
  return isProviderConnectionId(connectionId) ? { connectionId } : undefined;
}
