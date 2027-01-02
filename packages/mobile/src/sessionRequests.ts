import { z } from 'zod';

/**
 * The current turn's unanswered `verity:choices` block, as the session list
 * carries it. Options keep the agent's labels verbatim: a label is what is sent
 * as the answer. A block that no longer parses (a newer server, a malformed
 * option) reads as "no open question" rather than failing the whole list.
 */
export const openChoicesSchema = z.object({
  question: z.string().optional(),
  options: z
    .array(z.object({ label: z.string().min(1), recommended: z.boolean().optional() }))
    .min(1),
  multiSelect: z.boolean().optional(),
});

/** The question a session waits on, as its summary carries it. Both are absent on
 * older servers, while the session works and after an answer. */
export const openQuestionFields = {
  openChoices: openChoicesSchema.optional().catch(undefined),
  /** Names the question, offered choices and prose alike: a later one has another
   * number. */
  openQuestionSeq: z.number().int().nonnegative().optional().catch(undefined),
};

/** Whether a session's requests are for the requester (ADR 0023): its questions,
 * plans and mockups on the session, a prompt's own on each permission request.
 * ABSENT = older server or no accounts, so everything is for whoever sees it. */
export const addressedToViewerSchema = z.boolean().optional().catch(undefined);
