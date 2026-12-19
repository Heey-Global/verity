import {
  planProposal,
  planProposalRevision,
  planProposalContent,
  planDecisionAnswer,
  type Message,
} from '@verity/mobile';
import { useMemo, useState, useCallback } from 'react';

// Read the answer from the same transcript as the proposal, including on remount.
// Never infer completion from an optimistic echo, a queued send or a peer message.
export function planAnswerId(
  messages: readonly Message[],
  revision: number | undefined,
  markdown: string | null | undefined,
) {
  if (!markdown || revision === undefined) return undefined;
  const decisions = planProposalContent(markdown).decisions;
  if (!decisions.length || decisions.some((d) => !d.options.length)) return undefined;
  let answered: string | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.kind === 'tool-call') {
      const presented = planProposal(m.tool);
      if (presented === null) continue;
      const version = planProposalRevision(m.tool);
      return presented.trim() === markdown.trim() && version === revision ? answered : undefined;
    }
    if (m?.kind !== 'user-text' || m.peer || answered || m.attachments?.length) continue;
    const lines = m.text.split('\n');
    if (
      lines.length === decisions.length &&
      decisions.every((d, j) => d.options.some((o) => planDecisionAnswer(d, o) === lines[j]))
    )
      answered = m.id;
  }
  return undefined;
}
export function usePlanAnswers(
  active: boolean,
  revision: number | undefined,
  messages: readonly Message[],
  markdown: string | null | undefined,
  send: (answer: string) => Promise<boolean>,
  scroll: (force: boolean) => void,
) {
  const [reopened, setReopened] = useState<string>();

  const answeredPlan = useMemo(
    () => (active ? planAnswerId(messages, revision, markdown) : undefined),
    [active, messages, revision, markdown],
  );
  const reopenPlan = useCallback(() => setReopened(answeredPlan), [answeredPlan]);
  function answerPlan(answer: string) {
    void send(answer).then((accepted) => {
      if (accepted) {
        scroll(true);
      }
    });
  }
  return {
    answeredPlan: answeredPlan !== undefined && reopened !== answeredPlan,
    answerPlan,
    reopenPlan,
  };
}
