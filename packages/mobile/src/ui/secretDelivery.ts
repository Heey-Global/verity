import { z } from 'zod';

/**
 * How each secret of a command or dev server reaches the program (ADR 0036). The Server
 * writes it as `secretDelivery`: a secret with destinations goes out as a placeholder
 * bound to them, any other one in plaintext, which needs its own approval. The Server
 * always sets the field on the cards it raises, so a value of that name in the agent's
 * input never reaches a card.
 */
// No upper bounds: the Server sets them, and a limit drifting from its own would make a
// valid report unreadable, which leaves the card unable to allow it.
const reference = z.string().min(1);
const entrySchema = z.discriminatedUnion('delivery', [
  z.object({
    reference,
    delivery: z.literal('placeholder'),
    destinations: z.array(z.string().min(1)).min(1),
  }),
  z.object({
    reference,
    delivery: z.literal('plaintext'),
    // A reason this app does not know still shows the warning, under a generic sentence.
    reason: z.string().min(1),
  }),
]);
const deliverySchema = z.array(entrySchema).min(1);

export type SecretDeliveryEntry = z.infer<typeof entrySchema>;
export type SecretPlaintextEntry = Extract<SecretDeliveryEntry, { delivery: 'plaintext' }>;
export type SecretPlaceholderEntry = Extract<SecretDeliveryEntry, { delivery: 'placeholder' }>;

/**
 * The delivery the Server reported for exactly these secrets; null for an older Server that
 * reports none. A report this app cannot read, or one for other secrets, is
 * `unreadable`: read as absent it would drop the plaintext warning it may carry.
 */
export function secretDeliveryOf(
  value: unknown,
  references: readonly string[],
): readonly SecretDeliveryEntry[] | 'unreadable' | null {
  if (value === undefined || value === null) return null;
  const parsed = deliverySchema.safeParse(value);
  if (!parsed.success) return 'unreadable';
  // Exactly these secrets: an entry for another one would raise a warning, or an
  // acknowledgement, for a secret the card does not show.
  const reported = new Set(parsed.data.map((entry) => entry.reference));
  const requested = new Set(references);
  // One entry each: two for the same secret could contradict each other.
  return parsed.data.length === reported.size &&
    reported.size === requested.size &&
    [...requested].every((reference) => reported.has(reference))
    ? parsed.data
    : 'unreadable';
}

/** The plaintext entries of a readable delivery. */
export function secretPlaintextEntries(
  delivery: readonly SecretDeliveryEntry[] | 'unreadable' | null,
): readonly SecretPlaintextEntry[] {
  if (delivery === null || delivery === 'unreadable') return [];
  return delivery.filter((entry): entry is SecretPlaintextEntry => entry.delivery === 'plaintext');
}

/** Why a secret goes out in plaintext, as one sentence. */
export function plaintextReasonSentence(reason: string): string {
  switch (reason) {
    case 'no_destinations':
      return 'This secret has no destinations.';
    case 'requested':
      return 'The agent requested plaintext even though this secret has destinations.';
    default:
      return 'Verity delivers this secret in plaintext.';
  }
}
