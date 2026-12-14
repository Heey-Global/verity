import { trustedCliRequestSchema } from '@verity/secret-contracts';
import { describe, expect, it, vi } from 'vitest';

import type { BrokeredDopplerBinding } from './brokered-doppler-binding.js';
import { referencedSnapshot } from './brokered-http-tool.js';
import type { SecretPlaceholderSafe } from './secret-access.js';
import { createLocalSecretAccess } from './secret-access.js';
import { createSecretPlaceholderLeases } from './secret-placeholder-leases.js';
import { plaintextReferencesOf, secretRunDelivery } from './secret-run-delivery.js';
import { createTrustedCliPlaceholders } from './trusted-cli-placeholders.js';
import { createTrustedCliTool } from './trusted-cli-tool.js';

// Plaintext only by its own approval (ADR 0036): which secrets a command receives as
// their value is part of what was approved, and nothing else goes out in plaintext.

const BINDINGS = [
  {
    id: 'default',
    connectionId: 'conn',
    isDefault: true,
    dopplerProject: 'acme',
    dopplerConfig: 'prod',
  },
];
type Secret = { secretAlias: string; env: string; plaintext?: true };
const execute = () => vi.fn(async () => ({ exitCode: 0, stdout: 'ok', stderr: '' }));

function setup(initial: Record<string, string[]>) {
  const destinations: Record<string, string[]> = { ...initial };
  const released: string[] = [];
  const safe = {
    issue: vi.fn<SecretPlaceholderSafe['issue']>(async (_bindings, { reference }) => ({
      placeholder: `verity-ph-${reference.padEnd(43, 'x').slice(0, 43)}`,
      expiresAt: '2026-12-09T12:15:00.000Z',
    })),
    renew: vi.fn<SecretPlaceholderSafe['renew']>(),
    revoke: vi.fn<SecretPlaceholderSafe['revoke']>(async () => undefined),
    assertAvailable: vi.fn(async () => undefined),
  };
  const policy = {
    destinationsOf: async (_sources: unknown, references: readonly string[]) =>
      new Map(references.map((reference) => [reference, destinations[reference] ?? []])),
  };
  const tool = createTrustedCliTool({
    requireApprovalBinding: true,
    getProjectBindings: async () => BINDINGS,
    consumeApproval: async () => true,
    secretAccess: createLocalSecretAccess(async ({ secretName }) => {
      released.push(secretName);
      return Buffer.from(`value-of-${secretName}`);
    }),
    destinations: policy,
    placeholders: createTrustedCliPlaceholders({
      destinations: policy,
      safe,
      leases: createSecretPlaceholderLeases({ safe }),
      sandboxSupportsPlaceholders: async () => true,
      peerFingerprint: async () => 'a'.repeat(64),
    }),
  });
  const input = (secrets: Secret[]) => ({ secrets, command: ['/usr/bin/stripe', 'charges'] });
  /** The snapshot the gateway binds the card to, from the destinations at that moment. */
  const approve = async (secrets: Secret[]): Promise<BrokeredDopplerBinding> =>
    referencedSnapshot(
      BINDINGS,
      secrets.map((entry) => entry.secretAlias),
      plaintextReferencesOf(
        await secretRunDelivery(policy, BINDINGS, trustedCliRequestSchema.parse(input(secrets))),
      ),
    );
  const run = (secrets: Secret[], approvedBinding: BrokeredDopplerBinding, run = execute()) =>
    tool(
      'project-1',
      'session-1',
      'turn-1',
      { id: 'call-1', name: 'verity_secret_run', input: input(secrets), approvedBinding },
      run,
    );
  return { destinations, released, safe, approve, run };
}

describe('plaintext approval of a trusted CLI run', () => {
  it('releases a secret without destinations only when its approval names it', async () => {
    const { approve, run, released } = setup({});
    const secrets = [{ secretAlias: 'DB_PASSWORD', env: 'PGPASSWORD' }];
    const approved = await approve(secrets);
    expect(approved.plaintext).toEqual(['DB_PASSWORD']);

    await run(secrets, approved);
    expect(released).toEqual(['DB_PASSWORD']);

    // An approval from before plaintext approvals names no plaintext.
    released.length = 0;
    const older = { bindings: approved.bindings };
    const ran = execute();
    await expect(run(secrets, older, ran)).rejects.toThrow(/approval did not allow that/u);
    expect(released).toEqual([]);
    expect(ran).not.toHaveBeenCalled();
  });

  it('refuses when a destination is removed between approval and run', async () => {
    const { approve, run, released, destinations, safe } = setup({
      STRIPE_KEY: ['api.stripe.com'],
    });
    const secrets = [{ secretAlias: 'STRIPE_KEY', env: 'STRIPE_KEY' }];
    const approved = await approve(secrets);
    expect(approved.plaintext).toBeUndefined();

    destinations.STRIPE_KEY = [];
    const ran = execute();
    await expect(run(secrets, approved, ran)).rejects.toThrow(/approval did not allow that/u);
    expect(released).toEqual([]);
    expect(safe.issue).not.toHaveBeenCalled();
    expect(ran).not.toHaveBeenCalled();
  });

  it('sends a placeholder when a destination is added between approval and run', async () => {
    const { approve, run, released, destinations, safe } = setup({});
    const secrets = [{ secretAlias: 'STRIPE_KEY', env: 'STRIPE_KEY' }];
    const approved = await approve(secrets);
    expect(approved.plaintext).toEqual(['STRIPE_KEY']);

    destinations.STRIPE_KEY = ['api.stripe.com'];
    const ran = execute();
    await run(secrets, approved, ran);
    expect(released).toEqual([]);
    expect(safe.issue).toHaveBeenCalledOnce();
    expect(ran).toHaveBeenCalledWith(expect.objectContaining({ egressProxy: true }), undefined);
  });

  it('releases a secret with destinations in plaintext when the agent asked for it', async () => {
    const { approve, run, released, safe } = setup({ STRIPE_KEY: ['api.stripe.com'] });
    const secrets: Secret[] = [{ secretAlias: 'STRIPE_KEY', env: 'STRIPE_KEY', plaintext: true }];
    const approved = await approve(secrets);
    expect(approved.plaintext).toEqual(['STRIPE_KEY']);

    const ran = execute();
    await run(secrets, approved, ran);
    expect(released).toEqual(['STRIPE_KEY']);
    expect(safe.issue).not.toHaveBeenCalled();
    expect(ran).toHaveBeenCalledWith(
      expect.objectContaining({
        secrets: [{ secretAlias: 'STRIPE_KEY', env: 'STRIPE_KEY', secret: 'value-of-STRIPE_KEY' }],
      }),
      undefined,
    );
    // The same request approved without the plaintext request is another approval.
    const placeholderOnly = await approve([{ secretAlias: 'STRIPE_KEY', env: 'STRIPE_KEY' }]);
    await expect(run(secrets, placeholderOnly)).rejects.toThrow(/approval did not allow that/u);
  });
});
