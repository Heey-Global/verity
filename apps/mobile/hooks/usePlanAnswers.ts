import { useCallback, useState } from 'react';

export function usePlanAnswers(
  sessionId: string,
  revision: number | undefined,
  send: (answer: string) => Promise<boolean>,
  scroll: (force: boolean) => void,
) {
  const [answered, setAnswered] = useState<{
    sessionId: string;
    revision: number;
    answer: string;
  }>();
  const answeredPlan = answered?.sessionId === sessionId && answered.revision === revision;
  function answerPlan(answer: string) {
    if (revision === undefined) return;
    void send(answer).then((accepted) => {
      if (!accepted) return;
      setAnswered({ sessionId, revision, answer });
      scroll(true);
    });
  }
  const restoreAnswers = useCallback(
    (turns: readonly { prompt: string }[]) => {
      setAnswered((current) =>
        current?.sessionId === sessionId &&
        current.revision === revision &&
        turns.some((turn) => turn.prompt === current.answer)
          ? undefined
          : current,
      );
    },
    [sessionId, revision],
  );
  return { answeredPlan, answerPlan, restoreAnswers };
}
