import { SECRET_PLACEHOLDER_MAX_TTL_SECONDS } from '@verity/secret-contracts';
import { SecretPlaceholderRefusedError } from '@verity/vault';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { SecretPlaceholderSafe } from './secret-access.js';
import {
  createSecretPlaceholderLeases,
  placeholderSecretKey,
  placeholderSecretKeyOf,
} from './secret-placeholder-leases.js';

const PLACEHOLDER = `verity-ph-${'a'.repeat(43)}`;
const INTERVAL = 1000;

function setup() {
  const safe = {
    renew: vi.fn<SecretPlaceholderSafe['renew']>(async (request) => ({
      placeholder: request.placeholder,
      expiresAt: '2026-12-09T12:15:00.000Z',
    })),
    revoke: vi.fn<SecretPlaceholderSafe['revoke']>(async () => undefined),
  };
  const log = { warn: vi.fn() };
  const leases = createSecretPlaceholderLeases({ safe, renewIntervalMs: INTERVAL, log });
  let destinations: readonly string[] = ['api.stripe.com', 'files.stripe.com'];
  const onEnded = vi.fn();
  const hold = leases.hold({
    secretKey: 'builtin:secret-1',
    placeholder: PLACEHOLDER,
    currentDestinations: async () => destinations,
    onEnded,
  });
  return {
    safe,
    onEnded,
    log,
    leases,
    hold,
    setDestinations: (next: readonly string[]) => {
      destinations = next;
    },
  };
}

describe('secret placeholder leases (ADR 0036)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('renews on every interval with the secret’s current destinations', async () => {
    const { safe, setDestinations } = setup();
    await vi.advanceTimersByTimeAsync(INTERVAL);
    setDestinations(['api.stripe.com']);
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(safe.renew.mock.calls.map(([request]) => request)).toEqual([
      {
        placeholder: PLACEHOLDER,
        destinations: ['api.stripe.com', 'files.stripe.com'],
        ttlSeconds: SECRET_PLACEHOLDER_MAX_TTL_SECONDS,
      },
      {
        placeholder: PLACEHOLDER,
        destinations: ['api.stripe.com'],
        ttlSeconds: SECRET_PLACEHOLDER_MAX_TTL_SECONDS,
      },
    ]);
  });

  it('revokes instead of renewing once the secret has no destination left', async () => {
    const { safe, setDestinations } = setup();
    setDestinations([]);
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(safe.renew).not.toHaveBeenCalled();
    expect(safe.revoke).toHaveBeenCalledExactlyOnceWith({ placeholder: PLACEHOLDER });
    // Ended: no later tick renews it again.
    await vi.advanceTimersByTimeAsync(INTERVAL * 3);
    expect(safe.renew).not.toHaveBeenCalled();
  });

  it('stops renewing a placeholder the Safe refused', async () => {
    const { safe } = setup();
    safe.renew.mockRejectedValueOnce(new SecretPlaceholderRefusedError());
    await vi.advanceTimersByTimeAsync(INTERVAL * 3);
    expect(safe.renew).toHaveBeenCalledOnce();
  });

  // A holder that outlives one run, such as a dev server, has to learn that its
  // placeholder is gone; otherwise it keeps running on one the Safe no longer accepts.
  it('tells the holder when the placeholder ends without being released', async () => {
    const refused = setup();
    refused.safe.renew.mockRejectedValueOnce(new SecretPlaceholderRefusedError());
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(refused.onEnded).toHaveBeenCalledOnce();

    const emptied = setup();
    emptied.setDestinations([]);
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(emptied.onEnded).toHaveBeenCalledOnce();
  });

  it('does not report a released or still renewable placeholder as ended', async () => {
    const transient = setup();
    transient.safe.renew.mockRejectedValueOnce(new Error('Safe unreachable'));
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(transient.onEnded).not.toHaveBeenCalled();

    const released = setup();
    await released.hold.release();
    await vi.advanceTimersByTimeAsync(INTERVAL);
    expect(released.onEnded).not.toHaveBeenCalled();
  });

  it('keeps renewing and still revokes after a holder callback throws', async () => {
    const { safe, hold, onEnded, setDestinations } = setup();
    onEnded.mockImplementation(() => {
      throw new Error('holder failed');
    });
    setDestinations([]);
    await vi.advanceTimersByTimeAsync(INTERVAL);
    // The queue is not left rejected: release still settles and never throws.
    await expect(hold.release()).resolves.toBeUndefined();
    expect(safe.revoke).toHaveBeenCalledOnce();
  });

  it('keeps renewing after a transient failure', async () => {
    const { safe, log } = setup();
    safe.renew.mockRejectedValueOnce(new Error('Safe unreachable'));
    await vi.advanceTimersByTimeAsync(INTERVAL * 2);
    expect(safe.renew).toHaveBeenCalledTimes(2);
    expect(log.warn).toHaveBeenCalledOnce();
  });

  it('renews at once on refresh, so a removed destination narrows the binding now', async () => {
    const { safe, leases, setDestinations } = setup();
    setDestinations(['api.stripe.com']);
    await leases.refresh('builtin:secret-1');
    expect(safe.renew).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ destinations: ['api.stripe.com'] }),
    );
    await leases.refresh('builtin:other');
    expect(safe.renew).toHaveBeenCalledOnce();
  });

  it('revokes once on release and stops renewing', async () => {
    const { safe, hold, leases } = setup();
    await Promise.all([hold.release(), hold.release()]);
    expect(safe.revoke).toHaveBeenCalledExactlyOnceWith({ placeholder: PLACEHOLDER });
    await vi.advanceTimersByTimeAsync(INTERVAL * 3);
    await leases.refresh('builtin:secret-1');
    expect(safe.renew).not.toHaveBeenCalled();
  });

  it('never throws from release when the revoke fails', async () => {
    const { safe, hold, log } = setup();
    safe.revoke.mockRejectedValueOnce(new Error('Safe unreachable'));
    await expect(hold.release()).resolves.toBeUndefined();
    expect(log.warn).toHaveBeenCalledOnce();
  });
});

describe('placeholder secret keys', () => {
  it('names a built-in and a Doppler secret as their destinations are stored', () => {
    const sources = [
      {
        id: 'binding-1',
        connectionId: 'conn',
        isDefault: true,
        dopplerProject: 'acme',
        dopplerConfig: 'prd',
      },
    ];
    expect(placeholderSecretKeyOf(sources, 'STRIPE_KEY')).toBe(
      placeholderSecretKey({ kind: 'doppler', bindingId: 'binding-1', secretName: 'STRIPE_KEY' }),
    );
    expect(placeholderSecretKey({ kind: 'builtin', secretId: 'secret-1' })).toBe(
      'builtin:secret-1',
    );
  });
});
