/**
 * Plain words for two agent tools whose approval cards showed their raw input:
 * publishing a progress update and Claude Code's `ExitPlanMode`.
 *
 * Both summarisers reject any field they do not word, so a card built from them
 * can claim to show the whole request.
 */

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function optionalText(value: unknown): string | null | undefined {
  if (value === undefined) return undefined;
  return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

export interface PublishProgressSummary {
  title: string;
  /** The update in full, as Verity and linked sessions will read it. */
  summary: string;
  /** One line on what the update says about the task. */
  outcome: string;
  outcomeDelivered: boolean;
  blocker?: string;
  requiredDecision?: string;
  explanation: string;
}

export const PUBLISH_PROGRESS_TITLE = 'Share this progress update with Verity?';

const PUBLISH_FIELDS = new Set(['summary', 'outcomeDelivered', 'blocker', 'requiredDecision']);

/** `verity_publish_session_progress`, as the server's `publishSessionProgressRequestSchema` takes it. */
export function publishProgressSummary(input: unknown): PublishProgressSummary | null {
  const fields = record(input);
  if (fields === null || Object.keys(fields).some((key) => !PUBLISH_FIELDS.has(key))) return null;
  const summary = optionalText(fields.summary);
  const blocker = optionalText(fields.blocker);
  const requiredDecision = optionalText(fields.requiredDecision);
  if (typeof summary !== 'string' || blocker === null || requiredDecision === null) return null;
  if (typeof fields.outcomeDelivered !== 'boolean') return null;
  const delivered = fields.outcomeDelivered;
  return {
    title: PUBLISH_PROGRESS_TITLE,
    summary,
    outcome: delivered ? 'Marks the task as done' : 'The task is still in progress',
    outcomeDelivered: delivered,
    ...(blocker === undefined ? {} : { blocker }),
    ...(requiredDecision === undefined ? {} : { requiredDecision }),
    explanation: delivered
      ? 'Marks the task as done. Verity and linked sessions read this as the session’s current state.'
      : 'Verity and linked sessions read this as the session’s current state.',
  };
}

export const EXIT_PLAN_MODE_TITLE = 'Approve this plan and start implementing?';
/** Shown on every `ExitPlanMode` card, including one whose input no summariser reads:
 *  approving it still ends plan mode. */
export const EXIT_PLAN_MODE_CAVEAT =
  'Approving ends plan mode: the agent starts implementing this plan and may change files.';

/** Claude Code's `ExitPlanMode`: approving it ends plan mode, so the agent starts
 *  implementing the plan and may change files. The plan is Markdown. */
export function exitPlanModeSummary(input: unknown): { title: string; plan: string } | null {
  const fields = record(input);
  if (fields === null || Object.keys(fields).some((key) => key !== 'plan')) return null;
  const plan = optionalText(fields.plan);
  return typeof plan === 'string' ? { title: EXIT_PLAN_MODE_TITLE, plan } : null;
}
