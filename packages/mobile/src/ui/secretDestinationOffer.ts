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
  const { secretDestination, url } = input as { secretDestination?: unknown; url?: unknown };
  const parsed = offerSchema.safeParse(secretDestination);
  if (!parsed.success || typeof url !== 'string') return null;
  // The card offers only the host the request actually goes to.
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  return host === parsed.data.host ? parsed.data : null;
}
