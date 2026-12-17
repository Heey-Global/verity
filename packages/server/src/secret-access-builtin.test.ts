import { beforeEach, describe, expect, it, vi } from 'vitest';

const safe = vi.hoisted(() => ({
  operations: new Set([
    'use-http',
    'release',
    'builtin',
    'secret-protection',
    'protected-delivery',
  ]),
  useSecretHttp: vi.fn(),
  releaseSecretValue: vi.fn(),
  releaseSafeCliSecrets: vi.fn(),
}));
vi.mock('@verity/vault', async (original) => {
  const vault = await original<typeof import('@verity/vault')>();
  return {
    ...vault,
    assertSecretSafeOperation: async (
      _socket: string,
      operation: import('@verity/vault').SecretSafeOperation,
    ) => {
      if (!safe.operations.has(operation)) throw new vault.SecretSafeOutdatedError(operation);
    },
    useSecretHttp: safe.useSecretHttp,
    releaseSecretValue: safe.releaseSecretValue,
    releaseSafeCliSecrets: safe.releaseSafeCliSecrets,
  };
});

import {
  restrictedHttpRequestHash,
  SecretSafeOutdatedError,
  type useSecretHttp,
} from '@verity/vault';

import type { ProjectBuiltinSecret, ProjectDopplerBinding } from './doppler-secret-reference.js';
import { assertBuiltinSnapshotUsage, createBuiltinSecretReader } from './project-secret-sources.js';
import { createSecretAccess, type BuiltinSecretReader } from './secret-access.js';
import { referencedSnapshot } from './brokered-http-tool.js';
import {
  createManagedDevServerSecretResolver,
  managedDevServerDeliverySnapshot,
} from './managed-dev-server-secrets.js';
import { NO_SECRET_DESTINATIONS } from './secret-destination-policy.js';
import { createInMemorySecretAuditLog } from './secret-audit-log.js';
import { NO_DEV_SERVER_PLACEHOLDERS } from './managed-dev-server-placeholders.test-helper.js';

const doppler: ProjectDopplerBinding = {
  id: 'b1',
  connectionId: 'conn-1',
  dopplerProject: 'acme',
  dopplerConfig: 'prd',
  isDefault: true,
};
const builtin: ProjectBuiltinSecret = {
  storage: 'builtin',
  id: 'safe-secret:sec_1',
  secretId: 'sec_1',
  name: 'API_TOKEN',
  version: 3,
  usable: true,
};
const stored = {
  secret: {
    id: 'sec_1',
    projectId: 'p1',
    name: 'API_TOKEN',
    owner: { kind: 'project' as const, projectId: 'p1' },
    version: 3,
    keyId: 'key_1',
    nonce: 'AAAAAAAAAAAAAAAAAAAAAA==',
    ciphertext: 'Y2lwaGVydGV4dA==',
  },
  ownerKey: { keyId: 'key_1', wrapped: 'd3JhcHBlZA==' },
};
const person = { sessionId: 's1', turnId: 't1' };

function setup(readBuiltin: BuiltinSecretReader | undefined = async () => stored) {
  const dopplerToken = vi.fn(async () => Buffer.from('dp.st.token'));
  const audit = createInMemorySecretAuditLog();
  const access = createSecretAccess(
    dopplerToken,
    async () => 'user-1',
    audit,
    '/run/safe.sock',
    readBuiltin,
  );
  return { access, dopplerToken, audit };
}

const request = {
  method: 'GET',
  url: 'https://api.example.com/v1/items',
  secretAlias: 'API_TOKEN',
  auth: { header: 'authorization', scheme: 'Bearer' },
} as const;

beforeEach(() => {
  safe.operations = new Set([
    'use-http',
    'release',
    'builtin',
    'secret-protection',
    'protected-delivery',
    'device-approval',
  ]);
  safe.releaseSafeCliSecrets.mockReset().mockResolvedValue([]);
  safe.useSecretHttp.mockReset().mockResolvedValue({ status: 200, body: null });
  safe.releaseSecretValue.mockReset().mockResolvedValue(Buffer.from('value'));
});

describe('built-in secrets through the Safe (ADR 0035)', () => {
  // The Server holds only ciphertext; a Doppler token decrypted for a built-in secret
  // would be a credential exposed for nothing.
  it('hands the stored ciphertext to the Safe for a web request, never a Doppler token', async () => {
    const { access, dopplerToken } = setup();
    await access.useHttp({
      request,
      projectId: 'p1',
      ...person,
      bindings: [doppler, builtin],
      consumeApproval: async () => true,
    });
    expect(dopplerToken).not.toHaveBeenCalled();
    expect(safe.useSecretHttp).toHaveBeenCalledWith(
      expect.objectContaining({
        secrets: [{ reference: 'API_TOKEN', storage: 'builtin', ...stored }],
        requireProtection: true,
      }),
    );
  });

  it.each([true, false])(
    'honors the built-in HTTP approval decision (%s) only for the approved request',
    async (allowed) => {
      const { access } = setup();
      const consumeApproval = vi
        .fn<(hash: string) => Promise<boolean>>()
        .mockResolvedValue(allowed);
      const hash = restrictedHttpRequestHash(request);
      safe.useSecretHttp.mockImplementationOnce(
        async ({ authorize }: Parameters<typeof useSecretHttp>[0]) => {
          expect(
            await authorize(
              restrictedHttpRequestHash({ ...request, url: 'https://api.example.com/other' }),
            ),
          ).toBe(false);
          expect(consumeApproval).not.toHaveBeenCalled();
          expect(await authorize(hash)).toBe(allowed);
          return { status: 200, body: null };
        },
      );
      await access.useHttp({
        request,
        projectId: 'p1',
        ...person,
        bindings: [builtin],
        consumeApproval,
      });
      expect(consumeApproval).toHaveBeenCalledExactlyOnceWith(hash);
    },
  );

  it('hands the Safe the statement signed on a device, which only the Safe can check', async () => {
    const { access } = setup();
    const deviceApproval = { signature: 'signed' } as never;
    await access.useHttp({
      request,
      projectId: 'p1',
      ...person,
      bindings: [builtin],
      consumeApproval: async () => true,
      deviceApproval,
    });
    expect(safe.useSecretHttp).toHaveBeenCalledWith(
      expect.objectContaining({ approval: deviceApproval }),
    );
  });

  it('releases a built-in value for the trusted CLI and records its version', async () => {
    const { access, dopplerToken, audit } = setup();
    const value = await access.release([doppler, builtin], {
      projectId: 'p1',
      reference: 'API_TOKEN',
      person,
    });
    expect(Buffer.from(value).toString()).toBe('value');
    expect(dopplerToken).not.toHaveBeenCalled();
    expect(safe.releaseSecretValue).toHaveBeenCalledWith(
      expect.objectContaining({
        requireProtection: true,
        source: { storage: 'builtin', ...stored },
      }),
    );

    await access.recordUse?.({
      projectId: 'p1',
      person,
      references: ['API_TOKEN', 'acme/prd/DB_URL'],
      delivery: 'cli',
      sources: [doppler, builtin],
    });
    const [event] = await audit.query({ projectId: 'p1' });
    expect(event?.usage).toEqual({
      references: ['API_TOKEN', 'acme/prd/DB_URL'],
      delivery: 'cli',
      builtinSecrets: [{ reference: 'API_TOKEN', secretId: 'sec_1', version: 3 }],
    });
  });

  // A gateway without its master key cannot open the value. Asking anyway would turn a
  // configuration problem into a confusing refusal from the Safe.
  it.each(['builtin', 'protected-delivery'])(
    'refuses built-in delivery when the gateway lacks %s',
    async (operation) => {
      safe.operations.delete(operation);
      const readBuiltin = vi.fn(async () => stored);
      const { access } = setup(readBuiltin);
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await expect(
        access.release([builtin], { projectId: 'p1', reference: 'API_TOKEN', person }),
      ).rejects.toBeInstanceOf(SecretSafeOutdatedError);
      await expect(
        access.useHttp({
          request,
          projectId: 'p1',
          ...person,
          bindings: [builtin],
          consumeApproval: async () => true,
        }),
      ).rejects.toBeInstanceOf(SecretSafeOutdatedError);
      expect(readBuiltin).not.toHaveBeenCalled();
      expect(safe.releaseSecretValue).not.toHaveBeenCalled();
      error.mockRestore();
    },
  );

  // The Safe matches each delivery to the request entry at the same index by reference;
  // a source without it, or a Doppler token among them, is refused as a whole.
  it('releases a signed command from built-in sources only, in request order', async () => {
    const { access, dopplerToken } = setup();
    const approval = { signature: 'signed' } as never;
    const request = {
      command: ['/usr/bin/example'],
      secrets: [
        { secretAlias: 'API_TOKEN', env: 'A' },
        { secretAlias: 'API_TOKEN', env: 'B' },
      ],
    };
    const placeholder = {
      purpose: 'cli' as const,
      projectId: 'p1',
      peerFingerprint: 'a'.repeat(64),
      destinations: ['api.example.com'],
      ttlSeconds: 900,
    };
    await access.releaseCli({
      projectId: 'p1',
      bindings: [doppler, builtin],
      person,
      request,
      approval,
      deliveries: [
        { reference: 'API_TOKEN', delivery: 'placeholder', placeholder },
        { reference: 'API_TOKEN', delivery: 'plaintext' },
      ],
    });
    const source = { reference: 'API_TOKEN', storage: 'builtin', ...stored };
    expect(safe.releaseSafeCliSecrets).toHaveBeenCalledWith({
      socketPath: '/run/safe.sock',
      projectId: 'p1',
      request,
      approval,
      deliveries: [
        { delivery: 'placeholder', source, placeholder },
        { delivery: 'plaintext', source },
      ],
    });
    await expect(
      access.releaseCli({
        projectId: 'p1',
        bindings: [doppler, builtin],
        person,
        request: { ...request, secrets: [{ secretAlias: 'acme/prd/DB_URL', env: 'A' }] },
        approval,
        deliveries: [{ reference: 'acme/prd/DB_URL', delivery: 'plaintext' }],
      }),
    ).rejects.toThrow(/not stored in Verity, so it cannot share a command/u);
    expect(safe.releaseSafeCliSecrets).toHaveBeenCalledTimes(1);
    expect(dopplerToken).not.toHaveBeenCalled();
  });

  it('refuses a built-in secret when no reader is wired', async () => {
    const local = createSecretAccess(
      async () => Buffer.from('t'),
      async () => null,
      createInMemorySecretAuditLog(),
      '/run/safe.sock',
    );
    await expect(
      local.release([builtin], { projectId: 'p1', reference: 'API_TOKEN', person }),
    ).rejects.toThrow('Secret `API_TOKEN` stored in Verity needs the Secret Safe service.');
  });
});

describe('the check when a built-in secret is read for use', () => {
  type Row = Awaited<
    ReturnType<Parameters<typeof createBuiltinSecretReader>[0]['safeSecrets']['get']>
  >;
  const row = {
    ...stored.secret,
    usage: 'code',
    createdBy: 'user-1',
    updatedBy: 'user-1',
    createdAt: new Date(0),
    updatedAt: new Date(0),
  } as NonNullable<Row>;
  function reader(
    options: {
      row?: Row;
      canCode?: boolean;
      canExecute?: boolean;
      turnUserId?: string | null;
      shared?: boolean;
    } = {},
  ) {
    const hasProjectPermission = vi.fn(
      async (_user: string, _project: string, permission: string) =>
        permission === 'code' ? (options.canCode ?? true) : (options.canExecute ?? true),
    );
    const store = {
      safeSecrets: {
        getAvailable: async () => ('row' in options ? options.row : row),
        ownerKeyById: async () => stored.ownerKey,
      },
      hasProjectPermission,
      // Work without a person is allowed only where the project says so.
      projectSandboxes: { projectDefault: async () => ({ userId: 'user-1' }) },
      projectTeam: {
        listMembers: async () =>
          options.shared === false
            ? [{ userId: 'user-1' }]
            : [{ userId: 'user-1' }, { userId: 'user-2' }],
      },
    } as unknown as Parameters<typeof createBuiltinSecretReader>[0];
    return {
      store,
      read: createBuiltinSecretReader(store, async (who) =>
        'userId' in who
          ? who.userId
          : options.turnUserId === undefined
            ? 'user-1'
            : options.turnUserId,
      ),
      hasProjectPermission,
    };
  }
  const input = { projectId: 'p1', secretId: 'sec_1', name: 'API_TOKEN', version: 3, person };

  it('returns the approved version for a person who can work with code', async () => {
    const { read, hasProjectPermission } = reader();
    await expect(read(input)).resolves.toEqual(stored);
    expect(hasProjectPermission).toHaveBeenCalledWith('user-1', 'p1', 'code');
  });

  it.each([
    ['deleted', { row: undefined }, 'was deleted after approval'],
    ['replaced', { row: { ...row, version: 4 } }, 'changed after approval'],
    [
      'kept for one person',
      { row: { ...row, usage: 'owner' as const } },
      'unavailable to this person',
    ],
    ['used by someone without Code', { canCode: false }, 'unavailable to this person'],
  ])('refuses a secret that was %s', async (_case, options, message) => {
    await expect(reader(options).read(input)).rejects.toThrow(message);
  });

  // Doppler never serves work without a person in a shared project (ADR 0023 §3); a
  // rule that asks for no right must not become the way around that.
  it.each([{ row }, { row: { ...row, usage: 'everyone' as const } }])(
    'refuses work without a person where the project does not allow it (%#)',
    async (options) => {
      const { read } = reader(options);
      await expect(read({ ...input, person: { userId: null } })).rejects.toThrow(
        'needs a person in this shared project',
      );
    },
  );
  const personal = {
    ...row,
    owner: { kind: 'person' as const, personId: 'user-1' },
    usage: 'owner' as const,
  };

  it('requires Code before consent for a request with both Doppler and built-in secrets', async () => {
    const snapshot = referencedSnapshot([doppler, builtin], ['API_TOKEN', 'acme/prd/DB_URL']);
    const everyone = { ...row, usage: 'everyone' as const };
    const executor = reader({ row: everyone, canCode: false });
    await expect(
      assertBuiltinSnapshotUsage(executor.store, 'p1', snapshot, 'user-1'),
    ).rejects.toThrow('needs Code for this mixed-source request');
    const coder = reader({ row: everyone });
    await expect(assertBuiltinSnapshotUsage(coder.store, 'p1', snapshot, 'user-1')).resolves.toBe(
      'code',
    );
  });

  it.each([
    { rule: 'everyone', secret: { ...row, usage: 'everyone' as const }, revoked: 'code' },
    { rule: 'code', secret: row, revoked: 'code' },
    { rule: 'owner', secret: personal, revoked: 'execute' },
  ])(
    'rechecks $rule and Code on mixed restarts before releasing either source',
    async ({ secret, revoked }) => {
      const sources = [doppler, builtin];
      // Doppler comes first so checking built-in rights lazily would leak the first value.
      const bindings = [
        { env: 'DATABASE', secretAlias: 'acme/prd/DB_URL' },
        { env: 'TOKEN', secretAlias: 'API_TOKEN' },
      ];
      const { authority } = await managedDevServerDeliverySnapshot(
        NO_SECRET_DESTINATIONS,
        sources,
        bindings,
      );
      const { store, hasProjectPermission } = reader({ row: secret });
      const release = vi
        .fn<ReturnType<typeof setup>['access']['release']>()
        .mockImplementation(async (_sources, { reference }) => Buffer.from(reference));
      const deliver = vi.fn(NO_DEV_SERVER_PLACEHOLDERS.deliver);
      const launch = createManagedDevServerSecretResolver({
        placeholders: { ...NO_DEV_SERVER_PLACEHOLDERS, deliver },
        destinations: NO_SECRET_DESTINATIONS,
        getProjectBindings: async () => sources,
        secretAccess: { release, recordUse: undefined },
        authorizeBuiltinSnapshot: (projectId, snapshot, caller) =>
          assertBuiltinSnapshotUsage(
            store,
            projectId,
            snapshot,
            'userId' in caller ? caller.userId : null,
          ),
      });
      const restart = () => launch('p1', bindings, authority, 'user-1', 'instance-1');
      await expect(restart()).resolves.toEqual(
        bindings.map(({ env, secretAlias }) => ({ env, value: secretAlias })),
      );
      release.mockClear();
      deliver.mockClear();
      hasProjectPermission.mockImplementation(
        async (_user, _project, permission) => permission !== revoked,
      );
      await expect(restart()).rejects.toThrow('No server was started');
      expect(deliver).not.toHaveBeenCalled();
      expect(release).not.toHaveBeenCalled();
    },
  );

  it('only serves project-owned secrets to personless work in an unshared project', async () => {
    const work = { ...input, person: { userId: null } };
    await expect(reader({ row, shared: false }).read(work)).resolves.toEqual(stored);
    await expect(reader({ row: personal, shared: false }).read(work)).rejects.toThrow(
      'unavailable to this person',
    );
  });

  it.each([
    {
      rule: 'everyone',
      row: { ...row, usage: 'everyone' as const },
      rights: { canCode: false },
      denied: { canExecute: false },
    },
    { rule: 'code', row, rights: {}, denied: { canCode: false } },
    { rule: 'owner', row: personal, rights: { canCode: false }, denied: { turnUserId: 'user-2' } },
  ])('enforces $rule before consent and across web, CLI and dev-server delivery', async (entry) => {
    const snapshot = referencedSnapshot([builtin], ['API_TOKEN']);
    const bindings = [{ env: 'TOKEN', secretAlias: 'API_TOKEN' }];
    const authority = (
      await managedDevServerDeliverySnapshot(NO_SECRET_DESTINATIONS, [builtin], bindings)
    ).authority;
    for (const [rights, userId, allowed] of [
      [entry.rights, 'user-1', true],
      [entry.denied, entry.rule === 'owner' ? 'user-2' : 'user-1', false],
      [{}, null, false],
    ] as const) {
      const { read, store } = reader({ row: entry.row, ...rights, turnUserId: userId });
      const { access } = setup(read);
      const devServer = createManagedDevServerSecretResolver({
        placeholders: NO_DEV_SERVER_PLACEHOLDERS,
        destinations: NO_SECRET_DESTINATIONS,
        getProjectBindings: async () => [builtin],
        secretAccess: access,
      });
      const checks = [
        () => assertBuiltinSnapshotUsage(store, 'p1', snapshot, userId),
        () =>
          access.useHttp({
            request,
            projectId: 'p1',
            ...person,
            bindings: [builtin],
            consumeApproval: async () => true,
          }),
        () => access.release([builtin], { projectId: 'p1', person, reference: 'API_TOKEN' }),
        () => devServer('p1', bindings, authority, userId, 'instance-1'),
      ];
      safe.releaseSecretValue.mockImplementation(async () => Buffer.from('value'));
      for (const check of checks) {
        if (allowed) await check();
        else await expect(check()).rejects.toThrow();
      }
    }
  });
});
