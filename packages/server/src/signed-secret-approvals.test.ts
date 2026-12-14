import { createHash } from 'node:crypto';
import {
  canonicalJson,
  cliApprovalSecrets,
  deviceApprovalRequestPreimage,
  httpApprovalSecrets,
  type DeviceSignedApproval,
  type SecretProtection,
} from '@verity/secret-contracts';
import { describe, expect, it } from 'vitest';

import { builtinSecretSources } from './project-secret-sources.js';
import {
  checkCardDecision,
  checkSignedDecision,
  createSignedApprovalHold,
  secretApprovalCard,
  type CardLookup,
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

/** The secret's stored destinations; none means it reaches a command in plaintext. */
let storedDestinations: readonly string[] = [];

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
    destinations: {
      destinationsOf: async (_sources, references) =>
        new Map(references.map((reference) => [reference, storedDestinations])),
    },
    // Within the statements below, which run from 10:00 to 10:05.
    now: () => Date.parse('2026-12-12T10:01:00Z'),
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
    ).resolves.toBeUndefined();
    await expect(
      secretApprovalCard(deps(), 'shop', 'verity_http_request', { url: 'nope' }),
    ).resolves.toBeUndefined();
    await expect(
      secretApprovalCard(deps(), 'shop', 'verity_docker', request),
    ).resolves.toBeUndefined();
  });
});

describe('a request with several secrets', () => {
  const issuer = { ...row, id: 'sec-2', name: 'ASC_ISSUER_ID' };
  const jwt = {
    method: 'GET' as const,
    url: 'https://api.appstoreconnect.apple.com/v1/apps',
    secretAlias: 'ATTENDEE_API_KEY',
    auth: {
      kind: 'jwt' as const,
      algorithm: 'ES256' as const,
      issuer: { alias: 'ASC_ISSUER_ID' },
      audience: 'appstoreconnect-v1',
      expiresInSeconds: 600,
    },
  };
  // Only the claim's secret is protected: a card describing the signing key alone would
  // let an unsigned allow through, and the app could not sign the request at all.
  const protectedIssuer: SignedSecretApprovalDeps = {
    ...deps('none', [row, issuer]),
    protectionOf: async (_project, id) => (id === 'sec-2' ? 'device' : 'none'),
  };

  it('describes every secret the request uses', async () => {
    const card = await secretApprovalCard(protectedIssuer, 'shop', 'verity_http_request', jwt);
    expect(card?.secrets.map((secret) => [secret.alias, secret.protection])).toEqual([
      ['ATTENDEE_API_KEY', 'none'],
      ['ASC_ISSUER_ID', 'device'],
    ]);
    expect(httpApprovalSecrets(card!, jwt)).toHaveLength(2);
  });

  it('refuses a protected secret together with a Doppler secret, which the Safe cannot sign', async () => {
    const mixed = { ...jwt, auth: { ...jwt.auth, issuer: { alias: 'acme/prd/ISSUER' } } };
    const withDoppler: SignedSecretApprovalDeps = {
      ...deps('device'),
      getProjectBindings: async () => [
        ...builtinSecretSources([row]),
        {
          id: 'binding',
          connectionId: 'conn',
          isDefault: false,
          dopplerProject: 'acme',
          dopplerConfig: 'prd',
        },
      ],
    };
    await expect(
      checkSignedDecision(withDoppler, {
        projectId: 'shop',
        toolName: 'verity_http_request',
        request: mixed,
        approval: undefined,
        scope: undefined,
        edited: false,
      }),
    ).resolves.toMatchObject({ status: 409, code: 'device_approval_mixed' });
  });

  it('does not blame a Doppler secret for a stored secret that is no longer available', async () => {
    await expect(
      checkSignedDecision(
        { ...protectedIssuer, store: deps('none', [issuer]).store },
        {
          projectId: 'shop',
          toolName: 'verity_http_request',
          request: jwt,
          approval: undefined,
          scope: undefined,
          edited: false,
        },
      ),
    ).resolves.toMatchObject({ code: 'secret_unavailable' });
  });

  it('still describes the other secrets when one is no longer available', async () => {
    const card = await secretApprovalCard(
      { ...protectedIssuer, store: deps('none', [issuer]).store },
      'shop',
      'verity_http_request',
      jwt,
    );
    expect(card?.secrets.map((secret) => secret.alias)).toEqual(['ASC_ISSUER_ID']);
  });

  it('keeps a protected secret on the card when another reference resolves to nothing', async () => {
    const dangling = { ...jwt, auth: { ...jwt.auth, issuer: { alias: 'gone/prd/ISSUER' } } };
    const onlyKey: SignedSecretApprovalDeps = {
      ...deps('device'),
      protectionOf: async () => 'device',
    };
    await expect(
      checkSignedDecision(onlyKey, {
        projectId: 'shop',
        toolName: 'verity_http_request',
        request: dangling,
        approval: undefined,
        scope: 'session',
        edited: false,
      }),
    ).resolves.toMatchObject({ code: 'device_approval_once_only' });
    // Nor is it called a Doppler secret, or a stale request, when signing is asked for.
    await expect(
      checkSignedDecision(onlyKey, {
        projectId: 'shop',
        toolName: 'verity_http_request',
        request: dangling,
        approval: undefined,
        scope: undefined,
        edited: false,
      }),
    ).resolves.toMatchObject({ code: 'secret_unavailable' });
  });

  it('needs a signature when any of them is protected', async () => {
    await expect(
      checkSignedDecision(protectedIssuer, {
        projectId: 'shop',
        toolName: 'verity_http_request',
        request: jwt,
        approval: undefined,
        scope: undefined,
        edited: false,
      }),
    ).resolves.toMatchObject({ code: 'device_approval_required' });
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

  it('refuses a statement that expired before the card was decided', async () => {
    await expect(
      checkSignedDecision(
        { ...deps(), now: () => Date.parse('2026-12-12T10:05:00Z') },
        {
          projectId: 'shop',
          toolName: 'verity_http_request',
          request,
          approval: await signed(),
          scope: undefined,
          edited: false,
        },
      ),
    ).resolves.toMatchObject({ status: 409, code: 'device_approval_expired' });
  });

  it('refuses a statement signed further ahead than the Safe’s clock skew', async () => {
    const ahead = await signed({
      issuedAt: '2026-12-12T10:03:00Z',
      expiresAt: '2026-12-12T10:08:00Z',
    });
    await expect(decide(ahead)).resolves.toMatchObject({ code: 'device_approval_clock' });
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

  describe('a command', () => {
    const command = {
      command: ['/usr/bin/example-cli', 'list'],
      secrets: [{ secretAlias: 'ATTENDEE_API_KEY', env: 'API_KEY' }],
    };
    const placeholder = {
      reference: 'ATTENDEE_API_KEY',
      delivery: 'placeholder' as const,
      destinations: ['api.example.com'],
    };
    const cli = (approval?: DeviceSignedApproval) =>
      decide(approval, { toolName: 'verity_secret_run', request: command });
    async function signedCli(
      overrides: Record<string, unknown> = {},
      delivery: Parameters<typeof cliApprovalSecrets>[2] = [placeholder],
    ): Promise<DeviceSignedApproval> {
      const card = (await secretApprovalCard(deps(), 'shop', 'verity_secret_run', command))!;
      // A command's statement names no host.
      const statement = { ...(await signed()).statement } as Record<string, unknown>;
      delete statement.host;
      return {
        statement: {
          ...statement,
          kind: 'cli',
          secrets: cliApprovalSecrets(card, command, delivery),
          requestSha256: sha256(deviceApprovalRequestPreimage('cli', command)),
          ...overrides,
        } as DeviceSignedApproval['statement'],
        signature: 'A'.repeat(86),
      };
    }

    it('needs a statement, and takes one for the shown command and its delivery', async () => {
      storedDestinations = ['api.example.com'];
      try {
        await expect(cli()).resolves.toMatchObject({ code: 'device_approval_required' });
        await expect(cli(await signedCli())).resolves.toEqual({ ok: true });
        // Without destinations the secret goes out in plaintext, and is signed so.
        storedDestinations = [];
        await expect(
          cli(await signedCli({}, [{ reference: 'ATTENDEE_API_KEY', delivery: 'plaintext' }])),
        ).resolves.toEqual({ ok: true });
      } finally {
        storedDestinations = [];
      }
    });

    it('refuses a statement for another command, variable, delivery or destination', async () => {
      storedDestinations = ['api.example.com'];
      try {
        const stale = [
          await signedCli({
            requestSha256: sha256(
              deviceApprovalRequestPreimage('cli', { ...command, command: ['/usr/bin/other'] }),
            ),
          }),
          await signedCli({}, [{ ...placeholder, destinations: ['other.example.com'] }]),
          await signedCli({}, [{ reference: 'ATTENDEE_API_KEY', delivery: 'plaintext' }]),
          await signedCli({ kind: 'http', host: 'events.example.com' }),
        ];
        const renamed = await signedCli();
        renamed.statement = {
          ...renamed.statement,
          secrets: (renamed.statement as { secrets: object[] }).secrets.map((entry) => ({
            ...entry,
            env: 'OTHER_KEY',
          })),
        } as DeviceSignedApproval['statement'];
        for (const approval of [...stale, renamed])
          await expect(cli(approval)).resolves.toMatchObject({
            status: 409,
            code: 'device_approval_stale',
          });
      } finally {
        storedDestinations = [];
      }
    });
  });

  it('leaves an unreadable protection state to the Safe for one use, but grants nothing', async () => {
    const unreadable = new Error('Safe unreachable');
    await expect(decide(undefined, {}, unreadable)).resolves.toEqual({ ok: true });
    await expect(decide(undefined, { scope: 'once' }, unreadable)).resolves.toEqual({ ok: true });
    await expect(decide(undefined, { scope: 'session' }, unreadable)).resolves.toMatchObject({
      status: 409,
      code: 'secret_protection_unknown',
    });
    // A statement the Server cannot compare is refused for the reason that applies.
    await expect(decide(await signed(), {}, unreadable)).resolves.toMatchObject({
      code: 'secret_protection_unknown',
    });
    // Nor can it tell when the store fails.
    const storeDown = { ...deps(), getProjectBindings: () => Promise.reject(new Error('db down')) };
    await expect(
      checkSignedDecision(storeDown, {
        projectId: 'shop',
        toolName: 'verity_http_request',
        request,
        approval: undefined,
        scope: 'project',
        edited: false,
      }),
    ).resolves.toMatchObject({ code: 'secret_protection_unknown' });
    // A reference no built-in secret serves is not an unknown protection state.
    await expect(
      decide(undefined, {
        scope: 'session',
        request: { ...request, secretAlias: 'gone/prd/ATTENDEE_API_KEY' },
      }),
    ).resolves.toEqual({ ok: true });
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
    expect(hold.hold('s1', 'card', approval)).toBe('held');
    // A second allow of the same card does not replace the statement already held.
    expect(hold.hold('s1', 'card', await signed())).toBe('busy');
    // A losing allow of the same card drops its own statement, never the winner's.
    hold.drop('s1', 'card', await signed());
    expect(hold.take('s1', 'card')).toBe(approval);
    hold.hold('s1', 'card', approval);
    hold.drop('s1', 'card', approval);
    expect(hold.take('s1', 'card')).toBeUndefined();
    hold.hold('s1', 'card', approval);
    // Bounded: a flood of decisions whose runs never come fills one session's share only,
    // and the Server's as a whole stays bounded too.
    for (let i = 1; i < 32; i += 1) hold.hold('s1', `flood-${String(i)}`, approval);
    expect(hold.hold('s1', 'one-too-many', approval)).toBe('full');
    expect(hold.hold('s10', 'card', approval)).toBe('held');
    for (let s = 0; s < 40; s += 1)
      for (let i = 0; i < 32; i += 1) hold.hold(`other-${String(s)}`, String(i), approval);
    expect(hold.hold('s2', 'card', approval)).toBe('full');
    now = Date.parse('2026-12-12T10:05:00Z');
    expect(hold.take('s1', 'card')).toBeUndefined();
  });
});

describe('finding the card an allow answers', () => {
  const lookup = (overrides: Partial<CardLookup> = {}): CardLookup => ({
    projectOf: async () => 'shop',
    liveCard: async () => ({ tool: 'verity_http_request', input: request }),
    savedCard: async () => undefined,
    ...overrides,
  });
  const check = (
    found: CardLookup,
    decision: Partial<Parameters<typeof checkCardDecision>[4]> = {},
  ) =>
    checkCardDecision(deps(), found, 's1', 'tool-1', {
      approval: undefined,
      edited: false,
      ...decision,
    });

  it('checks a live card and a saved one alike', async () => {
    await expect(check(lookup())).resolves.toMatchObject({ code: 'device_approval_required' });
    await expect(
      check(
        lookup({
          liveCard: async () => null,
          savedCard: async () => ({
            toolName: 'verity_http_request',
            canonicalInput: JSON.stringify(request),
          }),
        }),
      ),
    ).resolves.toMatchObject({ code: 'device_approval_required' });
  });

  it('answers a card of another tool as before, without reading further', async () => {
    const docker = lookup({
      liveCard: async () => ({ tool: 'verity_docker', input: {} }),
      projectOf: () => Promise.reject(new Error('db down')),
    });
    await expect(check(docker, { scope: 'session' })).resolves.toEqual({ ok: true });
  });

  it('keeps a store failure from blocking a card it could not tell to be a secret card', async () => {
    const down = () => Promise.reject(new Error('db down'));
    await expect(check(lookup({ liveCard: down }), { scope: 'session' })).resolves.toEqual({
      ok: true,
    });
    await expect(
      check(lookup({ liveCard: async () => null, savedCard: down }), { scope: 'session' }),
    ).resolves.toMatchObject({ code: 'secret_protection_unknown' });
    await expect(check(lookup({ projectOf: down }), { scope: 'session' })).resolves.toMatchObject({
      code: 'secret_protection_unknown',
    });
  });

  it('lets only a plain once through for a secret card it cannot read, and takes no statement', async () => {
    const missing = lookup({ liveCard: async () => null });
    const unreadable = lookup({
      liveCard: async () => null,
      savedCard: async () => ({ toolName: 'verity_http_request', canonicalInput: '{' }),
    });
    // No card at all: the conductor answers 404 for any scope, as before.
    await expect(check(missing, { scope: 'session' })).resolves.toEqual({ ok: true });
    await expect(check(unreadable, { scope: 'session' })).resolves.toMatchObject({
      code: 'secret_protection_unknown',
    });
    for (const found of [missing, unreadable]) {
      await expect(check(found)).resolves.toEqual({ ok: true });
      await expect(check(found, { approval: await signed() })).resolves.toMatchObject({
        code: 'secret_protection_unknown',
      });
    }
  });
});
