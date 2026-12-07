import { describe, expect, it } from 'vitest';

import {
  secretAuditEventInputSchema,
  secretAuditEventPreimage,
  type SecretAuditEventInput,
} from './audit.js';
import { toolChannelSchema } from './tool.js';

const REQUEST_HASH = 'a'.repeat(64);
const PROFILE = { id: 'kubernetes-read', version: 1, policyHash: 'b'.repeat(64) };

function input(overrides: Partial<SecretAuditEventInput> = {}): SecretAuditEventInput {
  return {
    projectId: 'project-1',
    kind: 'grant_issued',
    requestHash: REQUEST_HASH,
    grantId: 'grant-1',
    aliases: [{ id: 'alias-1', version: 1 }],
    providerBindings: [{ id: 'binding-1', version: 1, provider: 'doppler' }],
    profile: PROFILE,
    recordedAt: '2026-07-20T00:00:00Z',
    ...overrides,
  };
}

describe('secret audit event contract', () => {
  it('rejects any field outside the safe projection (no secret can be recorded)', () => {
    expect(() =>
      secretAuditEventInputSchema.parse({ ...input(), secretValue: 'super-secret' }),
    ).toThrow();
    expect(() => secretAuditEventInputSchema.parse({ ...input(), envelope: 'x' })).toThrow();
  });

  it('requires the reference each event kind is about', () => {
    expect(() =>
      secretAuditEventInputSchema.parse(input({ kind: 'grant_issued', grantId: undefined })),
    ).toThrow(/grantId/);
    expect(() =>
      secretAuditEventInputSchema.parse(
        input({ kind: 'approval_approved', approvalId: undefined, grantId: undefined }),
      ),
    ).toThrow(/approvalId/);
    expect(() =>
      secretAuditEventInputSchema.parse(input({ kind: 'job_succeeded', jobId: undefined })),
    ).toThrow(/jobId/);
  });

  it('records both rules on a rule change while preserving older change pre-images', () => {
    const changed = {
      ...input({ kind: 'secret_changed', requestHash: undefined, grantId: undefined }),
      protocolVersion: 1 as const,
      sequence: 0,
      prevHash: '0'.repeat(64),
      change: { secretId: 'sec_1', name: 'API_KEY', version: 1, action: 'created' as const },
    };
    const { protocolVersion, sequence, prevHash, ...legacyInput } = changed;
    expect(
      secretAuditEventPreimage({
        protocolVersion,
        sequence,
        prevHash,
        ...secretAuditEventInputSchema.parse(legacyInput),
      }),
    ).toBe(secretAuditEventPreimage(changed));

    const ruleChange = {
      ...legacyInput.change,
      action: 'rule_changed',
      version: 2,
      previousUsage: 'code',
      usage: 'owner',
    };
    expect(
      secretAuditEventInputSchema.parse({ ...legacyInput, change: ruleChange }).change,
    ).toEqual(ruleChange);
    expect(() =>
      secretAuditEventInputSchema.parse({
        ...legacyInput,
        change: { ...ruleChange, usage: 'code' },
      }),
    ).toThrow(/new usage/);
    expect(() =>
      secretAuditEventInputSchema.parse({
        ...legacyInput,
        change: { ...ruleChange, previousUsage: undefined },
      }),
    ).toThrow(/previousUsage/);
  });

  it('names the other project of a share and refuses a share without it', () => {
    const base = {
      ...input({ kind: 'secret_changed', requestHash: undefined, grantId: undefined }),
      change: { secretId: 'sec_1', name: 'API_KEY', version: 1 },
    };
    for (const action of ['shared', 'unshared'] as const) {
      const change = { ...base.change, action, sharedProjectId: 'project-2' };
      expect(secretAuditEventInputSchema.parse({ ...base, change }).change).toEqual(change);
      expect(() =>
        secretAuditEventInputSchema.parse({ ...base, change: { ...base.change, action } }),
      ).toThrow(/sharedProjectId/);
    }
    // A created record carries no share project, so a share cannot pass as one.
    expect(() =>
      secretAuditEventInputSchema.parse({
        ...base,
        change: { ...base.change, action: 'created', sharedProjectId: 'project-2' },
      }),
    ).toThrow();
  });

  it('computes a pre-image that excludes the event hash itself', () => {
    const base = {
      protocolVersion: 1 as const,
      sequence: 0,
      projectId: 'project-1',
      kind: 'grant_issued' as const,
      requestHash: REQUEST_HASH,
      grantId: 'grant-1',
      aliases: [{ id: 'alias-1', version: 1 }],
      providerBindings: [{ id: 'binding-1', version: 1, provider: 'doppler' as const }],
      profile: PROFILE,
      recordedAt: '2026-07-20T00:00:00Z',
      prevHash: '0'.repeat(64),
    };
    const withHash = { ...base, eventHash: 'c'.repeat(64) };
    expect(secretAuditEventPreimage(withHash)).toBe(secretAuditEventPreimage(base));
  });
});

const REQUEST_MAC = 'd'.repeat(64);

/** A served gateway call — the shape every case below narrows from. */
function gatewayInput(
  kind: SecretAuditEventInput['kind'],
  // Values are `unknown` so a case can drop a required field or name a channel the schema
  // refuses — the point of most cases here is what the parser rejects.
  gateway: Partial<Record<keyof NonNullable<SecretAuditEventInput['gateway']>, unknown>> = {},
): Record<string, unknown> {
  return {
    ...input({ kind, grantId: undefined, requestHash: undefined }),
    gateway: {
      channel: 'acp-mcp',
      callId: 'gateway-call-1',
      toolName: 'verity_http_request',
      requestMac: REQUEST_MAC,
      macKeyId: 'key-1',
      ...gateway,
    },
  };
}

describe('MCP gateway audit events (ADR 0014 D3)', () => {
  it('records a served call with its decision and the key its MAC was taken under', () => {
    const served = secretAuditEventInputSchema.parse(
      gatewayInput('gateway_call_served', { decision: 'grant' }),
    );
    expect(served.gateway).toEqual({
      channel: 'acp-mcp',
      callId: 'gateway-call-1',
      toolName: 'verity_http_request',
      requestMac: REQUEST_MAC,
      macKeyId: 'key-1',
      decision: 'grant',
    });
    expect(served.requestHash).toBeUndefined();
  });

  it('refuses an unkeyed request hash on a gateway event', () => {
    // The parameters are attacker-supplied, so a sha256 over them is a durable verifier to
    // guess against — the exact failure the keyed MAC exists to avoid. Rejecting it outright
    // keeps it from riding along beside the MAC that was supposed to replace it.
    expect(() =>
      secretAuditEventInputSchema.parse({
        ...gatewayInput('gateway_call_received'),
        requestHash: REQUEST_HASH,
      }),
    ).toThrow(/requestHash/);
  });

  it('refuses a lifecycle event that carries a gateway call, and vice versa', () => {
    expect(() =>
      secretAuditEventInputSchema.parse({
        ...input(),
        gateway: {
          channel: 'acp-mcp',
          callId: 'gateway-call-1',
          toolName: 'verity_http_request',
        },
      }),
    ).toThrow(/gateway/);
    expect(() =>
      secretAuditEventInputSchema.parse({
        ...gatewayInput('gateway_call_served'),
        gateway: undefined,
      }),
    ).toThrow(/gateway/);
  });

  it('keeps the start record free of a decision it could not yet know', () => {
    // `received` is written before the secret resolves, which is before the call is
    // decided. A decision on it would mean it was written after — and the whole point of
    // the record is that it exists even when the call never completes.
    expect(() =>
      secretAuditEventInputSchema.parse(
        gatewayInput('gateway_call_received', { decision: 'card' }),
      ),
    ).toThrow(/decision/);
    expect(() => secretAuditEventInputSchema.parse(gatewayInput('gateway_call_served'))).toThrow(
      /decision/,
    );
  });

  it('records a malformed body with a reason and no MAC at all', () => {
    const rejected = secretAuditEventInputSchema.parse(
      gatewayInput('gateway_call_rejected', {
        rejection: 'malformed_request',
        toolName: undefined,
        requestMac: undefined,
        macKeyId: undefined,
      }),
    );
    expect(rejected.gateway?.requestMac).toBeUndefined();
    // Nothing parsed, so there is no canonical request to key — and a MAC over an
    // uninterpreted body would reconcile against nothing.
    expect(() =>
      secretAuditEventInputSchema.parse(
        gatewayInput('gateway_call_rejected', { rejection: 'malformed_request' }),
      ),
    ).toThrow(/requestMac/);
  });

  it('requires a MAC on every other rejection, and a reason on all of them', () => {
    expect(() =>
      secretAuditEventInputSchema.parse(
        gatewayInput('gateway_call_rejected', {
          rejection: 'denied',
          requestMac: undefined,
          macKeyId: undefined,
        }),
      ),
    ).toThrow(/requestMac/);
    expect(() => secretAuditEventInputSchema.parse(gatewayInput('gateway_call_rejected'))).toThrow(
      /rejection/,
    );
  });

  it('names a tool on exactly the rejections that identified one', () => {
    // `unknown_tool` keys — the body was well-formed — but the name it asked for is not one
    // of the served tools, so any value recorded here would name a tool the call was not
    // for. `denied` happens after a served tool was identified, and omitting it there
    // describes a call that could equally have been the other one.
    const unknownTool = secretAuditEventInputSchema.parse(
      gatewayInput('gateway_call_rejected', { rejection: 'unknown_tool', toolName: undefined }),
    );
    expect(unknownTool.gateway).toMatchObject({ requestMac: REQUEST_MAC, toolName: undefined });
    expect(() =>
      secretAuditEventInputSchema.parse(
        gatewayInput('gateway_call_rejected', { rejection: 'unknown_tool' }),
      ),
    ).toThrow(/toolName/);
    expect(() =>
      secretAuditEventInputSchema.parse(
        gatewayInput('gateway_call_rejected', {
          rejection: 'malformed_request',
          requestMac: undefined,
          macKeyId: undefined,
        }),
      ),
    ).toThrow(/toolName/);
    expect(() =>
      secretAuditEventInputSchema.parse(
        gatewayInput('gateway_call_rejected', { rejection: 'denied', toolName: undefined }),
      ),
    ).toThrow(/toolName/);
  });

  it('refuses to record a gateway call on an attested native channel', () => {
    // The attested relays carry a call on the same channel the turn runs on, so one can
    // never arrive here. Accepting the name would let a record borrow the trust of a
    // channel it did not come in on — and put an unauthenticated value into the switches
    // written for the attested relays.
    //
    // Parsed as a ToolChannel first, so the rejection below is about a name that IS an
    // attested relay. A string that no enum accepts would throw here too, and this test
    // would keep passing while testing nothing.
    const attested = toolChannelSchema.parse('codex-mcp');
    const result = secretAuditEventInputSchema.safeParse(
      gatewayInput('gateway_call_served', { decision: 'card', channel: attested }),
    );
    expect(result.success).toBe(false);
    // On the issue's path, not on the message text: a schema error that merely mentions
    // "channel" for some other reason — a future field named `channelId`, a union arm
    // reporting the whole object — would satisfy a regex over the message while the
    // channel itself was accepted.
    expect(result.error?.issues.some((issue) => issue.path.includes('channel'))).toBe(true);
  });

  it('requires a correlation id on every gateway record', () => {
    // Two identical concurrent calls key to the same MAC, so without it a `received` cannot
    // be paired with the outcome that belongs to it — one served and one denied would be
    // indistinguishable in the trail.
    expect(() =>
      secretAuditEventInputSchema.parse(
        gatewayInput('gateway_call_rejected', { rejection: 'denied', callId: undefined }),
      ),
    ).toThrow(/callId/);
  });

  it('never records a MAC without the key it was taken under', () => {
    // After a rotation an unattributed MAC cannot be recomputed against any key, so it
    // stops comparing to the records it was written to be compared with.
    expect(() =>
      secretAuditEventInputSchema.parse(
        gatewayInput('gateway_call_served', { decision: 'card', macKeyId: undefined }),
      ),
    ).toThrow(/macKeyId/);
  });
});

describe('secret_used with built-in secrets (ADR 0035)', () => {
  const used = (usage: Record<string, unknown>) => ({
    projectId: 'p1',
    kind: 'secret_used',
    aliases: [],
    providerBindings: [],
    usage,
    recordedAt: '2026-12-05T00:00:00.000Z',
  });

  it('names each built-in secret with its version, and only references the use names', () => {
    const usage = {
      references: ['API_KEY', 'portal/prd/DB_URL'],
      delivery: 'cli',
      builtinSecrets: [{ reference: 'API_KEY', secretId: 'sec_1', version: 2 }],
    };
    expect(secretAuditEventInputSchema.parse(used(usage)).usage).toEqual(usage);
    // A built-in entry for a reference the use never named would attribute a release
    // to a secret that was not part of it.
    expect(() =>
      secretAuditEventInputSchema.parse(
        used({ ...usage, builtinSecrets: [{ reference: 'OTHER', secretId: 'sec_1', version: 2 }] }),
      ),
    ).toThrow();
    expect(() =>
      secretAuditEventInputSchema.parse(
        used({
          ...usage,
          builtinSecrets: [{ reference: 'API_KEY', secretId: 'sec_1', version: 0 }],
        }),
      ),
    ).toThrow();
  });

  // Events recorded before built-in secrets carry no such field; parsing must not add
  // one, or their hash would change and the chain would read as tampered.
  it('leaves a Doppler-only use exactly as it was', () => {
    const usage = { references: ['DB_URL'], delivery: 'dev-server' };
    expect(secretAuditEventInputSchema.parse(used(usage)).usage).toStrictEqual(usage);
  });
});

describe('destinations in the audit chain (ADR 0036)', () => {
  const event = (fields: Record<string, unknown>) => ({
    projectId: 'p1',
    aliases: [],
    providerBindings: [],
    recordedAt: '2026-12-07T00:00:00.000Z',
    ...fields,
  });

  it('records which references went out as placeholders, and to which hosts', () => {
    const usage = {
      references: ['API_KEY', 'DB_PASSWORD'],
      delivery: 'cli',
      placeholders: [{ reference: 'API_KEY', destinations: ['api.stripe.com'] }],
    };
    expect(
      secretAuditEventInputSchema.parse(event({ kind: 'secret_used', usage })).usage,
    ).toStrictEqual(usage);
    // Brokered HTTP names one host; a destination list there would read as a placeholder
    // delivery that never happened.
    expect(() =>
      secretAuditEventInputSchema.parse(
        event({
          kind: 'secret_used',
          usage: { ...usage, delivery: 'http', targetHost: 'api.stripe.com' },
        }),
      ),
    ).toThrow(/placeholders/);
    expect(
      secretAuditEventInputSchema.parse(
        event({ kind: 'secret_used', usage: { ...usage, delivery: 'dev-server' } }),
      ).usage,
    ).toStrictEqual({ ...usage, delivery: 'dev-server' });
    // A placeholder for a reference the use never named, or two entries for one, would
    // let a plaintext release read as a placeholder delivery.
    for (const placeholders of [
      [{ reference: 'OTHER', destinations: ['api.stripe.com'] }],
      [
        { reference: 'API_KEY', destinations: ['api.stripe.com'] },
        { reference: 'API_KEY', destinations: ['a.example.com'] },
      ],
      [{ reference: 'API_KEY', destinations: ['api.stripe.com', 'api.stripe.com'] }],
    ]) {
      expect(() =>
        secretAuditEventInputSchema.parse(
          event({ kind: 'secret_used', usage: { ...usage, placeholders } }),
        ),
      ).toThrow();
    }
  });

  it('records a destination change for built-in and Doppler secrets', () => {
    for (const change of [
      {
        action: 'destination_added',
        reference: 'API_KEY',
        secretId: 'sec_1',
        destination: '*.api.mailchimp.com',
      },
      {
        action: 'destination_removed',
        reference: 'portal/prd/API_KEY',
        destination: 'a.example.com',
      },
    ]) {
      expect(
        secretAuditEventInputSchema.parse(event({ kind: 'secret_changed', change })).change,
      ).toStrictEqual(change);
    }
    expect(() =>
      secretAuditEventInputSchema.parse(
        event({
          kind: 'secret_changed',
          change: { action: 'destination_added', reference: 'API_KEY', destination: '*.com' },
        }),
      ),
    ).toThrow();
  });
});
