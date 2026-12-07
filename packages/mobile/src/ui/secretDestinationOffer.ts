import { z } from 'zod';

/**
 * The destination an approval card may offer to remember (ADR 0036). The Server writes
 * it into the card's input for a brokered HTTP request whose secrets have no
 * destination yet; anything else in that field is ignored.
 */
const offerSchema = z.object({
  projectId: z.string().min(1),
  host: z.string().min(1).max(253),
  references: z.array(z.string().min(1)).min(1),
});
export type SecretDestinationOffer = z.infer<typeof offerSchema>;

export function secretDestinationOffer(input: unknown): SecretDestinationOffer | null {
  if (input === null || typeof input !== 'object') return null;
  const parsed = offerSchema.safeParse(
    (input as { secretDestination?: unknown }).secretDestination,
  );
  return parsed.success ? parsed.data : null;
}
