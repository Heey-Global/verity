import { expect, it } from 'vitest';

import { providerAccountLabel } from './provider-account-label.js';

const jwt = (claims: object) =>
  `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.sig`;

// Two accounts of one provider must be told apart by name, and nothing from the
// login beyond its plan may become that name.
it('names an account by the plan its login carries, and nothing else', () => {
  const claude = (oauth: object) =>
    JSON.stringify({ claudeAiOauth: { accessToken: 'secret', ...oauth } });
  expect(
    providerAccountLabel(
      'claude',
      claude({ subscriptionType: 'max', rateLimitTier: 'default_claude_max_20x' }),
    ),
  ).toBe('Max 20x');
  expect(providerAccountLabel('claude', claude({ subscriptionType: 'pro' }))).toBe('Pro');
  expect(providerAccountLabel('claude', claude({ subscriptionType: 'secret value' }))).toBeNull();
  expect(providerAccountLabel('claude', 'not json')).toBeNull();
  const codex = (claims: object) => JSON.stringify({ tokens: { id_token: jwt(claims) } });
  expect(
    providerAccountLabel(
      'codex',
      codex({
        email: 'lena@example.com',
        'https://api.openai.com/auth': { chatgpt_plan_type: 'plus' },
      }),
    ),
  ).toBe('Plus');
  expect(providerAccountLabel('codex', codex({ email: 'lena@example.com' }))).toBeNull();
  expect(providerAccountLabel('opencode', 'sk-key')).toBeNull();
});
