import type { ManagedServerProviderSnapshot } from '@verity/events';
import { MANAGED_APPROVAL_ONCE_MS } from '@verity/store';

/** "Allow once" or "Allow for this session" on a dev-server start card. */
export type ManagedApprovalScope = 'once' | 'session';

/**
 * What an answer on the start card covers: starts in the approving session, for five
 * minutes after "Allow once" or until the session ends after "Allow for this session".
 * An app without these answers sends none and keeps the earlier, unscoped approval.
 */
export function managedApprovalScope(
  scope: ManagedApprovalScope | undefined,
  sessionId: string,
  now: number,
): { scope: { sessionId: string; until: number | null } } | Record<string, never> {
  if (scope === undefined) return {};
  return {
    scope: { sessionId, until: scope === 'once' ? now + MANAGED_APPROVAL_ONCE_MS : null },
  };
}

export const MANAGED_PROVIDER_CHANGED =
  'The secret provider changed or is unavailable. Refresh and review it again before approving.';

/** Whether the card showed the secret provider that is current now. */
export function sameManagedProvider(
  seen: ManagedServerProviderSnapshot | null | undefined,
  current: Pick<ManagedServerProviderSnapshot, 'authority' | 'provider' | 'project' | 'config'>,
): boolean {
  return (
    seen != null &&
    seen.authority === current.authority &&
    seen.provider === current.provider &&
    seen.project === current.project &&
    seen.config === current.config
  );
}

/** Whether a signed statement ends within the five minutes Allow once covers. */
export const signedForOnce = (statement: { issuedAt: string; expiresAt: string }) =>
  Date.parse(statement.expiresAt) - Date.parse(statement.issuedAt) <= MANAGED_APPROVAL_ONCE_MS;
