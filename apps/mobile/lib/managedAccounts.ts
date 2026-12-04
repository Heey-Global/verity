// How the administrator's managed AI accounts read (ADR 0023 §3a): by
// provider and plan, by who holds them, and since when they are signed in.
import type { ManagedProviderAccount } from '@verity/mobile';

const PROVIDERS: Record<ManagedProviderAccount['provider'], string> = {
  claude: 'Claude',
  codex: 'Codex',
};

/** "Claude · Max 20x", or the provider alone for an account without a name. */
export function managedAccountTitle(account: Pick<ManagedProviderAccount, 'provider' | 'label'>) {
  const provider = PROVIDERS[account.provider];
  return account.label === null ? provider : `${provider} · ${account.label}`;
}

/** A person without a chosen name still needs a line of their own. */
export function personName(name: string | null): string {
  return name?.trim() || 'Unnamed member';
}

const DAY = 86_400_000;

/** When an account was last signed in, coarse enough to read at a glance. */
export function signedInLabel(updatedAt: string, now: number = Date.now()): string {
  const at = Date.parse(updatedAt);
  if (Number.isNaN(at)) return 'Signed in';
  const days = Math.floor((now - at) / DAY);
  if (days <= 0) return 'Signed in today';
  if (days === 1) return 'Signed in yesterday';
  if (days <= 30) return `Signed in ${days} days ago`;
  return `Signed in ${new Date(at).toLocaleDateString()}`;
}

/**
 * What a person already holds, for choosing whom an account goes to:
 * "Also has Claude · Max 5x" beside the account's own holder, "Has …" beside
 * anyone else, nothing for someone without a managed account.
 */
export function holdingsLine(
  personId: string,
  account: Pick<ManagedProviderAccount, 'id' | 'assignee'>,
  accounts: readonly ManagedProviderAccount[],
): string | undefined {
  const held = accounts
    .filter((other) => other.id !== account.id && other.assignee?.id === personId)
    .map(managedAccountTitle);
  if (held.length === 0) return undefined;
  return `${account.assignee?.id === personId ? 'Also has' : 'Has'} ${held.join(', ')}`;
}
