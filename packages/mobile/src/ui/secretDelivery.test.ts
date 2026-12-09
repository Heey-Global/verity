import { describe, expect, it } from 'vitest';

import {
  plaintextReasonSentence,
  secretDeliveryOf,
  secretPlaintextEntries,
} from './secretDelivery.js';

const placeholder = {
  reference: 'STRIPE_SECRET_KEY',
  delivery: 'placeholder',
  destinations: ['api.stripe.com'],
};
const plaintext = {
  reference: 'DATABASE_PASSWORD',
  delivery: 'plaintext',
  reason: 'no_destinations',
};

describe('secretDeliveryOf', () => {
  it('reads both kinds of entries', () => {
    expect(secretDeliveryOf([placeholder, plaintext])).toEqual([placeholder, plaintext]);
  });

  it('reports nothing for a Server that sends no delivery', () => {
    expect(secretDeliveryOf(undefined)).toBeNull();
    expect(secretDeliveryOf([])).toBeNull();
  });

  // A placeholder without destinations would read as harmless while saying nothing
  // about where the value goes; the card then shows no delivery at all.
  it('refuses a placeholder without destinations', () => {
    expect(secretDeliveryOf([{ ...placeholder, destinations: [] }])).toBeNull();
  });
});

describe('secretPlaintextEntries', () => {
  it('keeps only plaintext entries', () => {
    expect(secretPlaintextEntries([placeholder, plaintext])).toEqual([plaintext]);
    expect(secretPlaintextEntries([placeholder])).toEqual([]);
  });

  // A newer Server's reason must still raise the warning instead of dropping the entry.
  it('keeps plaintext with a reason this app does not know', () => {
    const future = { ...plaintext, reason: 'tool_without_proxy' };
    expect(secretPlaintextEntries([future])).toEqual([future]);
    expect(plaintextReasonSentence(future.reason)).toBe(
      'Verity delivers this secret in plaintext.',
    );
  });
});
