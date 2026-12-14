import type { DeviceSignedApproval } from '@verity/secret-contracts';
import { SafeApprovalRefusedError } from '@verity/vault';
import { describe, expect, it, vi } from 'vitest';

import { ManagedDevServerApprovalNeededError } from './managed-dev-server-device-approval.js';
import { NO_DEV_SERVER_PLACEHOLDERS } from './managed-dev-server-placeholders.test-helper.js';
import {
  createManagedDevServerSecretResolver,
  managedDevServerProviderSnapshot,
} from './managed-dev-server-secrets.js';
import { createLocalSecretAccess, type SignedDevServerRelease } from './secret-access.js';
import { NO_SECRET_DESTINATIONS } from './secret-destination-policy.js';

const bindings = [{ secretAlias: 'STRIPE_SECRET_KEY', env: 'STRIPE_KEY' }];
const projectBindings = [
  {
    id: 'default',
    connectionId: 'conn',
    isDefault: true,
    dopplerProject: 'shop',
    dopplerConfig: 'dev',
  },
];
const authority = managedDevServerProviderSnapshot(projectBindings, bindings, [
  { reference: 'STRIPE_SECRET_KEY', delivery: 'plaintext', reason: 'no_destinations' },
]).authority;
const run = { serverId: 'shop-preview', command: 'npm run dev', workdir: 'apps/shop' };
const approval = {
  statement: { approvalId: 'AAECAwQFBgcICQoLDA0ODw' },
} as unknown as DeviceSignedApproval;

function setup(options: {
  forStart?: () => Promise<DeviceSignedApproval | undefined>;
  release?: SignedDevServerRelease;
  /** Placeholder requests under the destinations stored at the start. */
  requests?: ReadonlyMap<string, never>;
  /** The secret's stored destinations, from which the approved delivery follows. */
  destinations?: readonly string[];
}) {
  const resolveSecret = vi.fn(async () => new TextEncoder().encode('unsigned-value'));
  const releaseDevServer = vi.fn<SignedDevServerRelease>(
    options.release ??
      (async () => [
        { delivery: 'plaintext', value: Buffer.from('signed-value').toString('base64') },
      ]),
  );
  const refused = vi.fn(async () => undefined);
  const resolve = createManagedDevServerSecretResolver({
    placeholders: {
      ...NO_DEV_SERVER_PLACEHOLDERS,
      deliverSigned: async (_input, issue) => {
        const issued = await issue(options.requests ?? new Map());
        return { placeholders: new Map(issued), delivered: [], release: () => Promise.resolve() };
      },
    },
    destinations:
      options.destinations === undefined
        ? NO_SECRET_DESTINATIONS
        : {
            destinationsOf: async (_sources, references) =>
              new Map(references.map((reference) => [reference, [...options.destinations!]])),
          },
    getProjectBindings: async () => projectBindings,
    secretAccess: { ...createLocalSecretAccess(resolveSecret), releaseDevServer },
    deviceApproval: { forStart: vi.fn(options.forStart ?? (async () => approval)), refused },
  });
  return {
    start: () =>
      resolve(
        'shop',
        bindings,
        options.destinations === undefined
          ? authority
          : managedDevServerProviderSnapshot(projectBindings, bindings, [
              {
                reference: 'STRIPE_SECRET_KEY',
                delivery: 'placeholder',
                destinations: options.destinations,
              },
            ]).authority,
        'lena',
        'instance-1',
        run,
      ),
    resolveSecret,
    releaseDevServer,
    refused,
  };
}

describe('starting a managed dev server with protected secrets (ADR 0038)', () => {
  it('releases every secret in one signed exchange that names exactly the run', async () => {
    const { start, resolveSecret, releaseDevServer } = setup({});
    await expect(start()).resolves.toEqual([{ env: 'STRIPE_KEY', value: 'signed-value' }]);
    // The unsigned path would hand out the value without the device's statement.
    expect(resolveSecret).not.toHaveBeenCalled();
    expect(releaseDevServer).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: 'shop',
        approval,
        person: { userId: 'lena' },
        request: {
          ...run,
          secretBindings: [
            { secretAlias: 'STRIPE_SECRET_KEY', env: 'STRIPE_KEY', delivery: 'plaintext' },
          ],
        },
        deliveries: [{ reference: 'STRIPE_SECRET_KEY', delivery: 'plaintext' }],
      }),
    );
  });

  it('keeps the unsigned path for a server without protected secrets', async () => {
    const { start, resolveSecret, releaseDevServer } = setup({
      forStart: async () => undefined,
    });
    await expect(start()).resolves.toEqual([{ env: 'STRIPE_KEY', value: 'unsigned-value' }]);
    expect(resolveSecret).toHaveBeenCalledOnce();
    expect(releaseDevServer).not.toHaveBeenCalled();
  });

  it('drops a statement the Safe refuses and asks for a new approval', async () => {
    const { start, refused } = setup({
      release: async () => {
        throw new SafeApprovalRefusedError('replayed');
      },
    });
    // The Safe's reason reaches the server, which says to approve again.
    await expect(start()).rejects.toThrow('refused the approval for this start (replayed)');
    expect(refused).toHaveBeenCalledWith('shop-preview', approval);
  });

  // Within its 12 hours the statement is still good once the Safe has room again.
  it('keeps the statement when the Safe refuses only for now', async () => {
    const { start, refused } = setup({
      release: async () => {
        throw new SafeApprovalRefusedError('busy');
      },
    });
    await expect(start()).rejects.toThrow('could not use the approval right now (busy)');
    expect(refused).not.toHaveBeenCalled();
  });

  // An emergency stop ends with a resume; the approval is still good afterwards.
  it('keeps the statement through an emergency stop', async () => {
    const { start, refused } = setup({
      release: async () => {
        throw new SafeApprovalRefusedError('project-stopped');
      },
    });
    await expect(start()).rejects.toThrow('right now (project-stopped). Try again.');
    expect(refused).not.toHaveBeenCalled();
  });

  // Destinations changed after the approval; the statement still covers what it names.
  it('keeps the statement and leaves the Safe alone when the delivery drifted', async () => {
    const { start, releaseDevServer, refused } = setup({
      requests: new Map([['STRIPE_SECRET_KEY', { destinations: ['api.stripe.com'] } as never]]),
    });
    await expect(start()).rejects.toThrow('Where its secrets go changed');
    expect(releaseDevServer).not.toHaveBeenCalled();
    expect(refused).not.toHaveBeenCalled();
  });

  it('keeps the statement when a placeholder’s destinations changed', async () => {
    const { start, releaseDevServer, refused } = setup({
      destinations: ['api.stripe.com'],
      requests: new Map([['STRIPE_SECRET_KEY', { destinations: ['other.example'] } as never]]),
    });
    await expect(start()).rejects.toThrow('Where its secrets go changed');
    expect(releaseDevServer).not.toHaveBeenCalled();
    expect(refused).not.toHaveBeenCalled();
  });

  // The generic resolver failure says to review the provider, which would not help here.
  it('says why a start needs a new approval', async () => {
    const { start, releaseDevServer } = setup({
      forStart: async () => {
        throw new ManagedDevServerApprovalNeededError('The approval expired. Approve again.');
      },
    });
    await expect(start()).rejects.toThrow('The approval expired. Approve again.');
    expect(releaseDevServer).not.toHaveBeenCalled();
  });
});
