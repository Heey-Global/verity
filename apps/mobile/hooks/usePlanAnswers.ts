import { planProposalContent } from '@verity/mobile';
import { useState } from 'react';

type Message = { id: string; kind: string; text?: string | undefined; peer?: unknown };

export function usePlanAnswers(
  sessionId: string,
  revision: number | undefined,
  messages: readonly Message[],
  markdown: string | null | undefined,
  send: (answer: string) => Promise<boolean>,
  scroll: (force: boolean) => void,
) {
  const [submission, setSubmission] = useState<{
    sessionId: string;
    revision: number;
    answer: string;
    after: string | undefined;
  }>();
  // A queued or retracted message isn't a delivered answer. Only count operator
  // messages appended after the question was submitted, never an older duplicate.
  const current =
    submission?.sessionId === sessionId && submission.revision === revision
      ? submission
      : undefined;
  const start =
    current?.after === undefined ? 0 : messages.findIndex((m) => m.id === current.after) + 1;
  const answeredPlan =
    current !== undefined &&
    (current.after === undefined || start > 0) &&
    messages.some(
      (m, i) => i >= start && m.kind === 'user-text' && !m.peer && m.text === current.answer,
    );
  function answerPlan(answer: string) {
    if (revision === undefined || !markdown) return;
    const after = messages.at(-1)?.id;
    void send(answer).then((accepted) => {
      if (!accepted) return;
      if (planProposalContent(markdown).decisions.every((d) => d.options.length > 0))
        setSubmission({ sessionId, revision, answer, after });
      scroll(true);
    });
  }
  return { answeredPlan, answerPlan };
}
