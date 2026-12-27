import { z } from 'zod';

const count = z.number().int().nonnegative();

/** `report` checks and counts, but removes nothing. */
export const checkoutCleanupModeSchema = z.enum(['off', 'report', 'remove']);
export type CheckoutCleanupMode = z.infer<typeof checkoutCleanupModeSchema>;

/** Why a checkout without a session is kept. */
export const checkoutKeepReasonSchema = z.enum([
  'ownership_incomplete',
  'recent',
  'in_use',
  'changes',
  'ignored_files',
  'stash',
  'git_operation',
  'nested_repository',
  'not_published',
  'not_regenerable',
  'not_checkable',
  'backup_running',
]);
export type CheckoutKeepReason = z.infer<typeof checkoutKeepReasonSchema>;

const sum = z.object({ count, bytes: count, unmeasured: count });

export const checkoutCleanupSchema = z.object({
  mode: checkoutCleanupModeSchema,
  observedAt: count.nullable(),
  /** Whether every checkout has been looked at and every project could be read. */
  complete: z.boolean(),
  eligible: sum,
  kept: z.array(sum.extend({ reason: checkoutKeepReasonSchema })),
  removed: sum.extend({ lastAt: count.nullable() }),
  copies: z.object({ count, nextDeletionAt: count.nullable() }),
  unchangedDays: count,
  copyDays: count,
});
export type CheckoutCleanup = z.infer<typeof checkoutCleanupSchema>;
