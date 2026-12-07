import { describe, expect, it } from 'vitest';
import { destinationCatalog, secretDestinationSchema, suggestDestinations } from './index.js';

describe('destination suggestions (ADR 0036)', () => {
  it('suggests only destinations the schema accepts', () => {
    // A suggestion the Server then refuses would turn one tap into an error.
    for (const { destination } of destinationCatalog())
      expect(secretDestinationSchema.safeParse(destination).success, destination).toBe(true);
  });

  it('matches whole name parts, not substrings', () => {
    expect(suggestDestinations('STRIPE_SECRET_KEY').map((s) => s.destination)).toEqual([
      'api.stripe.com',
      'connect.stripe.com',
    ]);
    // `GH` inside another word must not suggest GitHub.
    expect(suggestDestinations('HIGH_LIMIT_TOKEN')).toEqual([]);
    expect(suggestDestinations('GH_TOKEN')[0]?.destination).toBe('api.github.com');
  });

  it('leaves out destinations the secret already has', () => {
    expect(
      suggestDestinations('STRIPE_SECRET_KEY', ['api.stripe.com']).map((s) => s.destination),
    ).toEqual(['connect.stripe.com']);
  });
});
