import { beforeEach, describe, expect, it, vi } from 'vitest';

const safe = vi.hoisted(() => ({
  operations: new Set([
    'release',
    'builtin',
    'secret-protection',
    'protected-delivery',
    'placeholder',
  ]),
  issueSecretPlaceholder: vi.fn(),
  releaseSecretValue: vi.fn(),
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
    issueSecretPlaceholder: safe.issueSecretPlaceholder,
    releaseSecretValue: safe.releaseSecretValue,
  };
});

import { verifySecretAuditChain, type SecretPlaceholderIssue } from '@verity/secret-contracts';
import { SecretSafeOutdatedError } from '@verity/vault';

import type { ProjectBuiltinSecret, ProjectDopplerBinding } from './doppler-secret-reference.js';
import { createSecretAccess } from './secret-access.js';
import { createInMemorySecretAuditLog, secretAuditSha256Hex } from './secret-audit-log.js';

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
const issue: SecretPlaceholderIssue = {
  purpose: 'cli',
  projectId: 'p1',
  peerFingerprint: 'a'.repeat(64),
  destinations: ['api.example.com'],
  ttlSeconds: 900,
};
const issued = { placeholder: `verity-ph-${'a'.repeat(43)}`, expiresAt: '2026-12-09T12:15:00Z' };

function setup(options: { socketPath?: string } = { socketPath: '/run/safe.sock' }) {
  const dopplerToken = vi.fn(async () => Buffer.from('dp.st.token'));
  const readBuiltin = vi.fn(async () => stored);
  const audit = createInMemorySecretAuditLog();
  const access = createSecretAccess(
    dopplerToken,
    async () => 'user-1',
    audit,
    options.socketPath,
    readBuiltin,
  );
  return { access, dopplerToken, readBuiltin, audit };
}

beforeEach(() => {
  safe.operations = new Set([
    'release',
    'builtin',
    'secret-protection',
    'protected-delivery',
    'placeholder',
  ]);
  safe.issueSecretPlaceholder.mockReset().mockResolvedValue(issued);
  safe.releaseSecretValue.mockReset();
});

describe('placeholders through the Safe (ADR 0036)', () => {
  it('sends a built-in secret’s ciphertext with the issue, never a Doppler token', async () => {
    const { access, dopplerToken, readBuiltin } = setup();
    await expect(
      access.placeholders.issue([doppler, builtin], {
        reference: 'API_TOKEN',
        person,
        request: issue,
      }),
    ).resolves.toEqual(issued);
    expect(dopplerToken).not.toHaveBeenCalled();
    // The person's right to use the secret is checked by the same reader as for release.
    expect(readBuiltin).toHaveBeenCalledWith(
      expect.objectContaining({ secretId: 'sec_1', person }),
    );
    expect(safe.issueSecretPlaceholder).toHaveBeenCalledWith({
      socketPath: '/run/safe.sock',
      request: issue,
      source: { storage: 'builtin', ...stored },
      requireProtection: true,
    });
    // The value itself is never released to the Server.
    expect(safe.releaseSecretValue).not.toHaveBeenCalled();
  });

  it('sends a Doppler secret’s source with the person’s token', async () => {
    const { access } = setup();
    await access.placeholders.issue([doppler], { reference: 'DB_URL', person, request: issue });
    expect(safe.issueSecretPlaceholder).toHaveBeenCalledWith(
      expect.objectContaining({
        source: {
          dopplerProject: 'acme',
          dopplerConfig: 'prd',
          secretName: 'DB_URL',
          token: 'dp.st.token',
        },
      }),
    );
  });

  it('fails as an outdated Safe before reading anything when it offers no placeholders', async () => {
    safe.operations.delete('placeholder');
    const { access, dopplerToken, readBuiltin } = setup();
    await expect(access.placeholders.assertAvailable()).rejects.toBeInstanceOf(
      SecretSafeOutdatedError,
    );
    await expect(
      access.placeholders.issue([doppler, builtin], {
        reference: 'API_TOKEN',
        person,
        request: issue,
      }),
    ).rejects.toBeInstanceOf(SecretSafeOutdatedError);
    expect(readBuiltin).not.toHaveBeenCalled();
    expect(dopplerToken).not.toHaveBeenCalled();
  });

  it('blocks built-in placeholders on a gateway without protection and still delivers Doppler', async () => {
    safe.operations.delete('protected-delivery');
    const { access, readBuiltin } = setup();
    await expect(
      access.placeholders.issue([builtin], { reference: 'API_TOKEN', person, request: issue }),
    ).rejects.toBeInstanceOf(SecretSafeOutdatedError);
    expect(readBuiltin).not.toHaveBeenCalled();
    expect(safe.issueSecretPlaceholder).not.toHaveBeenCalled();

    await expect(
      access.placeholders.issue([doppler], { reference: 'DB_URL', person, request: issue }),
    ).resolves.toEqual(issued);
  });

  it('treats a revoke without a Safe as done', async () => {
    const { access } = setup({});
    await expect(
      access.placeholders.revoke({ placeholder: issued.placeholder }),
    ).resolves.toBeUndefined();
  });

  it('records which references went out as placeholders, in a verifiable chain', async () => {
    const { access, audit } = setup();
    await access.recordUse?.({
      projectId: 'p1',
      person,
      references: ['API_TOKEN', 'DB_URL'],
      delivery: 'cli',
      sources: [doppler, builtin],
      placeholders: [{ reference: 'API_TOKEN', destinations: ['api.example.com'] }],
    });
    const events = await audit.query({ projectId: 'p1' });
    expect(events[0]?.usage).toEqual({
      references: ['API_TOKEN', 'DB_URL'],
      delivery: 'cli',
      builtinSecrets: [{ reference: 'API_TOKEN', secretId: 'sec_1', version: 3 }],
      placeholders: [{ reference: 'API_TOKEN', destinations: ['api.example.com'] }],
    });
    expect(verifySecretAuditChain(events, secretAuditSha256Hex).ok).toBe(true);
  });
});
