import { createHash } from 'node:crypto';
import {
  canonicalJson,
  deviceApprovalRequestPreimage,
  httpApprovalSecrets,
  type DeviceSignedApproval,
  type SecretProtection,
} from '@verity/secret-contracts';
import { describe, expect, it } from 'vitest';

import { builtinSecretSources } from './project-secret-sources.js';
import {
  checkSignedDecision,
  createSignedApprovalHold,
  secretApprovalCard,
  type SignedSecretApprovalDeps,
} from './signed-secret-approvals.js';

const sealed = { keyId: 'key-1', nonce: 'bm9uY2U', ciphertext: 'Y2lwaGVy' };
const row = {
  id: 'sec-1',
  projectId: 'home',
  name: 'ATTENDEE_API_KEY',
  usage: 'code' as const,
  owner: { kind: 'project' as const, projectId: 'home' },
  version: 3,
  ...sealed,
};

function deps(
  protection: SecretProtection | Error = 'device',
  rows = [row],
): SignedSecretApprovalDeps {
  return {
    store: {
      safeSecrets: {
        getAvailable: async (_projectId: string, id: string) => rows.find((r) => r.id === id),
      },
    } as unknown as SignedSecretApprovalDeps['store'],
    getProjectBindings: async () => builtinSecretSources(rows),
    protectionOf: async () => {
      if (protection instanceof Error) throw protection;
      return protection;
    },
  };
}

const request = {
  method: 'GET' as const,
  url: 'https://events.example.com/v1/attendees',
  secretAlias: 'ATTENDEE_API_KEY',
  auth: { header: 'Authorization', scheme: 'Bearer' as const },
};
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

async function signed(overrides: Record<string, unknown> = {}): Promise<DeviceSignedApproval> {
  const card = (await secretApprovalCard(deps(), 'shop', 'verity_http_request', request))!;
  return {
    statement: {
      v: 1,
      kind: 'http',
      safe: 'a'.repeat(64),
      approvalId: 'AAECAwQFBgcICQoLDA0ODw',
      deviceKeyId: 'c'.repeat(64),
      issuedAt: '2026-12-12T10:00:00Z',
      expiresAt: '2026-12-12T10:05:00Z',
      projectId: 'shop',
      secrets: httpApprovalSecrets(card, request),
      requestSha256: sha256(deviceApprovalRequestPreimage('http', request)),
      host: 'events.example.com',
      ...overrides,
    } as DeviceSignedApproval['statement'],
    signature: 'A'.repeat(86),
  };
}

const decide = (
  approval: DeviceSignedApproval | undefined,
  extra: Partial<Parameters<typeof checkSignedDecision>[1]> = {},
  protection: SecretProtection | Error = 'device',
) =>
  checkSignedDecision(deps(protection), {
    projectId: 'shop',
    toolName: 'verity_http_request',
    request,
    approval,
    scope: undefined,
    edited: false,
    ...extra,
  });

describe('secret approval card (ADR 0038)', () => {
  it('describes a shared built-in secret by its home project and the Safe’s fingerprint', async () => {
    const card = await secretApprovalCard(deps(), 'shop', 'verity_http_request', request);
    expect(card).toEqual({
      projectId: 'shop',
      secrets: [
        {
          alias: 'ATTENDEE_API_KEY',
          secretId: 'sec-1',
          version: 3,
          ownerProjectId: 'home',
          // What the Safe compares a signed entry with (sealedValueFingerprint).
          valueSha256: sha256(canonicalJson(sealed)),
          protection: 'device',
        },
      ],
    });
  });

  it('describes nothing for a Doppler reference or a request the tool would refuse', async () => {
    await expect(
      secretApprovalCard(deps(), 'shop', 'verity_http_request', {
        ...request,
        secretAlias: 'doppler-project/prd/ATTENDEE_API_KEY',
      }),
    ).rejects.toThrow();
    await expect(
      secretApprovalCard(deps(), 'shop', 'verity_http_request', { url: 'nope' }),
    ).resolves.toBeUndefined();
    await expect(
      secretApprovalCard(deps(), 'shop', 'verity_docker', request),
    ).resolves.toBeUndefined();
  });
});

describe('deciding a card with a protected secret (ADR 0038)', () => {
  it('lets an unprotected secret be allowed as before, for any scope', async () => {
    await expect(decide(undefined, { scope: 'project' }, 'none')).resolves.toEqual({ ok: true });
  });

  it('refuses an unsigned allow', async () => {
    await expect(decide(undefined)).resolves.toMatchObject({
      ok: false,
      status: 409,
      code: 'device_approval_required',
    });
  });

  it('accepts a statement for exactly the shown request and secrets', async () => {
    await expect(decide(await signed())).resolves.toEqual({ ok: true });
  });

  it('allows a protected secret once only, and never with an edited request', async () => {
    await expect(decide(await signed(), { scope: 'session' })).resolves.toMatchObject({
      status: 400,
      code: 'device_approval_once_only',
    });
    await expect(decide(await signed(), { edited: true })).resolves.toMatchObject({
      status: 400,
      code: 'device_approval_edited',
    });
  });

  it('refuses a statement for another request, host, project or secret version', async () => {
    const card = (await secretApprovalCard(deps(), 'shop', 'verity_http_request', request))!;
    const stale = [
      { requestSha256: 'd'.repeat(64) },
      { host: 'other.example.com' },
      { projectId: 'home' },
      { secrets: httpApprovalSecrets(card, request).map((s) => ({ ...s, version: 2 })) },
      { kind: 'cli' },
    ];
    for (const overrides of stale)
      await expect(decide(await signed(overrides))).resolves.toMatchObject({
        status: 409,
        code: 'device_approval_stale',
      });
  });

  it('refuses a protected secret in a command until commands can be signed', async () => {
    await expect(
      decide(undefined, {
        toolName: 'verity_secret_run',
        request: {
          command: ['/usr/bin/true'],
          secrets: [{ secretAlias: 'ATTENDEE_API_KEY', env: 'ATTENDEE_API_KEY' }],
        },
      }),
    ).resolves.toMatchObject({ status: 409, code: 'device_approval_unavailable' });
  });

  it('leaves an unreadable protection state to the Safe rather than blocking the card', async () => {
    await expect(decide(undefined, {}, new Error('Safe unreachable'))).resolves.toEqual({
      ok: true,
    });
  });
});

describe('held statements', () => {
  it('hands a statement to one run of its card, and none after it expired', async () => {
    let now = Date.parse('2026-12-12T10:01:00Z');
    const hold = createSignedApprovalHold(() => now);
    const approval = await signed();
    hold.hold('s1', 'card', approval);
    expect(hold.take('s1', 'other')).toBeUndefined();
    expect(hold.take('s1', 'card')).toBe(approval);
    expect(hold.take('s1', 'card')).toBeUndefined();
    hold.hold('s1', 'card', approval);
    now = Date.parse('2026-12-12T10:05:00Z');
    expect(hold.take('s1', 'card')).toBeUndefined();
  });
});
