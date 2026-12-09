import { z } from 'zod';

/**
 * How each secret of a command or dev server reaches the program (ADR 0036). The Server
 * writes it as `secretDelivery`: a secret with destinations goes out as a placeholder
 * bound to them, any other one in plaintext, which needs its own approval. The Server
 * always sets the field on the cards it raises, so a value of that name in the agent's
 * input never reaches a card.
 */
const reference = z.string().min(1).max(200);
const entrySchema = z.discriminatedUnion('delivery', [
  z.object({
    reference,
    delivery: z.literal('placeholder'),
    destinations: z.array(z.string().min(1).max(253)).min(1).max(32),
  }),
  z.object({
    reference,
    delivery: z.literal('plaintext'),
    // A reason this app does not know still shows the warning, under a generic sentence.
    reason: z.string().min(1).max(64),
  }),
]);
const deliverySchema = z.array(entrySchema).min(1).max(16);

export type SecretDeliveryEntry = z.infer<typeof entrySchema>;
export type SecretPlaintextEntry = Extract<SecretDeliveryEntry, { delivery: 'plaintext' }>;
export type SecretPlaceholderEntry = Extract<SecretDeliveryEntry, { delivery: 'placeholder' }>;

/** The delivery the Server reported, or null for an older Server that reports none. */
export function secretDeliveryOf(value: unknown): readonly SecretDeliveryEntry[] | null {
  const parsed = deliverySchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** The plaintext entries of a card's input; empty when the Server reports no plaintext. */
export function secretPlaintextEntries(value: unknown): readonly SecretPlaintextEntry[] {
  return (secretDeliveryOf(value) ?? []).filter(
    (entry): entry is SecretPlaintextEntry => entry.delivery === 'plaintext',
  );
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
