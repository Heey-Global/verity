import type { TrustedCliRequest } from '@verity/secret-contracts';

import type { ProjectSecretSource } from './doppler-secret-reference.js';
import type { SecretDestinationPolicy } from './secret-destination-policy.js';

/**
 * How one secret of a command or dev server reaches the program (ADR 0036). The Server
 * writes these into the approval card as `secretDelivery`, one entry per secret.
 *
 * - `placeholder`: the secret has destinations; the program holds a placeholder that the
 *   Safe replaces with the value only in HTTPS requests to them.
 * - `plaintext`: the program receives the value. `no_destinations` when the secret has
 *   none, `requested` when the agent asked for it with `plaintext: true`.
 */
export type SecretDeliveryEntry =
  | { reference: string; delivery: 'placeholder'; destinations: readonly string[] }
  | { reference: string; delivery: 'plaintext'; reason: 'no_destinations' | 'requested' };

/** Each referenced secret's delivery, in request order without repeats. A secret whose
 *  stored destinations no longer parse still counts as a placeholder: delivery then
 *  refuses it rather than send it in plaintext. */
export async function secretDelivery(
  policy: Pick<SecretDestinationPolicy, 'destinationsOf'>,
  sources: readonly ProjectSecretSource[],
  references: readonly string[],
  requested: ReadonlySet<string> = new Set(),
): Promise<SecretDeliveryEntry[]> {
  const unique = [...new Set(references)];
  const destinations = await policy.destinationsOf(sources, unique);
  return unique.map((reference): SecretDeliveryEntry => {
    const list = destinations.get(reference) ?? [];
    // A request for plaintext changes nothing for a secret that has no destinations.
    if (list.length === 0) return { reference, delivery: 'plaintext', reason: 'no_destinations' };
    return requested.has(reference)
      ? { reference, delivery: 'plaintext', reason: 'requested' }
      : { reference, delivery: 'placeholder', destinations: list };
  });
}

/** The references the agent asked to receive in plaintext. */
export function requestedPlaintext(request: TrustedCliRequest): ReadonlySet<string> {
  return new Set(
    request.secrets.flatMap((entry) => (entry.plaintext === true ? [entry.secretAlias] : [])),
  );
}

/** The delivery of every secret of a `verity_secret_run` request. */
export function secretRunDelivery(
  policy: Pick<SecretDestinationPolicy, 'destinationsOf'>,
  sources: readonly ProjectSecretSource[],
  request: TrustedCliRequest,
): Promise<SecretDeliveryEntry[]> {
  return secretDelivery(
    policy,
    sources,
    request.secrets.map((entry) => entry.secretAlias),
    requestedPlaintext(request),
  );
}

/** The references a delivery sends in plaintext, as an approval snapshot lists them. */
export function plaintextReferencesOf(delivery: readonly SecretDeliveryEntry[]): string[] {
  return delivery.flatMap((entry) => (entry.delivery === 'plaintext' ? [entry.reference] : []));
}
