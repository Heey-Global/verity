import { SECRET_PLACEHOLDER_MAX_TTL_SECONDS } from '@verity/secret-contracts';
import {
  SecretPlaceholderRefusedError,
  SecretSafeOutdatedError,
  SecretSafeUnavailableError,
} from '@verity/vault';
import { describe, expect, it, vi } from 'vitest';

import type { RecordSecretUse, SecretPlaceholderSafe } from './secret-access.js';
import { createLocalSecretAccess } from './secret-access.js';
import { createSecretPlaceholderLeases } from './secret-placeholder-leases.js';
import {
  createTrustedCliPlaceholders,
  SecretPlaceholderUnavailableError,
} from './trusted-cli-placeholders.js';
import { createTrustedCliTool } from './trusted-cli-tool.js';

const BINDINGS = [
  {
    id: 'default',
    connectionId: 'conn',
    isDefault: true,
    dopplerProject: 'acme',
    dopplerConfig: 'prod',
  },
];
const FINGERPRINT = 'a'.repeat(64);
type Execute = (input: unknown) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
const placeholderFor = (reference: string) =>
  `verity-ph-${reference
    .replace(/[^A-Za-z0-9]/gu, '')
    .padEnd(43, 'x')
    .slice(0, 43)}`;

function setup(
  options: {
    destinations?: Record<string, string[]>;
    sandbox?: boolean | Error;
    safeFailure?: Error;
    fingerprint?: string | undefined;
    issue?: SecretPlaceholderSafe['issue'];
  } = {},
) {
  const destinations: Record<string, string[]> = {
    STRIPE_KEY: ['api.stripe.com'],
    ...options.destinations,
  };
  const released: string[] = [];
  const recordUse = vi.fn<RecordSecretUse>(async () => undefined);
  const safe = {
    issue: vi.fn<SecretPlaceholderSafe['issue']>(
      options.issue ??
        (async (_bindings, { reference }) => ({
          placeholder: placeholderFor(reference),
          expiresAt: '2026-12-09T12:15:00.000Z',
        })),
    ),
    renew: vi.fn<SecretPlaceholderSafe['renew']>(),
    revoke: vi.fn<SecretPlaceholderSafe['revoke']>(async () => undefined),
    assertAvailable: vi.fn(async () => {
      if (options.safeFailure !== undefined) throw options.safeFailure;
    }),
  };
  const policy = {
    destinationsOf: vi.fn(async (_sources: unknown, references: readonly string[]) => {
      return new Map(references.map((reference) => [reference, destinations[reference] ?? []]));
    }),
  };
  const tool = createTrustedCliTool({
    getProjectBindings: async () => BINDINGS,
    consumeApproval: async () => true,
    secretAccess: createLocalSecretAccess(async ({ secretName }) => {
      released.push(secretName);
      return Buffer.from(`value-of-${secretName}`);
    }, recordUse),
    destinations: policy,
    placeholders: createTrustedCliPlaceholders({
      destinations: policy,
      safe,
      leases: createSecretPlaceholderLeases({ safe }),
      sandboxSupportsPlaceholders: async () => {
        if (options.sandbox instanceof Error) throw options.sandbox;
        return options.sandbox ?? true;
      },
      peerFingerprint: async () => ('fingerprint' in options ? options.fingerprint : FINGERPRINT),
    }),
  });
  const run = (
    secrets: { secretAlias: string; env: string; injection?: 'env' | 'file' }[],
    execute: (
      input: unknown,
    ) => Promise<{ exitCode: number; stdout: string; stderr: string }> = vi.fn(async () => ({
      exitCode: 0,
      stdout: 'ok',
      stderr: '',
    })),
  ) =>
    tool(
      'project-1',
      'session-1',
      'turn-1',
      {
        id: 'call-1',
        name: 'verity_secret_run',
        input: { secrets, command: ['/usr/bin/curl', 'https://api.stripe.com/v1/charges'] },
      },
      execute,
    );
  return { run, safe, released, recordUse, policy };
}

describe('trusted CLI placeholder delivery (ADR 0036)', () => {
  it('delivers a secret with destinations as a placeholder behind the egress proxy', async () => {
    const { run, safe, released, recordUse } = setup();
    const execute = vi.fn<Execute>(async () => {
      // Still live while the command runs.
      expect(safe.revoke).not.toHaveBeenCalled();
      return { exitCode: 0, stdout: 'ok', stderr: '' };
    });

    await run(
      [
        { secretAlias: 'STRIPE_KEY', env: 'STRIPE_KEY' },
        { secretAlias: 'OTHER', env: 'OTHER' },
      ],
      execute,
    );

    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        egressProxy: true,
        secrets: [
          { secretAlias: 'STRIPE_KEY', env: 'STRIPE_KEY', secret: placeholderFor('STRIPE_KEY') },
          { secretAlias: 'OTHER', env: 'OTHER', secret: 'value-of-OTHER' },
        ],
      }),
      undefined,
    );
    // The secret with destinations never left the Safe; the other one did, as before.
    expect(released).toEqual(['OTHER']);
    expect(safe.issue).toHaveBeenCalledWith(BINDINGS, {
      reference: 'STRIPE_KEY',
      person: { sessionId: 'session-1', turnId: 'turn-1' },
      request: {
        purpose: 'cli',
        projectId: 'project-1',
        peerFingerprint: FINGERPRINT,
        destinations: ['api.stripe.com'],
        ttlSeconds: SECRET_PLACEHOLDER_MAX_TTL_SECONDS,
      },
    });
    expect(recordUse).toHaveBeenCalledWith(
      expect.objectContaining({
        references: ['STRIPE_KEY', 'OTHER'],
        delivery: 'cli',
        placeholders: [{ reference: 'STRIPE_KEY', destinations: ['api.stripe.com'] }],
      }),
    );
    expect(safe.revoke).toHaveBeenCalledExactlyOnceWith({
      placeholder: placeholderFor('STRIPE_KEY'),
    });
  });

  it('writes the placeholder, not the value, into a file secret', async () => {
    const { run } = setup();
    const execute = vi.fn<Execute>(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
    await run([{ secretAlias: 'STRIPE_KEY', env: 'STRIPE_KEY', injection: 'file' }], execute);
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        secrets: [
          {
            secretAlias: 'STRIPE_KEY',
            env: 'STRIPE_KEY',
            injection: 'file',
            secret: Buffer.from(placeholderFor('STRIPE_KEY')).toString('base64'),
            encoding: 'base64',
          },
        ],
      }),
      undefined,
    );
  });

  it('issues one placeholder for a reference named twice', async () => {
    const { run, safe } = setup();
    await run([
      { secretAlias: 'STRIPE_KEY', env: 'STRIPE_KEY' },
      { secretAlias: 'STRIPE_KEY', env: 'STRIPE_FILE', injection: 'file' },
    ]);
    expect(safe.issue).toHaveBeenCalledOnce();
    expect(safe.revoke).toHaveBeenCalledOnce();
  });

  it('leaves a run without destinations exactly as it was', async () => {
    const { run, safe, recordUse } = setup({ destinations: { STRIPE_KEY: [] } });
    const execute = vi.fn<Execute>(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
    await run([{ secretAlias: 'STRIPE_KEY', env: 'STRIPE_KEY' }], execute);
    expect(execute.mock.calls[0]?.[0]).not.toHaveProperty('egressProxy');
    expect(recordUse.mock.calls[0]?.[0]).not.toHaveProperty('placeholders');
    expect(safe.assertAvailable).not.toHaveBeenCalled();
    expect(safe.issue).not.toHaveBeenCalled();
  });

  // Each refusal must stop the run before any value is released: a fallback to plaintext
  // here is the silent failure ADR 0036 rules out.
  it.each([
    [
      'an outdated Safe',
      { safeFailure: new SecretSafeOutdatedError('placeholder') },
      /Secret Safe service cannot issue placeholders; update/u,
    ],
    [
      'an unreachable Safe',
      { safeFailure: new SecretSafeUnavailableError() },
      /Secret Safe service is unreachable/u,
    ],
    ['an outdated Sandbox', { sandbox: false }, /Sandbox cannot run commands with placeholders/u],
    [
      'an unreachable supervisor',
      { sandbox: new Error('ENOENT') },
      /Sandbox cannot run commands with placeholders/u,
    ],
    ['no egress identity', { fingerprint: undefined }, /no egress identity/u],
    [
      'a Safe that refuses the placeholder',
      {
        issue: async () => {
          throw new SecretPlaceholderRefusedError();
        },
      },
      /refused to issue one/u,
    ],
    [
      'a Safe that goes away between the check and issuing',
      {
        issue: async () => {
          throw new SecretSafeUnavailableError();
        },
      },
      /Secret Safe service is unreachable/u,
    ],
  ])('refuses without plaintext for %s', async (_label, options, message) => {
    const { run, released, recordUse } = setup(options);
    const execute = vi.fn<Execute>(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
    const failure = await run(
      [
        { secretAlias: 'OTHER', env: 'OTHER' },
        { secretAlias: 'STRIPE_KEY', env: 'STRIPE_KEY' },
      ],
      execute,
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SecretPlaceholderUnavailableError);
    expect((failure as Error).message).toMatch(message);
    expect((failure as Error).message).toContain('STRIPE_KEY');
    expect(released).toEqual([]);
    expect(execute).not.toHaveBeenCalled();
    expect(recordUse).not.toHaveBeenCalled();
  });

  it('refuses rather than release a secret whose stored destinations no longer parse', async () => {
    const { run, released, safe } = setup({ destinations: { STRIPE_KEY: ['*.com'] } });
    await expect(run([{ secretAlias: 'STRIPE_KEY', env: 'STRIPE_KEY' }])).rejects.toThrow(
      /stored destinations are not valid/u,
    );
    expect(released).toEqual([]);
    expect(safe.issue).not.toHaveBeenCalled();
  });

  it('revokes the placeholders already issued when a later one fails', async () => {
    const { run, safe } = setup({
      destinations: { SECOND: ['api.example.com'] },
      issue: async (_bindings, { reference }) => {
        if (reference === 'SECOND') throw new SecretPlaceholderRefusedError();
        return { placeholder: placeholderFor(reference), expiresAt: '2026-12-09T12:15:00.000Z' };
      },
    });
    await expect(
      run([
        { secretAlias: 'STRIPE_KEY', env: 'STRIPE_KEY' },
        { secretAlias: 'SECOND', env: 'SECOND' },
      ]),
    ).rejects.toBeInstanceOf(SecretPlaceholderUnavailableError);
    expect(safe.revoke).toHaveBeenCalledExactlyOnceWith({
      placeholder: placeholderFor('STRIPE_KEY'),
    });
  });

  it('revokes the placeholder when the command fails', async () => {
    const { run, safe } = setup();
    await expect(
      run([{ secretAlias: 'STRIPE_KEY', env: 'STRIPE_KEY' }], async () => {
        throw new Error('dispatch failed');
      }),
    ).rejects.toThrow('dispatch failed');
    expect(safe.revoke).toHaveBeenCalledOnce();
  });
});
