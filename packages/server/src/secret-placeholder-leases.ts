import {
  SECRET_PLACEHOLDER_MAX_TTL_SECONDS,
  SECRET_PLACEHOLDER_RENEW_INTERVAL_SECONDS,
  secretDestinationsSchema,
} from '@verity/secret-contracts';
import { dopplerDestinationKey, type SecretDestinationTarget } from '@verity/store';
import { SecretPlaceholderRefusedError } from '@verity/vault';

import { resolveSecretReference, type ProjectSecretSource } from './doppler-secret-reference.js';
import type { SecretPlaceholderSafe } from './secret-access.js';

/**
 * The Server's live placeholders (ADR 0036). Each one is renewed every five minutes with
 * its secret's current destinations while the work that holds it runs, and revoked when
 * that work ends. Removing a destination renews the secret's placeholders at once, so
 * the Safe narrows or revokes them then rather than at the next tick.
 */

/** Identifies the secret a placeholder stands for, as its destinations are stored. */
export function placeholderSecretKey(
  target:
    | Pick<Extract<SecretDestinationTarget, { kind: 'builtin' }>, 'kind' | 'secretId'>
    | Pick<
        Extract<SecretDestinationTarget, { kind: 'doppler' }>,
        'kind' | 'bindingId' | 'secretName'
      >,
): string {
  return target.kind === 'builtin'
    ? `builtin:${target.secretId}`
    : `doppler:${dopplerDestinationKey(target.bindingId, target.secretName)}`;
}

/** The key of the secret `reference` names among `sources`. */
export function placeholderSecretKeyOf(
  sources: readonly ProjectSecretSource[],
  reference: string,
): string {
  const { binding, builtin, name } = resolveSecretReference(sources, reference);
  return builtin !== undefined
    ? placeholderSecretKey({ kind: 'builtin', secretId: builtin.secretId })
    : placeholderSecretKey({ kind: 'doppler', bindingId: binding.id, secretName: name });
}

export interface PlaceholderHold {
  /** Stops renewing and revokes the placeholder. Never throws; safe to call twice. */
  release(): Promise<void>;
}

export interface SecretPlaceholderLeases {
  hold(input: {
    secretKey: string;
    placeholder: string;
    /** The secret's destinations now; empty when it has none left. */
    currentDestinations: () => Promise<readonly string[]>;
    /** Called once when the placeholder ends without being released: the Safe refused
     *  to renew it, or its secret has no destination left. */
    onEnded?: () => void;
  }): PlaceholderHold;
  /** Renews every live placeholder of the secret now, with its current destinations. */
  refresh(secretKey: string): Promise<void>;
}

export function createSecretPlaceholderLeases(options: {
  safe: Pick<SecretPlaceholderSafe, 'renew' | 'revoke'>;
  /** Tests shorten the renewal interval. */
  renewIntervalMs?: number;
  log?: Pick<Console, 'warn'>;
}): SecretPlaceholderLeases {
  const intervalMs = options.renewIntervalMs ?? SECRET_PLACEHOLDER_RENEW_INTERVAL_SECONDS * 1000;
  const log = options.log ?? console;
  const live = new Map<string, Set<Lease>>();

  interface Lease {
    secretKey: string;
    placeholder: string;
    currentDestinations: () => Promise<readonly string[]>;
    onEnded: (() => void) | undefined;
    ended: boolean;
    /** Revoked by the Server already; a later release has nothing left to do. */
    revoked: boolean;
    /** Renewals and the revoke run one after another, never overlapping. */
    queue: Promise<void>;
    timer: NodeJS.Timeout;
  }

  const forget = (lease: Lease): void => {
    lease.ended = true;
    clearInterval(lease.timer);
    const leases = live.get(lease.secretKey);
    leases?.delete(lease);
    if (leases?.size === 0) live.delete(lease.secretKey);
  };

  const revoke = async (lease: Lease): Promise<void> => {
    if (lease.revoked) return;
    lease.revoked = true;
    try {
      await options.safe.revoke({ placeholder: lease.placeholder });
    } catch {
      // The placeholder still expires on its own, at most one lifetime from its last renewal.
      log.warn('verity: a secret placeholder could not be revoked; it expires on its own');
    }
  };

  const renew = async (lease: Lease): Promise<void> => {
    if (lease.ended) return;
    let destinations: readonly string[];
    try {
      destinations = await lease.currentDestinations();
    } catch {
      // Unknown is not "none": the placeholder keeps its binding until the next attempt.
      log.warn('verity: the destinations of a secret placeholder could not be read');
      return;
    }
    if (lease.ended) return;
    const parsed = secretDestinationsSchema.safeParse(destinations);
    if (!parsed.success) {
      // No destination left: the Server revokes rather than renews (ADR 0036).
      forget(lease);
      await revoke(lease);
      lease.onEnded?.();
      return;
    }
    try {
      await options.safe.renew({
        placeholder: lease.placeholder,
        destinations: parsed.data,
        ttlSeconds: SECRET_PLACEHOLDER_MAX_TTL_SECONDS,
      });
    } catch (error) {
      if (error instanceof SecretPlaceholderRefusedError) {
        // The Safe ended it: expired, revoked, or none of its destinations remain.
        forget(lease);
        lease.onEnded?.();
        return;
      }
      log.warn('verity: a secret placeholder could not be renewed; the next renewal retries');
    }
  };

  const enqueue = (lease: Lease, step: (lease: Lease) => Promise<void>): Promise<void> => {
    // A step that throws must not leave the queue rejected: every later renewal and the
    // final revoke would then be skipped, and the timer's rejection would go unhandled.
    lease.queue = lease.queue.then(() =>
      step(lease).catch(() => {
        log.warn('verity: a secret placeholder step failed; the next one runs as planned');
      }),
    );
    return lease.queue;
  };

  return {
    hold({ secretKey, placeholder, currentDestinations, onEnded }) {
      const lease: Lease = {
        secretKey,
        placeholder,
        currentDestinations,
        onEnded,
        ended: false,
        revoked: false,
        queue: Promise.resolve(),
        timer: setInterval(() => void enqueue(lease, renew), intervalMs),
      };
      lease.timer.unref();
      const leases = live.get(secretKey) ?? new Set<Lease>();
      leases.add(lease);
      live.set(secretKey, leases);
      let released: Promise<void> | undefined;
      return {
        release() {
          released ??= (() => {
            forget(lease);
            // Always revoked, even when a renewal was refused: revoking an ended placeholder
            // is harmless, and a refusal does not prove the Safe dropped it.
            return enqueue(lease, revoke);
          })();
          return released;
        },
      };
    },
    async refresh(secretKey) {
      await Promise.all([...(live.get(secretKey) ?? [])].map((lease) => enqueue(lease, renew)));
    },
  };
}
