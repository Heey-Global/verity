/** The most destinations one secret has; equal to `SECRET_DESTINATIONS_MAX` in
 *  `@verity/secret-contracts`, which the app does not bundle at run time. */
export const SECRET_DESTINATION_LIMIT = 16;

/**
 * Destinations Verity suggests for well-known providers (ADR 0036). A suggestion is
 * only a suggestion: a person with Manage confirms every destination. Wildcards appear
 * only where the provider requires per-account hosts.
 */
export interface DestinationSuggestion {
  provider: string;
  destination: string;
  /** Shown under the host, e.g. which part of the provider's API it serves. */
  detail?: string;
}

interface Provider {
  name: string;
  /** Words in a secret's name that point at the provider, as `STRIPE` in `STRIPE_KEY`. */
  words: readonly string[];
  destinations: readonly { destination: string; detail?: string }[];
}

const PROVIDERS: readonly Provider[] = [
  {
    name: 'Stripe',
    words: ['STRIPE'],
    destinations: [
      { destination: 'api.stripe.com', detail: 'Stripe API' },
      { destination: 'connect.stripe.com', detail: 'Stripe Connect' },
    ],
  },
  {
    name: 'Mailchimp',
    words: ['MAILCHIMP'],
    destinations: [{ destination: '*.api.mailchimp.com', detail: 'Hosts per data center' }],
  },
  {
    name: 'GitHub',
    words: ['GITHUB', 'GH'],
    destinations: [{ destination: 'api.github.com', detail: 'GitHub REST and GraphQL API' }],
  },
  { name: 'OpenAI', words: ['OPENAI'], destinations: [{ destination: 'api.openai.com' }] },
  { name: 'Anthropic', words: ['ANTHROPIC'], destinations: [{ destination: 'api.anthropic.com' }] },
  {
    name: 'Slack',
    words: ['SLACK'],
    destinations: [{ destination: 'slack.com', detail: 'Web API' }],
  },
  { name: 'SendGrid', words: ['SENDGRID'], destinations: [{ destination: 'api.sendgrid.com' }] },
  { name: 'Twilio', words: ['TWILIO'], destinations: [{ destination: 'api.twilio.com' }] },
  { name: 'Postmark', words: ['POSTMARK'], destinations: [{ destination: 'api.postmarkapp.com' }] },
  { name: 'Resend', words: ['RESEND'], destinations: [{ destination: 'api.resend.com' }] },
  {
    name: 'Cloudflare',
    words: ['CLOUDFLARE', 'CF'],
    destinations: [{ destination: 'api.cloudflare.com' }],
  },
  { name: 'Vercel', words: ['VERCEL'], destinations: [{ destination: 'api.vercel.com' }] },
];

/**
 * Suggestions for a secret by its name, leaving out destinations it already has. A
 * provider matches when one of its words is a whole `_`-separated part of the name.
 */
export function suggestDestinations(
  secretName: string,
  existing: readonly string[] = [],
): DestinationSuggestion[] {
  const parts = new Set(secretName.split('_'));
  return PROVIDERS.filter((provider) => provider.words.some((word) => parts.has(word))).flatMap(
    (provider) =>
      provider.destinations
        .filter(({ destination }) => !existing.includes(destination))
        .map(({ destination, detail }) => ({
          provider: provider.name,
          destination,
          ...(detail === undefined ? {} : { detail }),
        })),
  );
}

/** Every catalog entry, for guards that check them against the destination schema. */
export function destinationCatalog(): DestinationSuggestion[] {
  return PROVIDERS.flatMap((provider) =>
    provider.destinations.map(({ destination, detail }) => ({
      provider: provider.name,
      destination,
      ...(detail === undefined ? {} : { detail }),
    })),
  );
}
