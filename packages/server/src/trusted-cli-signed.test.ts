import { SafeApprovalRefusedError } from '@verity/vault';
import type { DeviceSignedApproval } from '@verity/secret-contracts';
import { describe, expect, it, vi } from 'vitest';

import { referencedSnapshot } from './brokered-http-tool.js';
import type { SecretPlaceholderSafe, SignedCliRelease } from './secret-access.js';
import { createLocalSecretAccess } from './secret-access.js';
import { createSecretPlaceholderLeases } from './secret-placeholder-leases.js';
import { createTrustedCliPlaceholders } from './trusted-cli-placeholders.js';
import { createTrustedCliTool } from './trusted-cli-tool.js';

// A command a registered device signed for (ADR 0038) gets every secret from one signed
// release: the Safe checks the statement against exactly the deliveries the Server sends,
// so a placeholder issued or a value released outside it would bypass that check.

const BINDINGS = [
  {
    id: 'default',
    connectionId: 'conn',
    isDefault: true,
    dopplerProject: 'acme',
    dopplerConfig: 'prod',
  },
];
const PLACEHOLDER = `verity-ph-${'p'.repeat(43)}`;
const approval = { statement: { kind: 'cli' }, signature: 'A' } as unknown as DeviceSignedApproval;
const secrets = [
  { secretAlias: 'STRIPE_KEY', env: 'STRIPE_KEY' },
  { secretAlias: 'DB_PASSWORD', env: 'PGPASSWORD' },
];

function setup(options: { releaseCli?: SignedCliRelease | null } = {}) {
  const destinations: Record<string, string[]> = { STRIPE_KEY: ['api.stripe.com'] };
  const released: string[] = [];
  const safe = {
    issue: vi.fn<SecretPlaceholderSafe['issue']>(),
    renew: vi.fn<SecretPlaceholderSafe['renew']>(),
    revoke: vi.fn<SecretPlaceholderSafe['revoke']>(async () => undefined),
    assertAvailable: vi.fn(async () => undefined),
  };
  const releaseCli = vi.fn<SignedCliRelease>(async ({ deliveries }) =>
    deliveries.map((delivery) =>
      delivery.delivery === 'placeholder'
        ? { delivery: 'placeholder' as const, placeholder: PLACEHOLDER }
        : { delivery: 'plaintext' as const, value: Buffer.from('db-secret').toString('base64') },
    ),
  );
  const policy = {
    destinationsOf: async (_sources: unknown, references: readonly string[]) =>
      new Map(references.map((reference) => [reference, destinations[reference] ?? []])),
  };
  const local = createLocalSecretAccess(async ({ secretName }) => {
    released.push(secretName);
    return Buffer.from(`value-of-${secretName}`);
  });
  const tool = createTrustedCliTool({
    getProjectBindings: async () => BINDINGS,
    consumeApproval: async () => true,
    secretAccess:
      options.releaseCli === null
        ? local
        : { ...local, releaseCli: options.releaseCli ?? releaseCli },
    destinations: policy,
    placeholders: createTrustedCliPlaceholders({
      destinations: policy,
      safe,
      leases: createSecretPlaceholderLeases({ safe }),
      sandboxSupportsPlaceholders: async () => true,
      peerFingerprint: async () => 'a'.repeat(64),
    }),
  });
  const execute = vi.fn(async () => ({ exitCode: 0, stdout: 'ok', stderr: '' }));
  const run = (deviceApproval: DeviceSignedApproval | null = approval) =>
    tool(
      'project-1',
      'session-1',
      'turn-1',
      {
        id: 'call-1',
        name: 'verity_secret_run',
        input: { secrets, command: ['/usr/bin/stripe', 'charges'] },
        approvedBinding: referencedSnapshot(
          BINDINGS,
          secrets.map((entry) => entry.secretAlias),
          ['DB_PASSWORD'],
        ),
        ...(deviceApproval === null ? {} : { deviceApproval }),
      },
      execute,
    );
  return { released, safe, releaseCli, execute, run };
}

describe('a signed trusted CLI run', () => {
  it('takes every secret from one signed release, in request order', async () => {
    const { run, releaseCli, released, safe, execute } = setup();
    await run();
    expect(releaseCli).toHaveBeenCalledTimes(1);
    const [input] = releaseCli.mock.calls[0]!;
    expect(input.approval).toBe(approval);
    expect(input.deliveries).toEqual([
      {
        reference: 'STRIPE_KEY',
        delivery: 'placeholder',
        placeholder: expect.objectContaining({
          purpose: 'cli',
          projectId: 'project-1',
          destinations: ['api.stripe.com'],
        }),
      },
      { reference: 'DB_PASSWORD', delivery: 'plaintext' },
    ]);
    // Nothing reached the Safe outside the signed release.
    expect(safe.issue).not.toHaveBeenCalled();
    expect(released).toEqual([]);
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        egressProxy: true,
        secrets: [
          expect.objectContaining({ env: 'STRIPE_KEY', secret: PLACEHOLDER }),
          expect.objectContaining({ env: 'PGPASSWORD', secret: 'db-secret' }),
        ],
      }),
      undefined,
    );
    // The placeholder the Safe issued ends with the run.
    expect(safe.revoke).toHaveBeenCalledWith(expect.objectContaining({ placeholder: PLACEHOLDER }));
  });

  it('runs nothing when the Safe refuses the statement', async () => {
    const refusing = vi.fn<SignedCliRelease>(async () => {
      throw new SafeApprovalRefusedError('malformed');
    });
    const { run, execute, released } = setup({ releaseCli: refusing });
    await expect(run()).rejects.toThrow(
      /refused the device approval for this command \(malformed\)/u,
    );
    expect(execute).not.toHaveBeenCalled();
    expect(released).toEqual([]);
  });

  it('refuses a signed run on a server that cannot release one', async () => {
    const { run, execute, released } = setup({ releaseCli: null });
    await expect(run()).rejects.toThrow(/cannot run commands with protected secrets/u);
    expect(execute).not.toHaveBeenCalled();
    expect(released).toEqual([]);
  });

  it('leaves an unsigned run to the release it always had', async () => {
    const { run, releaseCli, released, safe } = setup();
    safe.issue.mockResolvedValue({ placeholder: PLACEHOLDER, expiresAt: '2026-12-12T12:00:00Z' });
    await run(null);
    expect(releaseCli).not.toHaveBeenCalled();
    expect(safe.issue).toHaveBeenCalledTimes(1);
    expect(released).toEqual(['DB_PASSWORD']);
  });
});
