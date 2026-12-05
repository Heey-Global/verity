/**
 * What an AI account is called on screen. An account without a name of its own
 * is called after its provider; when other accounts of that provider are shown
 * beside it, the start of its id tells them apart, or two rows reading "Claude"
 * would leave the person guessing which one a pick, a limit or a usage figure
 * belongs to. An OpenCode provider, own or shared, is called after its host.
 * The same account reads the same in every list that names it.
 */
export function accountDisplayName(
  account: {
    readonly id?: string | undefined;
    readonly label?: string | null | undefined;
    /** An OpenCode provider's address: such an account is called after its host. */
    readonly baseUrl?: string | null | undefined;
  },
  providerTitle: string,
  besideOthers: boolean,
): string {
  if (account.label != null) return account.label;
  if (account.baseUrl != null) {
    const host = /^[a-z][a-z0-9+.-]*:\/\/([^/:?#]+)/iu.exec(account.baseUrl)?.[1];
    if (host !== undefined) return host.replace(/^(api|www)\./u, '');
  }
  if (account.id === undefined || !besideOthers) return providerTitle;
  return `${providerTitle} (${account.id.slice(0, 4)})`;
}
