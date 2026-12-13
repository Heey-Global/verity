import { createHash } from 'node:crypto';
import {
  devServerApprovalSecrets,
  deviceApprovalRequestPreimage,
  type DeviceSignedApproval,
  type SecretProtection,
} from '@verity/secret-contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  ManagedDevServerApprovalNeededError,
  createManagedDevServerDeviceApproval,
  managedDevServerApprovalRequest,
} from './managed-dev-server-device-approval.js';
import { ManagedDevServerError } from './managed-dev-server-error.js';
import type { TripCanaries } from './safe-canary-trip.js';
import { builtinSecretSources } from './project-secret-sources.js';
import {
  MANAGED_DEV_SERVER_APPROVAL,
  secretApprovalCard,
  type SignedSecretApprovalDeps,
} from './signed-secret-approvals.js';

const row = {
  id: 'sec-1',
  projectId: 'shop',
  name: 'STRIPE_SECRET_KEY',
  usage: 'code' as const,
  owner: { kind: 'project' as const, projectId: 'shop' },
  version: 2,
  keyId: 'key-1',
  nonce: 'bm9uY2U',
  ciphertext: 'Y2lwaGVy',
};
const seen = {
  command: 'npm run dev',
  workdir: 'apps/shop',
  secretBindings: [{ secretAlias: 'STRIPE_SECRET_KEY', env: 'STRIPE_SECRET_KEY' }],
};
const delivery = [
  {
    reference: 'STRIPE_SECRET_KEY',
    delivery: 'placeholder' as const,
    destinations: ['api.stripe.com'],
  },
];
const request = managedDevServerApprovalRequest(
  { serverId: 'shop-preview', command: seen.command, workdir: seen.workdir },
  seen.secretBindings,
  delivery,
)!;
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const ISSUED = Date.parse('2026-12-12T10:00:00Z');
const HOUR = 60 * 60 * 1000;

function setup(
  options: { protection?: SecretProtection; now?: number; tripCanaries?: TripCanaries } = {},
) {
  const stored = new Map<string, unknown>();
  const cleared: string[] = [];
  const deps: SignedSecretApprovalDeps = {
    store: {
      safeSecrets: {
        getAvailable: async (_projectId: string, id: string) => (id === row.id ? row : undefined),
      },
    } as unknown as SignedSecretApprovalDeps['store'],
    getProjectBindings: async () => builtinSecretSources([row]),
    protectionOf: async () => options.protection ?? 'device',
    destinations: {
      destinationsOf: async (_sources, references) =>
        new Map(references.map((reference) => [reference, ['api.stripe.com']])),
    },
    now: () => options.now ?? ISSUED + HOUR,
  };
  const approvals = createManagedDevServerDeviceApproval({
    ...deps,
    tripCanaries: options.tripCanaries,
    store: {
      ...deps.store,
      managedDevServers: {
        approvedDeviceApproval: async (id: string) => stored.get(id),
        clearDeviceApproval: async (id: string, approvalId: string) => {
          const current = stored.get(id) as DeviceSignedApproval | undefined;
          if (current?.statement.approvalId === approvalId) stored.delete(id);
          cleared.push(approvalId);
        },
      },
    } as never,
  });
  return { approvals, deps, stored, cleared };
}

async function signed(
  deps: SignedSecretApprovalDeps,
  overrides: Record<string, unknown> = {},
): Promise<DeviceSignedApproval> {
  const card = (await secretApprovalCard(deps, 'shop', MANAGED_DEV_SERVER_APPROVAL, request))!;
  return {
    statement: {
      v: 1,
      kind: 'dev-server',
      safe: 'a'.repeat(64),
      approvalId: 'AAECAwQFBgcICQoLDA0ODw',
      deviceKeyId: 'c'.repeat(64),
      issuedAt: new Date(ISSUED).toISOString(),
      expiresAt: new Date(ISSUED + 12 * HOUR).toISOString(),
      projectId: 'shop',
      secrets: devServerApprovalSecrets(card, request),
      requestSha256: sha256(deviceApprovalRequestPreimage('dev-server', request)),
      ...overrides,
    } as DeviceSignedApproval['statement'],
    signature: 'A'.repeat(86),
  };
}

describe('device-signed approvals of managed dev servers (ADR 0038)', () => {
  it('never starts a server bound to a trap secret and trips it, approved or not', async () => {
    const tripCanaries = vi.fn<TripCanaries>(async () => undefined);
    const { approvals, deps, stored } = setup({ protection: 'canary', tripCanaries });
    stored.set('shop-preview', await signed(deps));
    await expect(approvals.forStart('shop', request)).rejects.toBeInstanceOf(
      ManagedDevServerApprovalNeededError,
    );
    expect(tripCanaries).toHaveBeenCalledWith('shop', [{ id: 'sec-1', projectId: 'shop' }]);
  });

  it('stores an approval of protected secrets only with a statement for the shown server', async () => {
    const { approvals, deps } = setup();
    const approval = await signed(deps);
    await expect(
      approvals.check('shop', 'shop-preview', seen, delivery, undefined),
    ).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining('approval device'),
    });
    await expect(
      approvals.check('shop', 'shop-preview', seen, delivery, approval),
    ).resolves.toBeUndefined();
    // Signed for another command, directory, server or delivery: a different request.
    for (const changed of [
      { ...seen, command: 'npm run start' },
      { ...seen, workdir: '.' },
    ])
      await expect(
        approvals.check('shop', 'shop-preview', changed, delivery, approval),
      ).rejects.toBeInstanceOf(ManagedDevServerError);
    await expect(
      approvals.check('shop', 'other-preview', seen, delivery, approval),
    ).rejects.toBeInstanceOf(ManagedDevServerError);
    await expect(
      approvals.check(
        'shop',
        'shop-preview',
        seen,
        [{ reference: 'STRIPE_SECRET_KEY', delivery: 'plaintext', reason: 'requested' }],
        approval,
      ),
    ).rejects.toBeInstanceOf(ManagedDevServerError);
  });

  it('leaves servers without protected secrets as they were', async () => {
    const { approvals } = setup({ protection: 'none' });
    await expect(
      approvals.check('shop', 'shop-preview', seen, delivery, undefined),
    ).resolves.toBeUndefined();
    await expect(approvals.forStart('shop', request)).resolves.toBeUndefined();
  });

  it('hands the stored statement to every start until its signed end', async () => {
    const early = setup();
    const approval = await signed(early.deps);
    early.stored.set('shop-preview', approval);
    await expect(early.approvals.forStart('shop', request)).resolves.toEqual(approval);
    await expect(early.approvals.forStart('shop', request)).resolves.toEqual(approval);
    expect(early.cleared).toEqual([]);
    await expect(
      early.approvals.view('shop', 'shop-preview', seen, delivery),
    ).resolves.toMatchObject({
      deviceApprovalExpiresAt: approval.statement.expiresAt,
    });

    // After the end, the start asks again and the spent statement is dropped.
    const late = setup({ now: ISSUED + 12 * HOUR + 1 });
    late.stored.set('shop-preview', approval);
    await expect(
      late.approvals.view('shop', 'shop-preview', seen, delivery),
    ).resolves.toMatchObject({
      deviceApprovalExpiresAt: null,
    });
    await expect(late.approvals.forStart('shop', request)).rejects.toThrow(/expired/u);
    expect(late.stored.has('shop-preview')).toBe(false);
    await expect(late.approvals.forStart('shop', request)).rejects.toBeInstanceOf(
      ManagedDevServerApprovalNeededError,
    );
  });

  // A recovery runs what last ran. After an edit was approved again, the stored statement
  // names the edit; dropping it there would throw away the approval just given.
  it('keeps a stored statement that names another configuration than this start', async () => {
    const { approvals, deps, stored } = setup();
    const other = await signed(deps, { requestSha256: 'd'.repeat(64) });
    stored.set('shop-preview', other);
    await expect(approvals.forStart('shop', request)).rejects.toThrow(/does not cover/u);
    expect(stored.get('shop-preview')).toEqual(other);
  });

  // Re-approving would not help against a skewed clock or an unreadable Safe.
  it('asks to retry, not to approve again, when only this start cannot check the statement', async () => {
    const early = setup({ now: ISSUED - 10 * 60 * 1000 });
    early.stored.set('shop-preview', await signed(early.deps));
    await expect(early.approvals.forStart('shop', request)).rejects.toThrow(/this device’s time/u);
    expect(early.stored.has('shop-preview')).toBe(true);
  });

  // Without a known delivery nothing can be signed; the Safe still refuses unsigned use.
  it('approves an unsigned server whose delivery is unknown, but no signature for it', async () => {
    const { approvals, deps } = setup();
    await expect(
      approvals.check('shop', 'shop-preview', seen, undefined, undefined),
    ).resolves.toBeUndefined();
    await expect(
      approvals.check('shop', 'shop-preview', seen, undefined, await signed(deps)),
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('drops a statement the Safe refused, so the next start asks again', async () => {
    const { approvals, deps, stored } = setup();
    const approval = await signed(deps);
    stored.set('shop-preview', approval);
    await expect(approvals.refused('shop-preview', approval)).resolves.toBeUndefined();
    await expect(approvals.forStart('shop', request)).rejects.toBeInstanceOf(
      ManagedDevServerApprovalNeededError,
    );
  });
});
