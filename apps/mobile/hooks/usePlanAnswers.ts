import { useState } from 'react';

export function usePlanAnswers(
  sessionId: string,
  revision: number | undefined,
  send: (answer: string) => Promise<boolean>,
  scroll: (force: boolean) => void,
) {
  const [answered, setAnswered] = useState<{ sessionId: string; revision: number }>();
  const answeredPlan = answered?.sessionId === sessionId && answered.revision === revision;
  function answerPlan(answer: string) {
    if (revision === undefined) return;
    void send(answer).then((accepted) => {
      if (!accepted) return;
      setAnswered({ sessionId, revision });
      scroll(true);
    });
  }
  return { answeredPlan, answerPlan };
}
