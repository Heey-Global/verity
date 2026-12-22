/** A request card grants at most its session; standing project rules live in settings. */
export type StandingSecretGrantScope = 'session';

/** Reusable scopes for brokered secret approvals: this session only. */
export function secretGrantScopes(
  toolName: string,
  input?: Record<string, unknown>,
): readonly StandingSecretGrantScope[] {
  void input;
  return toolName === 'verity_secret_run' || toolName === 'verity_http_request' ? ['session'] : [];
}
