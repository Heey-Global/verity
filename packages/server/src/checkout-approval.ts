import { randomUUID } from 'node:crypto';
import { z } from 'zod';

export const removalRequest = z
  .object({
    projectId: z.string().min(1).max(128),
    action: z.literal('remove_verified_checkouts'),
    // Apps that do not know this field show the raw request instead of a card
    // that promises nothing is deleted.
    deleteRegenerable: z.literal(true),
    review: z.string().uuid(),
    items: z
      .array(z.string().regex(/^[0-9a-f]{16}$/))
      .min(1)
      .max(5),
  })
  .strict();
type Evidence = { id: string; group: string; fingerprint: string | null; bytes: number | null };
export type Selection = z.infer<typeof removalRequest>;

// Volatile by design. A restart or eviction invalidates pending reviews.
export function reviewReceipts() {
  const records = new Map<
    string,
    { project: string; expires: number; entries: Map<string, Evidence> }
  >();
  return {
    issue(project: string, items: Evidence[]) {
      const entries = new Map(
        items.filter((i) => i.group === 'pushed' && i.fingerprint).map((i) => [i.id, { ...i }]),
      );
      if (!entries.size) return null;
      if (records.size >= 128) records.delete(records.keys().next().value!);
      const review = randomUUID(),
        expires = Date.now() + 300000;
      records.set(review, { project, entries, expires });
      return { review, expires, eligible: [...entries.keys()] };
    },
    take(request: Selection) {
      const record = records.get(request.review);
      if (
        !record ||
        record.project !== request.projectId ||
        record.expires <= Date.now() ||
        new Set(request.items).size !== request.items.length ||
        request.items.some((id) => !record.entries.has(id))
      )
        throw new Error('Review unavailable or selection invalid');
      records.delete(request.review);
      return {
        expires: record.expires,
        entries: request.items.map((id) => record.entries.get(id)!),
      };
    },
  };
}
