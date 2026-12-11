import { describe, expect, it } from 'vitest';
import {
  DEVICE_APPROVAL_MAX_SECONDS,
  approvalDeviceEnrollmentSchema,
  deviceApprovalIdSchema,
  deviceApprovalRequestPreimage,
  deviceApprovalSigningText,
  deviceApprovalStatementSchema,
  deviceLabelSchema,
  devicePublicKeySchema,
  deviceSignatureSchema,
  emergencyStopStateSchema,
  type DeviceApprovalStatement,
} from './index.js';

/**
 * The fixed vector of `test-vectors/device-approval-v1.json`, restated here because this
 * package has no file access. `packages/vault` checks the signature over the same text:
 * if the encoding changes, approvals an app of an earlier release signs are refused.
 */
const VECTOR = {
  publicKey:
    'BDycC-Md16yhl-yFA6-ohSeeU5VSMRm6Boi8WI0yiHDVPh7ZLlTwsKgZXyID0zamZ_mv_FQKU7HSkFWo9fdt4vY',
  keyId: '76273516a125541e9f8f48cdaa5b632f80db8b0c92cb43fa56e1efc408dc3cbd',
  signature:
    'E8bZyK1-Hau8mOqvRroFOf-VWv-x3REQW196BqEQXFSDwMh-W0k44xYpkUb-qLPk5r2NhHA0_Lq0f2vGwIsTDQ',
  text:
    'verity-device-approval-v1\n' +
    '{"approvalId":"AAECAwQFBgcICQoLDA0ODw",' +
    '"deviceKeyId":"76273516a125541e9f8f48cdaa5b632f80db8b0c92cb43fa56e1efc408dc3cbd",' +
    '"expiresAt":"2026-12-09T14:35:00Z","host":"events.example.com",' +
    '"issuedAt":"2026-12-09T14:30:00Z","kind":"http","projectId":"shop",' +
    `"requestSha256":"fda2a6ec495795c732768f11ab32b694d3efd967b47c0f5e7d7d7c895503e009","safe":"${'a'.repeat(64)}",` +
    '"secrets":[{"alias":"ATTENDEE_API_KEY","ownerProjectId":"shop","secretId":"sec_1","valueSha256":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc","version":2}],"v":1}',
};

const commonFields = () => ({
  v: 1 as const,
  safe: 'a'.repeat(64),
  approvalId: 'AAECAwQFBgcICQoLDA0ODw',
  deviceKeyId: VECTOR.keyId,
  issuedAt: '2026-12-09T14:30:00Z',
  expiresAt: '2026-12-09T14:35:00Z',
});

/** Field order differs from the canonical order on purpose. */
const httpStatement = (): Extract<DeviceApprovalStatement, { kind: 'http' }> => ({
  ...commonFields(),
  kind: 'http',
  projectId: 'shop',
  secrets: [
    {
      alias: 'ATTENDEE_API_KEY',
      ownerProjectId: 'shop',
      valueSha256: 'c'.repeat(64),
      secretId: 'sec_1',
      version: 2,
    },
  ],
  requestSha256: 'fda2a6ec495795c732768f11ab32b694d3efd967b47c0f5e7d7d7c895503e009',
  host: 'events.example.com',
});

describe('device approval encoding (ADR 0038)', () => {
  it('produces the recorded bytes: canonical key order, no whitespace, after the domain', () => {
    expect(deviceApprovalSigningText(httpStatement())).toBe(VECTOR.text);
  });

  it('refuses to encode a statement the schema refuses', () => {
    // Signing unchecked input would let a non-ASCII or unknown field reach the signed bytes,
    // and the Safe would encode it differently from the app.
    expect(() =>
      deviceApprovalSigningText({
        ...httpStatement(),
        extra: 1,
      } as unknown as DeviceApprovalStatement),
    ).toThrow();
    expect(() => deviceApprovalSigningText({ ...httpStatement(), projectId: 'shöp' })).toThrow();
  });

  it('sorts nested keys and keeps list order for a command', () => {
    // `delivery` sorts before `secretId`; an encoder that sorted only the top level would
    // sign different bytes from the Safe for every command approval.
    const { host: _host, ...rest } = httpStatement();
    void _host;
    const statement: DeviceApprovalStatement = {
      ...rest,
      kind: 'cli',
      expiresAt: '2026-12-09T15:30:00Z',
      secrets: [
        {
          alias: 'KEY_ONE',
          ownerProjectId: 'shop',
          valueSha256: 'c'.repeat(64),
          secretId: 'sec_1',
          version: 2,
          delivery: 'placeholder',
          env: 'KEY_ONE',
          destinations: ['api.example.com'],
        },
        {
          alias: 'KEY_TWO',
          ownerProjectId: 'shop',
          valueSha256: 'c'.repeat(64),
          secretId: 'sec_2',
          version: 1,
          delivery: 'plaintext',
          env: 'KEY_TWO',
        },
      ],
    };
    expect(deviceApprovalSigningText(statement)).toBe(
      'verity-device-approval-v1\n' +
        '{"approvalId":"AAECAwQFBgcICQoLDA0ODw",' +
        `"deviceKeyId":"${VECTOR.keyId}",` +
        '"expiresAt":"2026-12-09T15:30:00Z","issuedAt":"2026-12-09T14:30:00Z","kind":"cli",' +
        `"projectId":"shop","requestSha256":"fda2a6ec495795c732768f11ab32b694d3efd967b47c0f5e7d7d7c895503e009","safe":"${'a'.repeat(64)}",` +
        '"secrets":[{"alias":"KEY_ONE","delivery":"placeholder","destinations":["api.example.com"],"env":"KEY_ONE","ownerProjectId":"shop","secretId":"sec_1","valueSha256":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc","version":2},' +
        '{"alias":"KEY_TWO","delivery":"plaintext","env":"KEY_TWO","ownerProjectId":"shop","secretId":"sec_2","valueSha256":"cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc","version":1}],"v":1}',
    );
  });

  it('digests the request as its tool parses it, per kind', () => {
    // The app hashes what its card shows and the Safe what it executes. Without parsing,
    // a default the Safe fills in, such as the method, would make every digest differ.
    const request = {
      url: 'https://events.example.com/v1/attendees',
      secretAlias: 'ATTENDEE_API_KEY',
      auth: { kind: 'static' as const, header: 'Authorization', scheme: 'Bearer' as const },
    };
    const preimage = deviceApprovalRequestPreimage('http', request);
    expect(preimage).toBe(
      'verity-device-approval-request-v1\nhttp\n' +
        '{"auth":{"header":"Authorization","kind":"static","scheme":"Bearer"},"method":"GET",' +
        '"secretAlias":"ATTENDEE_API_KEY","url":"https://events.example.com/v1/attendees"}',
    );
    expect(deviceApprovalRequestPreimage('http', { ...request, method: 'GET' })).toBe(preimage);
    expect(() =>
      deviceApprovalRequestPreimage('http', { ...request, extra: 1 } as typeof request),
    ).toThrow();
    const command = {
      command: ['/usr/bin/curl', '-sS', 'https://events.example.com/v1'],
      secrets: [{ secretAlias: 'ATTENDEE_API_KEY', env: 'ATTENDEE_API_KEY' }],
    };
    expect(deviceApprovalRequestPreimage('cli', command)).toMatch(
      /^verity-device-approval-request-v1\ncli\n\{"command":/u,
    );
    expect(() =>
      deviceApprovalRequestPreimage('cli', request as unknown as typeof command),
    ).toThrow();
    expect(() => deviceApprovalRequestPreimage('toString' as 'cli', command)).toThrow();
  });
  it('binds a managed dev server start to its catalog entry, command, workdir, and bindings', () => {
    const start = {
      serverId: 'shop-preview',
      command: 'npm run dev',
      workdir: 'apps/shop',
      secretBindings: [{ secretAlias: 'API_TOKEN', env: 'TOKEN', delivery: 'plaintext' as const }],
    };
    const signed = deviceApprovalRequestPreimage('dev-server', start);
    expect(signed).toBe(
      'verity-device-approval-request-v1\ndev-server\n' +
        '{"command":"npm run dev","secretBindings":[{"delivery":"plaintext","env":"TOKEN","secretAlias":"API_TOKEN"}],' +
        '"serverId":"shop-preview","workdir":"apps/shop"}',
    );
    for (const change of [
      { serverId: 'other-preview' },
      { command: 'npm run preview' },
      { workdir: '.' },
      {
        secretBindings: [
          { secretAlias: 'API_TOKEN', env: 'OTHER_TOKEN', delivery: 'plaintext' as const },
        ],
      },
    ]) {
      expect(deviceApprovalRequestPreimage('dev-server', { ...start, ...change })).not.toBe(signed);
    }
    const twoBindings = [
      ...start.secretBindings,
      { secretAlias: 'OTHER_SECRET', env: 'ANOTHER_TOKEN', delivery: 'plaintext' as const },
    ];
    expect(
      deviceApprovalRequestPreimage('dev-server', { ...start, secretBindings: twoBindings }),
    ).toBe(
      deviceApprovalRequestPreimage('dev-server', {
        ...start,
        secretBindings: [...twoBindings].reverse(),
      }),
    );
    const requestWithAlias = (secretAlias: string) => ({
      ...start,
      secretBindings: [{ secretAlias, env: 'TOKEN', delivery: 'plaintext' as const }],
    });
    expect(
      deviceApprovalRequestPreimage('dev-server', requestWithAlias('A'.repeat(128))),
    ).toContain('A'.repeat(128));
    expect(() =>
      deviceApprovalRequestPreimage('dev-server', requestWithAlias('A'.repeat(129))),
    ).toThrow();
    const defaultProject = 'p'.repeat(80);
    expect(
      deviceApprovalRequestPreimage('dev-server', {
        ...start,
        secretBindings: [
          {
            secretAlias: 'API_TOKEN',
            env: 'TOKEN',
            delivery: 'plaintext',
            doppler: { project: defaultProject, config: 'production', name: 'API_TOKEN' },
          },
        ],
      }),
    ).toContain(defaultProject);
    for (const env of ['PORT', 'VERITY_TOKEN', 'DOPPLER_TOKEN', 'BASH_ENV']) {
      expect(() =>
        deviceApprovalRequestPreimage('dev-server', {
          ...start,
          secretBindings: [{ secretAlias: 'API_TOKEN', env, delivery: 'plaintext' }],
        }),
      ).toThrow();
    }
    expect(() =>
      deviceApprovalRequestPreimage('dev-server', { ...start, workdir: '../shop' }),
    ).toThrow();
    expect(() =>
      deviceApprovalRequestPreimage('dev-server', {
        ...start,
        secretBindings: [...start.secretBindings, ...start.secretBindings],
      }),
    ).toThrow();
  });
});

describe('device approval statements (ADR 0038)', () => {
  it('keeps the validity ADR 0038 promises on the card', () => {
    // The bounds test reads this table, so it cannot notice a changed entry itself. These
    // are the durations people are told: a longer one keeps an approval usable for longer.
    expect(DEVICE_APPROVAL_MAX_SECONDS).toEqual({
      http: 300,
      cli: 3600,
      'dev-server': 43200,
      value: 300,
      protection: 300,
      resume: 300,
      'device-enroll': 300,
      'device-add': 300,
      'device-remove': 300,
    });
  });

  it('bounds each kind by its longest validity', () => {
    // A longer window would keep a stolen approval usable beyond what the card promised.
    const at = (seconds: number) => new Date(Date.UTC(2026, 11, 9, 14) + seconds * 1000);
    const iso = (date: Date) => date.toISOString().replace('.000', '');
    const { host: _host, ...withoutHost } = { ...httpStatement(), kind: 'http' as const };
    void _host;
    const base = { ...withoutHost, issuedAt: iso(at(0)) };
    const fiveMinute = (seconds: number) => ({
      ...commonFields(),
      issuedAt: iso(at(0)),
      expiresAt: iso(at(seconds)),
    });
    for (const [kind, extra] of [
      ['http', { host: 'events.example.com' }],
      [
        'cli',
        {
          secrets: [
            {
              alias: 'KEY_ONE',
              ownerProjectId: 'shop',
              valueSha256: 'c'.repeat(64),
              secretId: 'sec_1',
              version: 2,
              delivery: 'placeholder',
              env: 'KEY_ONE',
              destinations: ['api.example.com'],
            },
          ],
        },
      ],
      [
        'dev-server',
        {
          secrets: [
            {
              alias: 'KEY_ONE',
              ownerProjectId: 'shop',
              valueSha256: 'c'.repeat(64),
              secretId: 'sec_1',
              version: 2,
              delivery: 'plaintext',
              env: 'KEY_TWO',
            },
          ],
        },
      ],
      ['resume', {}],
      ['value', {}],
      ['protection', {}],
      ['device-remove', {}],
      ['device-enroll', {}],
      ['device-add', {}],
    ] as const) {
      const max = DEVICE_APPROVAL_MAX_SECONDS[kind];
      const statement = (seconds: number) =>
        kind === 'value'
          ? {
              ...fiveMinute(seconds),
              kind,
              projectId: 'shop',
              secretId: 'sec_1',
              version: 3,
              bindingSha256: 'c'.repeat(64),
              envelopeSha256: 'd'.repeat(64),
            }
          : kind === 'protection'
            ? {
                ...fiveMinute(seconds),
                kind,
                projectId: 'shop',
                secretId: 'sec_1',
                protection: 'device',
                current: { version: 2, valueSha256: 'c'.repeat(64) },
              }
            : kind === 'device-enroll' || kind === 'device-add'
              ? {
                  ...fiveMinute(seconds),
                  kind,
                  deviceKeyId: kind === 'device-enroll' ? VECTOR.keyId : 'f'.repeat(64),
                  device: {
                    keyId: VECTOR.keyId,
                    publicKey: VECTOR.publicKey,
                    label: 'iPad',
                    personId: 'anna',
                  },
                }
              : kind === 'device-remove'
                ? { ...fiveMinute(seconds), kind, removedKeyId: 'f'.repeat(64) }
                : kind === 'resume'
                  ? {
                      ...commonFields(),
                      issuedAt: iso(at(0)),
                      kind,
                      projectId: 'shop',
                      stopSequence: 1,
                      cause: { kind: 'manual', personId: 'anna' },
                      expiresAt: iso(at(seconds)),
                    }
                  : { ...base, ...extra, kind, expiresAt: iso(at(seconds)) };
      expect(deviceApprovalStatementSchema.safeParse(statement(max)).success, kind).toBe(true);
      expect(deviceApprovalStatementSchema.safeParse(statement(max + 1)).success, kind).toBe(false);
      expect(deviceApprovalStatementSchema.safeParse(statement(0)).success, kind).toBe(false);
    }
  });

  it('accepts each remaining kind with its own fields', () => {
    const base = commonFields();
    for (const statement of [
      {
        ...base,
        kind: 'value',
        projectId: 'shop',
        secretId: 'sec_1',
        version: 3,
        bindingSha256: 'c'.repeat(64),
        envelopeSha256: 'd'.repeat(64),
      },
      {
        ...base,
        kind: 'protection',
        projectId: 'shop',
        secretId: 'sec_1',
        protection: 'canary',
        current: { version: 2, valueSha256: 'c'.repeat(64) },
      },
      {
        ...base,
        kind: 'resume',
        projectId: 'shop',
        stopSequence: 2,
        cause: { kind: 'canary', secretId: 'sec_9' },
      },
      { ...base, kind: 'device-remove', removedKeyId: 'f'.repeat(64) },
    ]) {
      expect(deviceApprovalStatementSchema.safeParse(statement).success, statement.kind).toBe(true);
      // A field of another kind is refused rather than signed along unchecked.
      expect(
        deviceApprovalStatementSchema.safeParse({ ...statement, host: 'events.example.com' })
          .success,
        statement.kind,
      ).toBe(false);
    }
  });

  it('binds a resume to the number and cause of the stop the person saw', () => {
    // Without the number, a resume signed for a manual stop could end a canary stop that
    // began while it was valid; without the cause, the Server could show a canary stop as
    // a manual one and still collect a matching signature.
    const resume = {
      ...commonFields(),
      kind: 'resume',
      projectId: 'shop',
      stopSequence: 2,
      cause: { kind: 'canary', secretId: 'sec_9' },
    };
    expect(deviceApprovalStatementSchema.safeParse(resume).success).toBe(true);
    for (const field of ['stopSequence', 'cause'] as const) {
      const { [field]: _omitted, ...rest } = resume;
      void _omitted;
      expect(deviceApprovalStatementSchema.safeParse(rest).success, field).toBe(false);
    }
    expect(deviceApprovalStatementSchema.safeParse({ ...resume, stopSequence: 0 }).success).toBe(
      false,
    );
  });

  it('refuses statements that would widen what a signature covers', () => {
    const refused: Record<string, unknown>[] = [
      { host: '*.example.com' },
      { host: 'events.example.com:443' },
      {
        secrets: [
          {
            alias: 'ATTENDEE_API_KEY',
            ownerProjectId: 'shop',
            valueSha256: 'c'.repeat(64),
            secretId: 'sec_1',
            version: 2,
          },
          {
            alias: 'ATTENDEE_API_KEY',
            ownerProjectId: 'shop',
            valueSha256: 'c'.repeat(64),
            secretId: 'sec_2',
            version: 3,
          },
        ],
      },
      { secrets: [] },
      {
        secrets: ['sec_1', 'sec_2', 'sec_3', 'sec_4', 'sec_5'].map((secretId) => ({
          alias: secretId,
          ownerProjectId: 'shop',
          valueSha256: 'c'.repeat(64),
          secretId,
          version: 1,
        })),
      },
      {
        secrets: [
          {
            alias: 'KEY_ONE',
            ownerProjectId: 'shop',
            valueSha256: 'c'.repeat(64),
            secretId: 'sec_1',
            version: 2,
            delivery: 'plaintext',
            env: 'KEY_TWO',
          },
        ],
      },
      { v: 2 },
      { approvalId: 'AAECAwQFBgcICQoLDA0ODx' },
    ];
    for (const change of refused) {
      expect(
        deviceApprovalStatementSchema.safeParse({ ...httpStatement(), ...change }).success,
        JSON.stringify(change),
      ).toBe(false);
    }
  });

  it('accepts only exact binary encodings for keys, signatures and IDs', () => {
    // A neighbouring encoding with stray bits decodes to the same bytes and would make two
    // strings for one key, so a registry lookup by string could miss a duplicate.
    expect(devicePublicKeySchema.safeParse(VECTOR.publicKey).success).toBe(true);
    expect(devicePublicKeySchema.safeParse(`${VECTOR.publicKey.slice(0, -1)}h`).success).toBe(
      false,
    );
    expect(devicePublicKeySchema.safeParse(`C${VECTOR.publicKey.slice(1)}`).success).toBe(false);
    // `BQ` is first byte 0x05: the same point under another key ID.
    expect(devicePublicKeySchema.safeParse(`BQ${VECTOR.publicKey.slice(2)}`).success).toBe(false);
    expect(deviceSignatureSchema.safeParse(VECTOR.signature).success).toBe(true);
    expect(deviceSignatureSchema.safeParse(`${VECTOR.signature.slice(0, -1)}x`).success).toBe(
      false,
    );
    expect(deviceApprovalIdSchema.safeParse('AAECAwQFBgcICQoLDA0ODw').success).toBe(true);
    expect(deviceApprovalIdSchema.safeParse('AAECAwQFBgcICQoLDA0ODw=').success).toBe(false);
  });

  it('keeps labels in printable ASCII', () => {
    expect(deviceLabelSchema.safeParse('Anna iPhone 16').success).toBe(true);
    for (const label of ['Anna’s iPhone', ' iPhone', 'iPhone\n', '']) {
      expect(deviceLabelSchema.safeParse(label).success, label).toBe(false);
    }
  });
});

describe('device enrollment (ADR 0038)', () => {
  const device = (keyId: string, publicKey: string) => ({
    keyId,
    publicKey,
    label: 'iPad',
    personId: 'anna',
  });
  const fresh = { keyId: 'f'.repeat(64), publicKey: `B${'A'.repeat(85)}A` };
  const enrollment = {
    statement: {
      ...commonFields(),
      kind: 'device-enroll' as const,
      deviceKeyId: fresh.keyId,
      device: device(fresh.keyId, fresh.publicKey),
    },
    signature: VECTOR.signature,
  };
  const addition = {
    statement: {
      ...enrollment.statement,
      kind: 'device-add' as const,
      deviceKeyId: VECTOR.keyId,
      approvalId: 'AAECAwQFBgcICQoLDA0OEA',
    },
    signature: VECTOR.signature,
  };

  it('accepts a first device alone and a further one with a device-add', () => {
    expect(approvalDeviceEnrollmentSchema.safeParse({ enrollment }).success).toBe(true);
    expect(
      approvalDeviceEnrollmentSchema.safeParse({ enrollment, approval: addition }).success,
    ).toBe(true);
  });

  it('refuses an enrollment that would register a key nobody proved to hold', () => {
    // Signed by another key: no proof of possession.
    expect(
      approvalDeviceEnrollmentSchema.safeParse({
        enrollment: {
          ...enrollment,
          statement: { ...enrollment.statement, deviceKeyId: VECTOR.keyId },
        },
      }).success,
    ).toBe(false);
    // A device-add for a different device or Safe than the one enrolling, or one the new
    // device signed itself, which would let any key admit itself past trust on first use.
    for (const change of [
      { deviceKeyId: fresh.keyId },
      { device: device(VECTOR.keyId, VECTOR.publicKey), deviceKeyId: fresh.keyId },
      { device: { ...addition.statement.device, personId: 'mallory' } },
      { safe: 'e'.repeat(64) },
    ]) {
      expect(
        approvalDeviceEnrollmentSchema.safeParse({
          enrollment,
          approval: { ...addition, statement: { ...addition.statement, ...change } },
        }).success,
        JSON.stringify(change),
      ).toBe(false);
    }
    // A device-add reusing the enrollment's approval ID would leave one ID for two uses.
    expect(
      approvalDeviceEnrollmentSchema.safeParse({
        enrollment,
        approval: {
          ...addition,
          statement: { ...addition.statement, approvalId: enrollment.statement.approvalId },
        },
      }).success,
    ).toBe(false);
    // A device-add in place of the enrollment: no proof that the new key exists.
    expect(approvalDeviceEnrollmentSchema.safeParse({ enrollment: addition }).success).toBe(false);
    // Any other statement in place of the device-add.
    expect(
      approvalDeviceEnrollmentSchema.safeParse({
        enrollment,
        approval: { statement: httpStatement(), signature: VECTOR.signature },
      }).success,
    ).toBe(false);
  });
});

describe('emergency stop (ADR 0038)', () => {
  it('names a cause for every stop', () => {
    expect(
      emergencyStopStateSchema.safeParse({ projectId: 'shop', stopped: false, lastSequence: 0 })
        .success,
    ).toBe(true);
    // Without the last number, a resumed project would count from 1 again, and a withheld
    // resume for an earlier stop could end a new one with the same number and cause.
    expect(emergencyStopStateSchema.safeParse({ projectId: 'shop', stopped: false }).success).toBe(
      false,
    );
    expect(
      emergencyStopStateSchema.safeParse({
        projectId: 'shop',
        stopped: true,
        sequence: 2,
        since: '2026-12-09T14:32:00Z',
        cause: { kind: 'canary', secretId: 'sec_9' },
      }).success,
    ).toBe(true);
    expect(
      emergencyStopStateSchema.safeParse({
        projectId: 'shop',
        stopped: true,
        sequence: 2,
        since: '2026-12-09T14:32:00Z',
      }).success,
    ).toBe(false);
    // A stop without its number could not be told apart from the next one.
    expect(
      emergencyStopStateSchema.safeParse({
        projectId: 'shop',
        stopped: true,
        since: '2026-12-09T14:32:00Z',
        cause: { kind: 'canary', secretId: 'sec_9' },
      }).success,
    ).toBe(false);
  });
});
