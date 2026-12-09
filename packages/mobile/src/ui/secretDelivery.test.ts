import { describe, expect, it } from 'vitest';

import {
  plaintextReasonSentence,
  secretDeliveryOf,
  secretPlaintextEntries,
} from './secretDelivery.js';

const placeholder = {
  reference: 'STRIPE_SECRET_KEY',
  delivery: 'placeholder' as const,
  destinations: ['api.stripe.com'],
};
const plaintext = {
  reference: 'DATABASE_PASSWORD',
  delivery: 'plaintext' as const,
  reason: 'no_destinations',
};
const both = ['STRIPE_SECRET_KEY', 'DATABASE_PASSWORD'];

describe('secretDeliveryOf', () => {
  it('reads both kinds of entries', () => {
    expect(secretDeliveryOf([placeholder, plaintext], both)).toEqual([placeholder, plaintext]);
  });

  it('reports nothing for a Server that sends no delivery', () => {
    expect(secretDeliveryOf(undefined, both)).toBeNull();
  });

  // Read as absent, a report the app cannot parse would drop the plaintext warning of
  // every other entry in it and bring back the reusable choices.
  it.each([
    ['an empty report', []],
    ['a placeholder without destinations', [{ ...placeholder, destinations: [] }, plaintext]],
    ['a delivery kind this app does not know', [placeholder, { ...plaintext, delivery: 'raw' }]],
    ['a report that leaves a secret out', [placeholder]],
    [
      'a report naming one secret twice',
      [placeholder, plaintext, { ...plaintext, reference: placeholder.reference }],
    ],
    ['a report naming another secret', [placeholder, plaintext, { ...plaintext, reference: 'X' }]],
  ])('calls %s unreadable', (_, value) => {
    expect(secretDeliveryOf(value, both)).toBe('unreadable');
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
    expect(secretDeliveryOf([future], [future.reference])).toEqual([future]);
    expect(plaintextReasonSentence(future.reason)).toBe(
      'Verity delivers this secret in plaintext.',
    );
  });
});
