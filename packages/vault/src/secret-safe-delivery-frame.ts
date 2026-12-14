import { z } from 'zod';

export const protectionRequiredFrameSchema = z
  .object({
    type: z.literal('protection-required'),
    delivery: z.looseObject({
      type: z.enum(['release', 'use-http', 'placeholder-issue']),
    }),
  })
  .strict();

export function deliveryFrame<T extends { type: 'release' | 'use-http' | 'placeholder-issue' }>(
  delivery: T,
  requireProtection: boolean | undefined,
) {
  return requireProtection ? { type: 'protection-required', delivery } : delivery;
}
