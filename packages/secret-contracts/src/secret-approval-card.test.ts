import { describe, expect, it } from 'vitest';
import {
  deviceApprovalStatementSchema,
  httpApprovalSecrets,
  secretApprovalCardSchema,
  secretApprovalNeedsDevice,
  type SecretApprovalCard,
} from './index.js';

const entry = (alias: string, protection: 'none' | 'device' | 'canary' = 'device') => ({
  alias,
  secretId: `secret-${alias.toLowerCase()}`,
  version: 2,
  ownerProjectId: 'shop',
  valueSha256: 'b'.repeat(64),
  protection,
});
const card: SecretApprovalCard = {
  projectId: 'shop',
  secrets: [entry('ATTENDEE_API_KEY'), entry('UNUSED', 'none')],
};
const request = {
  method: 'GET' as const,
  secretAlias: 'ATTENDEE_API_KEY',
  url: 'https://events.example.com/v1/attendees',
  auth: { kind: 'static' as const, header: 'Authorization', scheme: 'Bearer' as const },
};

describe('secret approval card (ADR 0038)', () => {
  it('yields the secrets of a statement the schema accepts, for exactly the aliases used', () => {
    const secrets = httpApprovalSecrets(card, request);
    expect(secrets.map((secret) => secret.alias)).toEqual(['ATTENDEE_API_KEY']);
    // A field the Safe does not sign, such as the protection mark, would make the
    // statement invalid and every signature on it useless.
    expect(
      deviceApprovalStatementSchema.safeParse({
        v: 1,
        kind: 'http',
        safe: 'a'.repeat(64),
        approvalId: 'AAECAwQFBgcICQoLDA0ODw',
        deviceKeyId: 'c'.repeat(64),
        issuedAt: '2026-12-12T10:00:00Z',
        expiresAt: '2026-12-12T10:05:00Z',
        projectId: card.projectId,
        secrets,
        requestSha256: 'd'.repeat(64),
        host: 'events.example.com',
      }).success,
    ).toBe(true);
  });

  it('refuses to describe a request that names a secret the card lacks', () => {
    expect(() => httpApprovalSecrets(card, { ...request, secretAlias: 'OTHER_KEY' })).toThrow(
      /OTHER_KEY/u,
    );
  });

  it('needs a device as soon as one secret is protected or a canary', () => {
    expect(secretApprovalNeedsDevice(card)).toBe(true);
    expect(secretApprovalNeedsDevice({ ...card, secrets: [entry('A', 'canary')] })).toBe(true);
    expect(secretApprovalNeedsDevice({ ...card, secrets: [entry('A', 'none')] })).toBe(false);
  });

  it('refuses a card that lists an alias twice or carries unknown fields', () => {
    expect(
      secretApprovalCardSchema.safeParse({ ...card, secrets: [entry('A'), entry('A')] }).success,
    ).toBe(false);
    expect(
      secretApprovalCardSchema.safeParse({ ...card, secrets: [{ ...entry('A'), extra: 1 }] })
        .success,
    ).toBe(false);
  });
});
