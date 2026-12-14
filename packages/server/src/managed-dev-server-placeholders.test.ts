import type { ManagedDevServerInstanceRecord, ProjectRecord } from '@verity/store';
import { SecretPlaceholderRefusedError } from '@verity/vault';
import { describe, expect, it, vi } from 'vitest';

import {
  createManagedDevServerSecretResolver,
  managedDevServerDeliverySnapshot,
} from './managed-dev-server-secrets.js';
import type { ManagedDevServerRuntime } from './managed-dev-server-options.js';
import { createManagedDevServerPlaceholders } from './managed-dev-server-placeholders.js';
import type { RecordSecretUse, SecretPlaceholderSafe } from './secret-access.js';
import { createLocalSecretAccess } from './secret-access.js';
import { createSecretPlaceholderLeases } from './secret-placeholder-leases.js';
import {
  createSecretPlaceholders,
  SecretPlaceholderUnavailableError,
} from './trusted-cli-placeholders.js';

// A managed dev server whose secrets have destinations gets placeholders (ADR 0036). They
// live exactly as long as the server: renewed while it runs, revoked when it stops or no
// longer runs, and never left to a plaintext fallback.

const BINDINGS = [
  {
    id: 'default',
    connectionId: 'conn',
    isDefault: true,
    dopplerProject: 'acme',
    dopplerConfig: 'prod',
  },
];
const SECRETS = [
  { secretAlias: 'STRIPE_KEY', env: 'STRIPE_KEY' },
  { secretAlias: 'DATABASE_URL', env: 'DATABASE_URL' },
];
const FINGERPRINT = 'b'.repeat(64);
const INSTANCE = 'instance-1';
const placeholderFor = (reference: string) =>
  `verity-ph-${reference
    .replace(/[^A-Za-z0-9]/gu, '')
    .padEnd(43, 'x')
    .slice(0, 43)}`;
const project = { id: 'p1', containerName: 'sandbox' } as ProjectRecord;

function setup(
  options: {
    destinations?: Record<string, string[]>;
    fingerprint?: string | undefined;
    renewIntervalMs?: number;
    now?: () => number;
    instanceState?: { desired: string; state: string } | Error;
  } = {},
) {
  const destinations: Record<string, string[]> = options.destinations ?? {
    STRIPE_KEY: ['api.stripe.com'],
  };
  const safe = {
    issue: vi.fn<SecretPlaceholderSafe['issue']>(async (_bindings, { reference }) => ({
      placeholder: placeholderFor(reference),
      expiresAt: '2026-12-09T12:15:00.000Z',
    })),
    renew: vi.fn<SecretPlaceholderSafe['renew']>(async ({ placeholder }) => ({
      placeholder,
      expiresAt: '2026-12-09T12:30:00.000Z',
    })),
    revoke: vi.fn<SecretPlaceholderSafe['revoke']>(async () => undefined),
    assertAvailable: vi.fn(async () => undefined),
  };
  const policy = {
    destinationsOf: vi.fn(
      async (_sources: unknown, references: readonly string[]) =>
        new Map(references.map((reference) => [reference, destinations[reference] ?? []])),
    ),
  };
  let instanceState = options.instanceState ?? { desired: 'running', state: 'running' };
  const peerFingerprint = vi.fn(async () =>
    'fingerprint' in options ? options.fingerprint : FINGERPRINT,
  );
  const placeholders = createManagedDevServerPlaceholders({
    placeholders: createSecretPlaceholders({
      destinations: policy,
      safe,
      leases: createSecretPlaceholderLeases({
        safe,
        ...(options.renewIntervalMs === undefined
          ? {}
          : { renewIntervalMs: options.renewIntervalMs }),
        log: { warn: () => undefined },
      }),
    }),
    destinations: policy,
    getProjectBindings: async () => BINDINGS,
    peerFingerprint,
    ...(options.now === undefined ? {} : { now: options.now }),
    store: {
      managedDevServers: {
        getInstance: async () => {
          if (instanceState instanceof Error) throw instanceState;
          return instanceState as unknown as ManagedDevServerInstanceRecord;
        },
      },
    } as never,
  });
  const released: string[] = [];
  const recordUse = vi.fn<RecordSecretUse>(async () => undefined);
  const resolve = createManagedDevServerSecretResolver({
    getProjectBindings: async () => BINDINGS,
    secretAccess: createLocalSecretAccess(async ({ secretName }) => {
      released.push(secretName);
      return Buffer.from(`value-of-${secretName}`);
    }, recordUse),
    placeholders,
    destinations: policy,
  });
  // The approval as the Server binds it, from the destinations at that moment.
  const authority = async () =>
    (await managedDevServerDeliverySnapshot(policy, BINDINGS, SECRETS)).authority;
  const start = async (instanceId = INSTANCE) =>
    resolve('p1', SECRETS, await authority(), 'lena', instanceId);
  const runtime = {
    startManagedServer: vi.fn<ManagedDevServerRuntime['startManagedServer']>(async () => ({
      ok: true as const,
    })),
    stopManagedServer: vi.fn<ManagedDevServerRuntime['stopManagedServer']>(async () => undefined),
    supportsManagedPlaceholders: vi.fn(async () => true),
    managedServerStatus: vi.fn(async () => ({ alive: true, exitCode: null })),
    managedServerLogs: vi.fn(async () => ''),
    listListeningProcesses: vi.fn(async () => []),
  };
  const guarded = placeholders.guard(runtime);
  const launch = (secrets: { env: string; value: string }[], instanceId = INSTANCE) =>
    guarded.startManagedServer(project, {
      instanceId,
      command: 'npm start',
      worktree: '/w',
      workdir: '.',
      env: {},
      secrets,
    });
  return {
    safe,
    policy,
    authority,
    placeholders,
    released,
    recordUse,
    start,
    runtime,
    guarded,
    launch,
    peerFingerprint,
    setInstanceState: (next: { desired: string; state: string } | Error) => {
      instanceState = next;
    },
  };
}

const instance = (overrides: Partial<ManagedDevServerInstanceRecord> = {}) =>
  ({
    id: INSTANCE,
    projectId: 'p1',
    lastRunSecretBindings: SECRETS,
    ...overrides,
  }) as ManagedDevServerInstanceRecord;

describe('managed dev server placeholders (ADR 0036)', () => {
  it('gives a secret with destinations a placeholder bound to the starting sandbox, never its value', async () => {
    const { safe, released, recordUse, start, peerFingerprint } = setup();
    expect(await start()).toEqual(
      expect.arrayContaining([
        { env: 'STRIPE_KEY', value: placeholderFor('STRIPE_KEY') },
        { env: 'DATABASE_URL', value: 'value-of-DATABASE_URL' },
      ]),
    );
    expect(released).toEqual(['DATABASE_URL']);
    expect(peerFingerprint).toHaveBeenCalledWith('p1', 'lena');
    expect(safe.issue).toHaveBeenCalledWith(
      BINDINGS,
      expect.objectContaining({
        reference: 'STRIPE_KEY',
        person: { userId: 'lena' },
        request: expect.objectContaining({
          purpose: 'dev-server',
          projectId: 'p1',
          peerFingerprint: FINGERPRINT,
          destinations: ['api.stripe.com'],
        }),
      }),
    );
    expect(recordUse).toHaveBeenCalledWith(
      expect.objectContaining({
        delivery: 'dev-server',
        placeholders: [{ reference: 'STRIPE_KEY', destinations: ['api.stripe.com'] }],
      }),
    );
  });

  it('starts a server holding placeholders behind the egress connector, and one without plainly', async () => {
    const { start, launch, runtime } = setup();
    await launch(await start());
    expect(runtime.startManagedServer.mock.calls[0]![1]).toMatchObject({ egressProxy: true });

    const plain = setup({ destinations: {} });
    await plain.launch(await plain.start());
    expect(plain.runtime.startManagedServer.mock.calls[0]![1]).not.toHaveProperty('egressProxy');
  });

  it('revokes the placeholders when the server is stopped', async () => {
    const { safe, start, launch, guarded } = setup();
    await launch(await start());
    expect(safe.revoke).not.toHaveBeenCalled();
    await guarded.stopManagedServer(project, INSTANCE);
    expect(safe.revoke).toHaveBeenCalledTimes(1);
    expect(safe.revoke.mock.calls[0]![0]).toMatchObject({
      placeholder: placeholderFor('STRIPE_KEY'),
    });
  });

  it('revokes them even when stopping the server fails', async () => {
    const { safe, start, launch, guarded, runtime } = setup();
    await launch(await start());
    runtime.stopManagedServer.mockRejectedValueOnce(new Error('sandbox gone'));
    await expect(guarded.stopManagedServer(project, INSTANCE)).rejects.toThrow('sandbox gone');
    expect(safe.revoke).toHaveBeenCalledTimes(1);
  });

  it('revokes them when the server does not start', async () => {
    const { safe, start, launch, runtime } = setup();
    runtime.startManagedServer.mockResolvedValueOnce({ ok: false, reason: 'refused' });
    await launch(await start());
    expect(safe.revoke).toHaveBeenCalledTimes(1);
  });

  it('revokes the previous run’s placeholders when the server starts again', async () => {
    const { safe, start, launch } = setup();
    await launch(await start());
    await launch(await start());
    expect(safe.issue).toHaveBeenCalledTimes(2);
    expect(safe.revoke).toHaveBeenCalledTimes(1);
  });

  it('ends them at the next renewal once the server is no longer running', async () => {
    // A crash, or any stop that does not pass the runtime, never calls release.
    const { safe, start, launch, setInstanceState } = setup({ renewIntervalMs: 10 });
    await launch(await start());
    await vi.waitFor(() => expect(safe.renew).toHaveBeenCalled());
    expect(safe.revoke).not.toHaveBeenCalled();
    setInstanceState({ desired: 'stopped', state: 'crashed' });
    await vi.waitFor(() => expect(safe.revoke).toHaveBeenCalledTimes(1));
  });

  it('restarts a server whose placeholder the Safe stopped renewing', async () => {
    // After a Safe restart its placeholders are gone; the server must not keep running on
    // one that no longer works, nor keep the others of its run alive.
    let now = 0;
    const { safe, placeholders, start, launch } = setup({
      destinations: { STRIPE_KEY: ['api.stripe.com'], DATABASE_URL: ['db.example.com'] },
      renewIntervalMs: 10,
      now: () => now,
    });
    await launch(await start());
    expect(await placeholders.restartDue(instance(), project)).toBe(false);
    safe.renew.mockRejectedValueOnce(new SecretPlaceholderRefusedError());
    await vi.waitFor(() => expect(safe.revoke).toHaveBeenCalledTimes(2));
    now += 10 * 60_000;
    expect(await placeholders.restartDue(instance(), project)).toBe(true);
  });

  it('revokes them when starting the server throws', async () => {
    const { safe, start, launch, runtime } = setup();
    runtime.startManagedServer.mockRejectedValueOnce(new Error('docker unavailable'));
    await expect(launch(await start())).rejects.toThrow('docker unavailable');
    expect(safe.revoke).toHaveBeenCalledTimes(1);
  });

  it('refuses to start a server whose placeholders ended after they were issued', async () => {
    // Without the hold it would otherwise start off the connector, placeholders in hand.
    const { start, launch, runtime, placeholders } = setup();
    const secrets = await start();
    await placeholders.release(INSTANCE);
    const result = await launch(secrets);
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).toContain('No secret value was exposed');
    expect(runtime.startManagedServer).not.toHaveBeenCalled();
  });

  it('keeps them while the instance cannot be read', async () => {
    const { safe, start, launch } = setup({
      renewIntervalMs: 10,
      instanceState: new Error('store unavailable'),
    });
    await launch(await start());
    await vi.waitFor(() => expect(safe.renew.mock.calls.length).toBeGreaterThan(1));
    expect(safe.revoke).not.toHaveBeenCalled();
  });

  it('starts nothing and releases no value when the sandbox has no egress identity', async () => {
    const { safe, released, start } = setup({ fingerprint: undefined });
    const failure = await start().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SecretPlaceholderUnavailableError);
    expect(String(failure)).toContain('No server was started');
    expect(String(failure)).toContain('STRIPE_KEY');
    expect(safe.issue).not.toHaveBeenCalled();
    expect(released).toEqual([]);
  });

  it('revokes issued placeholders when a later secret cannot be resolved', async () => {
    const { safe, placeholders, policy, authority } = setup();
    const failing = createManagedDevServerSecretResolver({
      getProjectBindings: async () => BINDINGS,
      secretAccess: createLocalSecretAccess(async () => {
        throw new Error('Doppler unavailable');
      }),
      placeholders,
      destinations: policy,
    });
    await expect(failing('p1', SECRETS, await authority(), 'lena', INSTANCE)).rejects.toThrow(
      'No server was started',
    );
    expect(safe.issue).toHaveBeenCalledTimes(1);
    expect(safe.revoke).toHaveBeenCalledTimes(1);
    // Nothing is left held; the failed attempt still counts against restarting again.
    expect(await placeholders.restartDue(instance(), project)).toBe(false);
  });

  describe('after a Server restart', () => {
    it('restarts a running server whose secrets have destinations but no placeholders held here', async () => {
      const { placeholders } = setup();
      expect(await placeholders.restartDue(instance(), project)).toBe(true);
    });

    it('answers the same until the restart asks for placeholders', async () => {
      // The manager asks once in its pass and again as the restart begins; a check
      // with side effects would answer the second time differently and skip it.
      const { placeholders } = setup();
      expect(await placeholders.restartDue(instance(), project)).toBe(true);
      expect(await placeholders.restartDue(instance(), project)).toBe(true);
    });

    it('restarts the same server at most once in ten minutes', async () => {
      // A restart that keeps ending without placeholders must not restart on every pass.
      let now = 0;
      const { placeholders, safe, start, launch, guarded } = setup({ now: () => now });
      await launch(await start());
      await guarded.stopManagedServer(project, INSTANCE);
      expect(safe.revoke).toHaveBeenCalledTimes(1);
      now += 9 * 60_000;
      expect(await placeholders.restartDue(instance(), project)).toBe(false);
      now += 60_000;
      expect(await placeholders.restartDue(instance(), project)).toBe(true);
    });

    it('leaves a server running on a Sandbox that cannot start it with placeholders', async () => {
      // Stopping it there would only end in a refused start until the Sandbox is updated.
      const { placeholders, runtime } = setup();
      runtime.supportsManagedPlaceholders.mockResolvedValue(false);
      expect(await placeholders.restartDue(instance(), project)).toBe(false);
      expect(runtime.supportsManagedPlaceholders).toHaveBeenCalledWith(project, INSTANCE);
    });

    it('leaves a server whose placeholders this Server holds', async () => {
      const { placeholders, start, launch } = setup();
      await launch(await start());
      expect(await placeholders.restartDue(instance(), project)).toBe(false);
    });

    it('leaves servers without destinations or without secrets', async () => {
      expect(await setup({ destinations: {} }).placeholders.restartDue(instance(), project)).toBe(
        false,
      );
      expect(
        await setup().placeholders.restartDue(instance({ lastRunSecretBindings: [] }), project),
      ).toBe(false);
    });
  });
});
