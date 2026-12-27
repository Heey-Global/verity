import { z } from 'zod';

/** A project's sandbox update status as the Server reports it
 *  (`packages/server/src/sandbox-updates.ts`). */
export const sandboxUpdateSchema = z.object({
  wakeFailure: z
    .object({
      trigger: z.literal('sandbox_wake'),
      reason: z.literal('network_protection'),
      reference: z.string().uuid().optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
  lifecycle: z
    .object({
      phase: z.enum([
        'scheduled',
        'waiting',
        'queued',
        'building',
        'switching',
        'updated',
        'failed',
        'current',
        'unknown',
      ]),
      attemptId: z.string(),
      revision: z.number(),
      phaseSince: z.number(),
      targetVersion: z.string().nullable(),
      schedule: z.enum(['tonight', 'idle']).optional(),
      blockers: z.array(z.string()),
      request: z.literal('rebuild').optional().catch(undefined),
      // Set while activity cannot be verified; a state a newer Server adds is dropped.
      check: z
        .object({
          state: z.enum(['checking', 'timed_out']),
          since: z.number(),
          attempt: z.number().optional(),
        })
        .optional()
        .catch(undefined),
      names: z.array(z.string()).optional(),
      activity: z
        .array(
          z.object({
            kind: z.enum(['session', 'dev_server', 'preview']),
            name: z.string(),
            previews: z.array(z.enum(['local', 'public'])).optional(),
            needsApproval: z.boolean().optional(),
          }),
        )
        .optional()
        .catch(undefined),
      confirmation: z.string().optional(),
      queue: z.object({ position: z.number(), total: z.number() }).optional(),
      build: z
        .object({ step: z.string(), estimatedRemainingSeconds: z.number().optional() })
        .optional(),
      attention: z.object({ required: z.boolean(), since: z.number().optional() }),
      reasonCode: z.string().optional(),
      primaryAction: z.string().optional(),
    })
    .optional()
    .catch(undefined),
  state: z.enum(['current', 'available', 'unknown']),
  kind: z.enum(['normal', 'security']).nullable(),
  category: z.enum(['software', 'security', 'configuration']).nullable(),
  reason: z.string().nullable(),
  current: z.string().nullable(),
  target: z.string().nullable(),
  currentVersion: z.string().nullable(),
  currentRevision: z.string().nullable(),
  targetVersion: z.string().nullable(),
  targetRevision: z.string().nullable(),
  // Whether Verity's own recreate is still expected to close this gap.
  // `state: 'available'` alone is the normal state of the entire fleet for the
  // first minute after every Server update — the relay reconciler rebuilds each
  // sandbox onto the current image — so only `stalled` is worth surfacing.
  // Defaulted rather than required: a Server one release behind this app does not
  // send the field, and reading that as "converging" is exactly right (it is a
  // Server that still reconciles, it just cannot report the verdict).
  selfRepair: z.enum(['converging', 'stalled']).default('converging'),
  // never interrupts a live turn to swap a usable sandbox's image, so a project
  // that never goes idle waits forever — and the server sets this once that wait
  // is long enough to be worth naming, alongside the `stalled` above.
  // Defaulted for the same reason as `selfRepair`: a Server one release behind
  // this app does not send it, and `false` is exactly what that Server means.
  turnBlocked: z.boolean().default(false),
  // What holds a `turnBlocked` update off — `turn`, `dev_server` or `preview` —
  // so the app names the right remedy. Read as plain strings: members a newer
  // Server adds are ignored by the helpers rather than failing the project list.
  blockedBy: z.array(z.string()).default([]),
  scheduledTonight: z.boolean().optional(),
  overdue: z.boolean().optional(),
  recovery: z
    .object({ state: z.enum(['checking', 'ready', 'failed']), at: z.number(), detail: z.string() })
    .optional(),
  // The most recent failed automatic recreate, with its time, so an earlier
  // failure cannot read as the outcome of the attempt running now. Defaulted for
  // the same reason as the fields above.
  lastRepairFailure: z.object({ at: z.string(), message: z.string() }).nullable().default(null),
  // What Verity's own replacement is doing right now: queued for the build slot
  // (`ahead` builds before it), building, or applying. Absent from older Servers
  // and while nothing runs. The phase is a plain string so a phase a newer Server
  // adds is ignored by the helpers, and a malformed value is dropped rather than
  // failing the project list.
  progress: z
    .object({ phase: z.string(), ahead: z.number().nullable().default(null), since: z.string() })
    .optional()
    .catch(undefined),
});
