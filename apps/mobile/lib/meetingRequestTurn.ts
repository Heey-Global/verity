import type { VerityClient } from '@verity/mobile';

import { meetingRequestPrompt, researchPrompt } from './liveMeetingInsights';
import { meetingResearchModel } from './meetingResearchModel';

/**
 * The turn a meeting request sends: the model chosen for the meeting and the prompt,
 * pointed at the project the meeting answers from. A meeting whose project cannot be
 * read right now still gets its answer, just without project knowledge.
 */
export async function meetingRequestTurn(
  client: VerityClient,
  input: {
    sessionId: string;
    meetingId: string;
    kind: 'research' | 'request';
    request: string;
    transcript: string;
    requestId: string;
    questionId?: string | undefined;
    questionTitle?: string | undefined;
  },
): Promise<{ model?: string; prompt: string }> {
  const [model, knowledge] = await Promise.all([
    meetingResearchModel(client, input.sessionId, input.meetingId),
    Promise.resolve()
      .then(() => client.meetingKnowledge.project(input.sessionId, input.meetingId))
      .catch(() => null),
  ]);
  const prompt = (input.kind === 'research' ? researchPrompt : meetingRequestPrompt)(
    input.meetingId,
    input.request,
    input.transcript,
    input.requestId,
    input.questionId,
    input.questionTitle,
    knowledge,
  );
  return { ...(model ? { model } : {}), prompt };
}
