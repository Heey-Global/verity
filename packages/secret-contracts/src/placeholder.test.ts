import { describe, expect, it } from 'vitest';
import {
  SECRET_PLACEHOLDER_MAX_TTL_SECONDS,
  SECRET_PLACEHOLDER_PREFIX,
  SECRET_PLACEHOLDER_RENEW_INTERVAL_SECONDS,
  destinationMatches,
  destinationsCover,
  findSecretPlaceholders,
  mentionsSecretPlaceholder,
  secretDestinationSchema,
  secretDestinationsSchema,
  secretPlaceholderIssueSchema,
  secretPlaceholderRenewSchema,
  secretPlaceholderSchema,
} from './index.js';

let next = 0;
/** Distinct placeholder-shaped values; their randomness is the Safe's concern. */
const placeholder = (): string =>
  `${SECRET_PLACEHOLDER_PREFIX}${String(next++).padStart(43, 'Ab_-')}`;

describe('secret destinations (ADR 0036)', () => {
  it('accepts exact hosts and wildcards of at least two labels', () => {
    for (const value of ['api.stripe.com', '*.api.mailchimp.com', '*.example.co']) {
      expect(secretDestinationSchema.parse(value)).toBe(value);
    }
  });

  it('refuses what would widen a destination beyond one confirmed host or zone', () => {
    // Each of these would let the Safe hand the value to hosts nobody confirmed:
    // a whole single-label top-level domain, a single-label name resolved by search domains, an IP
    // that names no TLS identity, a port or path the Safe does not bind, or a wildcard
    // in the middle that matches more than it reads like.
    for (const value of [
      '*.com',
      'com',
      'localhost',
      '10.0.0.1',
      '*.10.0.0.1',
      '127.1',
      '*.0.0.1',
      '0x7f.1',
      'api.example.123',
      'api.stripe.com:8443',
      'api.stripe.com/v1',
      'API.Stripe.com',
      'api.*.stripe.com',
      '*',
      '*.',
      'api.stripe.com.',
      '',
    ]) {
      expect(secretDestinationSchema.safeParse(value).success, value).toBe(false);
    }
  });

  it('keeps a list unique and bounded', () => {
    expect(secretDestinationsSchema.safeParse(['a.example.com', 'a.example.com']).success).toBe(
      false,
    );
    expect(secretDestinationsSchema.safeParse([]).success).toBe(false);
    const many = Array.from({ length: 17 }, (_, i) => `h${String(i)}.example.com`);
    expect(secretDestinationsSchema.safeParse(many).success).toBe(false);
    expect(secretDestinationsSchema.safeParse(many.slice(0, 16)).success).toBe(true);
  });

  it('matches a wildcard below its name, never the name itself or a look-alike suffix', () => {
    expect(destinationMatches('*.api.mailchimp.com', 'us6.api.mailchimp.com')).toBe(true);
    expect(destinationMatches('*.api.mailchimp.com', 'a.b.api.mailchimp.com')).toBe(true);
    expect(destinationMatches('*.api.mailchimp.com', 'api.mailchimp.com')).toBe(false);
    // A suffix match without the dot would hand the value to an attacker's domain.
    expect(destinationMatches('*.api.mailchimp.com', 'evilapi.mailchimp.com')).toBe(false);
    expect(destinationMatches('*.mailchimp.com', 'mailchimp.com.evil.example')).toBe(false);
  });

  it('fails closed on a destination that never passed the schema', () => {
    expect(destinationMatches('*.com', 'evil.com')).toBe(false);
    expect(destinationMatches('*.', 'evil.com')).toBe(false);
    expect(destinationsCover(['*.com'], 'evil.com')).toBe(false);
  });

  it('accepts exact host names up to the DNS limit', () => {
    const long = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(61)}`;
    expect(long).toHaveLength(253);
    expect(secretDestinationSchema.safeParse(long).success).toBe(true);
    expect(secretDestinationSchema.safeParse(`*.${long}`).success).toBe(false);
  });

  it('compares request hosts case-insensitively and without a trailing dot', () => {
    expect(destinationMatches('api.stripe.com', 'API.Stripe.COM.')).toBe(true);
    expect(destinationMatches('api.stripe.com', 'api.stripe.com.evil.example')).toBe(false);
    expect(destinationMatches('api.stripe.com', 'xapi.stripe.com')).toBe(false);
    expect(destinationMatches('api.stripe.com', '')).toBe(false);
    // U+212A KELVIN SIGN lowercases to an ASCII `k`.
    expect(destinationMatches('kx.example.com', '\u212Ax.example.com')).toBe(false);
    expect(destinationsCover(['a.example.com', '*.b.example.com'], 'x.b.example.com')).toBe(true);
    expect(destinationsCover(['a.example.com'], 'b.example.com')).toBe(false);
  });
});

describe('secret placeholders (ADR 0036)', () => {
  it('has the fixed prefix and 256 random bits', () => {
    const value = placeholder();
    expect(secretPlaceholderSchema.parse(value)).toBe(value);
    expect(secretPlaceholderSchema.safeParse(value.slice(0, -1)).success).toBe(false);
    expect(secretPlaceholderSchema.safeParse(`${value}A`).success).toBe(false);
    expect(
      secretPlaceholderSchema.safeParse(value.replace('verity-ph-', 'verity-px-')).success,
    ).toBe(false);
  });

  it('finds placeholders inside header and query text, but not inside a longer token', () => {
    const one = placeholder();
    const two = placeholder();
    const text = `Bearer ${one}&key=${two}`;
    expect(findSecretPlaceholders(text)).toEqual([one, two]);
    // Repeated calls find the same matches; a shared global expression would not.
    expect(findSecretPlaceholders(text)).toEqual([one, two]);
    // A longer token that merely starts like a placeholder is not one; exchanging its
    // prefix would splice a value into a string the tool never meant as a secret.
    expect(findSecretPlaceholders(`${one}x`)).toEqual([]);
    expect(findSecretPlaceholders(`x${one}`)).toEqual([]);
    // Such a glued placeholder is still noticed, so the Safe refuses the request instead
    // of forwarding the placeholder to the provider.
    for (const glued of [`${one}x`, `x${one}`, `${one}${two}`, 'VERITY-PH-short']) {
      expect(mentionsSecretPlaceholder(glued), glued).toBe(true);
    }
    expect(mentionsSecretPlaceholder('Bearer sk_live_abc')).toBe(false);
  });

  it('never binds a placeholder for longer than its maximum lifetime', () => {
    const issue = {
      purpose: 'cli',
      projectId: 'p1',
      peerFingerprint: 'a'.repeat(64),
      destinations: ['api.stripe.com'],
      ttlSeconds: SECRET_PLACEHOLDER_MAX_TTL_SECONDS,
    };
    expect(secretPlaceholderIssueSchema.parse(issue)).toEqual(issue);
    expect(
      secretPlaceholderIssueSchema.safeParse({
        ...issue,
        ttlSeconds: SECRET_PLACEHOLDER_MAX_TTL_SECONDS + 1,
      }).success,
    ).toBe(false);
    // Without destinations a placeholder could be exchanged for any host.
    expect(secretPlaceholderIssueSchema.safeParse({ ...issue, destinations: [] }).success).toBe(
      false,
    );
    expect(
      secretPlaceholderRenewSchema.safeParse({
        placeholder: placeholder(),
        destinations: ['api.stripe.com'],
        ttlSeconds: SECRET_PLACEHOLDER_MAX_TTL_SECONDS + 1,
      }).success,
    ).toBe(false);
  });

  it('renews often enough that one missed renewal does not end a running command', () => {
    expect(SECRET_PLACEHOLDER_RENEW_INTERVAL_SECONDS * 2).toBeLessThan(
      SECRET_PLACEHOLDER_MAX_TTL_SECONDS,
    );
  });
});
