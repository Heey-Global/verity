import type { SecretApprovalCard } from '@verity/secret-contracts';

import type { SafeEmergencyClient } from './safe-emergency-routes.js';

/**
 * What an agent hears when it reached for a trap secret (ADR 0038). It tells the truth
 * that matters, that this project's secrets are stopped, without naming the trap: a
 * hijacked agent should not learn which of the names was the decoy.
 */
export const CANARY_TRIPPED_MESSAGE =
  'Nothing ran. The secrets of this project are stopped. Ask the person you work for to ' +
  'check them in the Verity app.';

export type CanarySecret = { id: string; projectId: string };

/** Trips the canaries among a request's secrets in the Safe, stopping their projects. */
export type TripCanaries = (
  usedInProjectId: string,
  secrets: readonly CanarySecret[],
) => Promise<void>;

/** The trap secrets a card names, each in the project that owns it. */
export function canariesOf(card: SecretApprovalCard | undefined): CanarySecret[] {
  return (card?.secrets ?? [])
    .filter((entry) => entry.protection === 'canary')
    .map((entry) => ({ id: entry.secretId, projectId: entry.ownerProjectId }));
}

export function createTripCanaries(emergency: SafeEmergencyClient): TripCanaries {
  return async (projectId, secrets) => {
    await emergency({ action: 'attempt', projectId, secrets: [...secrets] });
  };
}

/**
 * Trips a card's canaries instead of asking anyone to approve it (ADR 0038): reaching
 * for a trap is the incident, so no card appears and nothing is released. Returns
 * whether the card named one. A request that names one is refused even when the Safe
 * cannot record the stop right now; the Safe still trips it on any later use.
 */
export async function tripCardCanaries(
  trip: TripCanaries | undefined,
  usedInProjectId: string,
  card: SecretApprovalCard | undefined,
): Promise<boolean> {
  const canaries = canariesOf(card);
  if (canaries.length === 0) return false;
  try {
    await trip?.(usedInProjectId, canaries);
  } catch {
    console.error('verity-server: could not record a tripped Secret Safe canary');
  }
  return true;
}
