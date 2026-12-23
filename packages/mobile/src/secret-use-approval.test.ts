import { createHash } from 'node:crypto';
import {
  canonicalJson,
  deviceApprovalStatementSchema,
  safeImportBindingText,
} from '@verity/secret-contracts';
import { describe, expect, it } from 'vitest';

import {
  devServerApprovalRequest,
  secretApprovalOf,
  secretProtectionStatement,
  secretUseStatement,
  DEV_SERVER_ONCE_MS,
  secretValueStatement,
  shownRequest,
  type SecretApprovalCard,
} from './secret-use-approval.js';

const entry = (alias: string) => ({
  alias,
  secretId: `secret-${alias.toLowerCase()}`,
  version: 3,
  ownerProjectId: 'shop',
  valueSha256: 'b'.repeat(64),
  protection: 'device' as const,
});
const card: SecretApprovalCard = {
  projectId: 'shop',
  secrets: [entry('STRIPE_SECRET_KEY'), entry('ATTENDEE_API_KEY')],
};
const context = {
  safe: 'a'.repeat(64),
  signerKeyId: 'c'.repeat(64),
  now: Date.parse('2026-12-12T10:00:00.400Z'),
  random: (bytes: number) => new Uint8Array(bytes).fill(7),
};

/**
 * Test vectors shared with `packages/server/src/secret-use-vectors.test.ts`: the Server
 * and the Safe compute these digests from the requests they execute. A change on either
 * side that alters the encoding breaks both tests instead of every signed use.
 */
const VECTORS = {
  http: '8e79eb8b781cdf2685d4db602b853fdb6cb495d47c039a5fd8e54eb9741086be',
  cli: '0b46a6176ddc26f7fa1b9e9d0fefec9db3783e26b7f5da25a5d1dd995818a519',
  devServer: '86aec3c02822cae1133727441eb2b3b41cec3d973af2eac0a3693ea55178db64',
};

describe('statements for one use of protected secrets (ADR 0038)', () => {
  it('reads the card the Server wrote, and refuses to guess an unreadable one', () => {
    expect(secretApprovalOf({ url: 'https://x' })).toBeNull();
    expect(secretApprovalOf({ secretApproval: card })).toEqual(card);
    expect(secretApprovalOf({ secretApproval: { projectId: 'shop' } })).toBe('unreadable');
    expect(
      shownRequest({ url: 'u', secretApproval: card, secretDelivery: [], secretDestination: 1 }),
    ).toEqual({ url: 'u' });
  });

  it('signs an HTTP request with its defaults, secrets and host', () => {
    const statement = secretUseStatement(
      card,
      {
        kind: 'http',
        request: {
          url: 'https://api.stripe.com/v1/customers',
          secretAlias: 'STRIPE_SECRET_KEY',
          auth: { header: 'Authorization', scheme: 'Bearer' },
          // The card's input as it arrives; none of this is part of the signed request.
          secretApproval: card,
          secretDestination: { host: 'api.stripe.com' },
        },
      },
      context,
    );
    expect(deviceApprovalStatementSchema.parse(statement)).toEqual(statement);
    expect(statement).toMatchObject({
      kind: 'http',
      host: 'api.stripe.com',
      issuedAt: '2026-12-12T10:00:00Z',
      expiresAt: '2026-12-12T10:04:00Z',
      approvalId: 'BwcHBwcHBwcHBwcHBwcHBw',
      secrets: [{ alias: 'STRIPE_SECRET_KEY', secretId: 'secret-stripe_secret_key' }],
    });
    expect(statement).not.toHaveProperty('secrets.0.protection');
    expect((statement as { requestSha256: string }).requestSha256).toBe(VECTORS.http);
  });

  it('signs a command with each variable’s delivery, destinations sorted', () => {
    const statement = secretUseStatement(
      card,
      {
        kind: 'cli',
        request: {
          command: ['/usr/local/bin/stripe', 'customers', 'list'],
          secrets: [{ secretAlias: 'STRIPE_SECRET_KEY', env: 'STRIPE_API_KEY' }],
          secretApproval: card,
          secretDelivery: [],
        },
        delivery: [
          {
            reference: 'STRIPE_SECRET_KEY',
            delivery: 'placeholder',
            destinations: ['z.stripe.com', 'api.stripe.com'],
          },
        ],
      },
      context,
    );
    expect(deviceApprovalStatementSchema.parse(statement)).toEqual(statement);
    expect(statement).toMatchObject({
      kind: 'cli',
      expiresAt: '2026-12-12T10:59:00Z',
      secrets: [
        {
          env: 'STRIPE_API_KEY',
          delivery: 'placeholder',
          destinations: ['api.stripe.com', 'z.stripe.com'],
        },
      ],
    });
    expect((statement as { requestSha256: string }).requestSha256).toBe(VECTORS.cli);
  });

  it('signs a dev server’s start in the Server’s binding order', () => {
    const start = {
      serverId: 'shop-preview',
      command: 'npm run dev -- --port {port}',
      workdir: 'apps/shop',
      // As an older view might list them; the Server stores them sorted by variable.
      secretBindings: [
        { secretAlias: 'STRIPE_SECRET_KEY', env: 'STRIPE_KEY' },
        { secretAlias: 'ATTENDEE_API_KEY', env: 'ATTENDEE_KEY' },
      ],
      delivery: [
        {
          reference: 'STRIPE_SECRET_KEY',
          delivery: 'placeholder' as const,
          // Unsorted, as a view may list them; both sides must hash the same order.
          destinations: ['z.stripe.com', 'api.stripe.com'],
        },
        { reference: 'ATTENDEE_API_KEY', delivery: 'plaintext' as const },
      ],
    };
    expect(devServerApprovalRequest(start).secretBindings.map((b) => b.env)).toEqual([
      'ATTENDEE_KEY',
      'STRIPE_KEY',
    ]);
    const statement = secretUseStatement(card, { kind: 'dev-server', request: start }, context);
    expect(deviceApprovalStatementSchema.parse(statement)).toEqual(statement);
    expect(statement).toMatchObject({ kind: 'dev-server', expiresAt: '2026-12-12T21:59:00Z' });
    expect((statement as { requestSha256: string }).requestSha256).toBe(VECTORS.devServer);
    // Allow once covers starts for five minutes, so its signature ends with them.
    const once = secretUseStatement(
      card,
      { kind: 'dev-server', request: start, once: true },
      context,
    );
    expect(Date.parse(once.expiresAt) - Date.parse(once.issuedAt)).toBe(DEV_SERVER_ONCE_MS);
  });

  it('refuses a statement that would leave out a secret the request names', () => {
    expect(() =>
      secretUseStatement(
        { projectId: 'shop', secrets: [] },
        {
          kind: 'http',
          request: {
            url: 'https://api.stripe.com/v1/customers',
            secretAlias: 'STRIPE_SECRET_KEY',
            auth: { header: 'Authorization', scheme: 'Bearer' },
          },
        },
        context,
      ),
    ).toThrow(/STRIPE_SECRET_KEY/u);
  });
});

describe('statements for a protected secret’s value and protection (ADR 0038)', () => {
  const binding = {
    projectId: 'shop',
    secretId: 'secret-1',
    name: 'STRIPE_SECRET_KEY',
    owner: { kind: 'project' as const, projectId: 'shop' },
    version: 4,
    importKeyId: 'imp_1',
  };
  const envelope = {
    version: 1 as const,
    suite: 'X25519-HKDF-SHA256-AES256GCM' as const,
    enc: 'A'.repeat(43) + '=',
    ciphertext: 'B'.repeat(24),
  };
  // Computed here with Node's hash over the contract encodings, as the Safe does.
  const nodeSha256 = (text: string) =>
    createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');

  it('signs exactly the binding and envelope the Safe will import', () => {
    const statement = secretValueStatement(binding, envelope, context);
    expect(deviceApprovalStatementSchema.parse(statement)).toEqual(statement);
    expect(statement).toMatchObject({
      kind: 'value',
      projectId: 'shop',
      secretId: 'secret-1',
      version: 4,
      bindingSha256: nodeSha256(safeImportBindingText(binding)),
      envelopeSha256: nodeSha256(canonicalJson(envelope)),
      expiresAt: '2026-12-12T10:04:00Z',
    });
  });

  it('names the value it protects, and the activation a removal ends', () => {
    const current = { version: 4, valueSha256: 'e'.repeat(64) };
    const on = secretProtectionStatement(
      { projectId: 'shop', secretId: 'secret-1', protection: 'device', current },
      context,
    );
    expect(deviceApprovalStatementSchema.parse(on)).toEqual(on);
    const off = secretProtectionStatement(
      {
        projectId: 'shop',
        secretId: 'secret-1',
        protection: 'none',
        current,
        revision: 'AAECAwQFBgcICQoLDA0ODw',
      },
      context,
    );
    expect(deviceApprovalStatementSchema.parse(off)).toEqual(off);
    // A removal that names no activation could end one the person never saw.
    expect(() =>
      deviceApprovalStatementSchema.parse(
        secretProtectionStatement(
          { projectId: 'shop', secretId: 'secret-1', protection: 'none', current },
          context,
        ),
      ),
    ).toThrow();
  });
});
