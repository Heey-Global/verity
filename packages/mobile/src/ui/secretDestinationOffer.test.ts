import { describe, expect, it } from 'vitest';

import { secretDestinationOffer } from './secretDestinationOffer.js';

describe('secretDestinationOffer', () => {
  it('reads the offer the Server wrote into a card', () => {
    const offer = { projectId: 'p1', host: 'api.stripe.com', references: ['STRIPE_SECRET_KEY'] };
    expect(
      secretDestinationOffer({ url: 'https://api.stripe.com', secretDestination: offer }),
    ).toEqual(offer);
  });

  it('offers nothing for a card without a valid offer', () => {
    // A malformed field must not show a toggle the Server would then refuse.
    for (const input of [null, {}, { secretDestination: { host: 'a.example.com' } }, 'text'])
      expect(secretDestinationOffer(input)).toBeNull();
    // An offer for another host than the request goes to is never shown.
    expect(
      secretDestinationOffer({
        url: 'https://evil.example.com/v1',
        secretDestination: {
          projectId: 'p1',
          host: 'api.stripe.com',
          references: ['STRIPE_SECRET_KEY'],
        },
      }),
    ).toBeNull();
  });
});
