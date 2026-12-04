import type { ProviderConnectionKind } from '@verity/store';

const titled = (value: string): string =>
  value.length === 0 ? value : `${value[0]!.toUpperCase()}${value.slice(1).toLowerCase()}`;

/**
 * A name for an account taken from its own login: the subscription it carries
 * ("Max 20x", "Pro", "Plus"), so a person with several accounts of one provider
 * can tell them apart without naming them. `null` when the login does not say;
 * the app then numbers the account. Never throws and never returns anything
 * from the login beyond the plan.
 */
export function providerAccountLabel(
  provider: ProviderConnectionKind,
  credential: string,
): string | null {
  try {
    if (provider === 'claude') {
      const oauth = (JSON.parse(credential) as { claudeAiOauth?: Record<string, unknown> })
        .claudeAiOauth;
      const plan = oauth?.subscriptionType;
      if (typeof plan !== 'string' || !/^[a-z_]{1,32}$/iu.test(plan)) return null;
      const tier = typeof oauth?.rateLimitTier === 'string' ? oauth.rateLimitTier : '';
      const multiple = /(\d{1,3})x$/u.exec(tier)?.[1];
      return plan.toLowerCase() === 'max' && multiple !== undefined
        ? `Max ${multiple}x`
        : titled(plan);
    }
    if (provider === 'codex') {
      const idToken = (JSON.parse(credential) as { tokens?: { id_token?: unknown } }).tokens
        ?.id_token;
      if (typeof idToken !== 'string') return null;
      const payload = idToken.split('.')[1];
      if (payload === undefined) return null;
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<
        string,
        unknown
      >;
      const auth = claims['https://api.openai.com/auth'] as Record<string, unknown> | undefined;
      const plan = auth?.chatgpt_plan_type;
      return typeof plan === 'string' && /^[a-z_]{1,32}$/iu.test(plan) ? titled(plan) : null;
    }
  } catch {
    // An unreadable login has no name; it is still the person's account.
  }
  return null;
}
