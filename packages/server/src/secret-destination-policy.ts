import { brokeredHttpRequestSchema, destinationsCover } from '@verity/secret-contracts';
import { dopplerDestinationKey, type EventStore } from '@verity/store';

import { resolveSecretReference, type ProjectSecretSource } from './doppler-secret-reference.js';

/**
 * A secret with destinations was asked to reach another host (ADR 0036). The message is
 * for the agent: it names the secret and the hosts it may reach, never a value.
 */
export class SecretDestinationRefusedError extends Error {
  constructor(
    readonly reference: string,
    readonly host: string,
    readonly destinations: readonly string[],
  ) {
    super(
      `${reference} may only be sent to ${destinations.join(', ')}, not to ${host}. ` +
        'Someone who manages the project can add the host as a destination in the secret’s settings.',
    );
    this.name = 'SecretDestinationRefusedError';
  }
}

/** Each reference's destinations; an empty list means the secret has none yet. */
export type ReferenceDestinations = ReadonlyMap<string, readonly string[]>;

export function createSecretDestinationPolicy(store: Pick<EventStore, 'secretDestinations'>) {
  async function destinationsOf(
    sources: readonly ProjectSecretSource[],
    references: readonly string[],
  ): Promise<ReferenceDestinations> {
    const resolved = references.map((reference) => ({
      reference,
      ...resolveSecretReference(sources, reference),
    }));
    const builtinIds = resolved.flatMap(({ builtin }) => (builtin ? [builtin.secretId] : []));
    const bindingIds = resolved.flatMap(({ binding }) => (binding ? [binding.id] : []));
    const [builtin, doppler] = await Promise.all([
      store.secretDestinations.ofBuiltin([...new Set(builtinIds)]),
      store.secretDestinations.ofDoppler([...new Set(bindingIds)]),
    ]);
    return new Map(
      resolved.map(({ reference, builtin: secret, binding, name }) => [
        reference,
        secret !== undefined
          ? (builtin.get(secret.secretId) ?? [])
          : (doppler.get(dopplerDestinationKey(binding.id, name)) ?? []),
      ]),
    );
  }

  return {
    destinationsOf,
    /**
     * Refuses a request to `host` when a referenced secret has destinations and none
     * covers the host. A secret without destinations is left to the approval card.
     */
    async assertHost(
      sources: readonly ProjectSecretSource[],
      references: readonly string[],
      host: string,
    ): Promise<ReferenceDestinations> {
      const destinations = await destinationsOf(sources, references);
      for (const [reference, list] of destinations)
        if (list.length > 0 && !destinationsCover(list, host))
          throw new SecretDestinationRefusedError(reference, host, list);
      return destinations;
    },
  };
}

export type SecretDestinationPolicy = ReturnType<typeof createSecretDestinationPolicy>;

/** For a composition whose secrets have no destinations, such as the Doppler canary. */
export const NO_SECRET_DESTINATIONS: Pick<SecretDestinationPolicy, 'destinationsOf'> = {
  destinationsOf: () => Promise.resolve(new Map()),
};

/** The host a brokered HTTP request names; the request schema already requires HTTPS. */
export function brokeredHttpHost(request: unknown): string {
  return new URL(brokeredHttpRequestSchema.parse(request).url).hostname;
}
