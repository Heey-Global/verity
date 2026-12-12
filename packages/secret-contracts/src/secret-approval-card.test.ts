import { describe, expect, it } from 'vitest';
import {
  cliApprovalSecrets,
  devServerApprovalSecrets,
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

  const cli = {
    secrets: [
      { secretAlias: 'ATTENDEE_API_KEY', env: 'API_KEY' },
      { secretAlias: 'ATTENDEE_API_KEY', env: 'BACKUP_KEY' },
      { secretAlias: 'UNUSED', env: 'OTHER' },
    ],
  };
  const delivery = [
    {
      reference: 'ATTENDEE_API_KEY',
      delivery: 'placeholder' as const,
      destinations: ['z.example.com', 'api.example.com'],
    },
    { reference: 'UNUSED', delivery: 'plaintext' as const },
  ];

  it('yields one cli entry per variable that a cli statement accepts', () => {
    const secrets = cliApprovalSecrets(card, cli, delivery);
    expect(secrets.map(({ env, delivery: how }) => [env, how])).toEqual([
      ['API_KEY', 'placeholder'],
      ['BACKUP_KEY', 'placeholder'],
      ['OTHER', 'plaintext'],
    ]);
    // Sorted as the Safe compares them; an unsorted list would fail its comparison.
    expect(secrets[0]).toMatchObject({ destinations: ['api.example.com', 'z.example.com'] });
    expect(
      deviceApprovalStatementSchema.safeParse({
        v: 1,
        kind: 'cli',
        safe: 'a'.repeat(64),
        approvalId: 'AAECAwQFBgcICQoLDA0ODw',
        deviceKeyId: 'c'.repeat(64),
        issuedAt: '2026-12-12T10:00:00Z',
        expiresAt: '2026-12-12T10:05:00Z',
        projectId: card.projectId,
        secrets,
        requestSha256: 'd'.repeat(64),
      }).success,
    ).toBe(true);
  });

  it('refuses a cli request whose secret the card or its delivery lacks', () => {
    expect(() =>
      cliApprovalSecrets(card, { secrets: [{ secretAlias: 'OTHER_KEY', env: 'X' }] }, delivery),
    ).toThrow(/OTHER_KEY/u);
    expect(() => cliApprovalSecrets(card, cli, delivery.slice(0, 1))).toThrow(/UNUSED/u);
  });

  it('yields dev-server entries from the delivery the request itself names', () => {
    const secrets = devServerApprovalSecrets(card, {
      secretBindings: [
        {
          secretAlias: 'ATTENDEE_API_KEY',
          env: 'API_KEY',
          delivery: 'placeholder',
          destinations: ['z.example.com', 'api.example.com'],
        },
        { secretAlias: 'UNUSED', env: 'OTHER', delivery: 'plaintext' },
      ],
    });
    expect(secrets).toEqual([
      {
        alias: 'ATTENDEE_API_KEY',
        secretId: 'secret-attendee_api_key',
        version: 2,
        ownerProjectId: 'shop',
        valueSha256: 'b'.repeat(64),
        env: 'API_KEY',
        delivery: 'placeholder',
        destinations: ['api.example.com', 'z.example.com'],
      },
      {
        alias: 'UNUSED',
        secretId: 'secret-unused',
        version: 2,
        ownerProjectId: 'shop',
        valueSha256: 'b'.repeat(64),
        env: 'OTHER',
        delivery: 'plaintext',
      },
    ]);
    expect(
      deviceApprovalStatementSchema.safeParse({
        v: 1,
        kind: 'dev-server',
        safe: 'a'.repeat(64),
        approvalId: 'AAECAwQFBgcICQoLDA0ODw',
        deviceKeyId: 'c'.repeat(64),
        issuedAt: '2026-12-12T10:00:00Z',
        expiresAt: '2026-12-12T22:00:00Z',
        projectId: card.projectId,
        secrets,
        requestSha256: 'd'.repeat(64),
      }).success,
    ).toBe(true);
    expect(() =>
      devServerApprovalSecrets(card, {
        secretBindings: [{ secretAlias: 'OTHER_KEY', env: 'X', delivery: 'plaintext' }],
      }),
    ).toThrow(/OTHER_KEY/u);
  });
});
