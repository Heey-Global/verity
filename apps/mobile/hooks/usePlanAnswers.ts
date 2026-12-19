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
export function planAnswered(
  messages: readonly Message[],
  revision: number | undefined,
  markdown: string | null | undefined,
) {
  if (!markdown || revision === undefined) return false;
  const decisions = planProposalContent(markdown).decisions;
  if (!decisions.length || decisions.some((d) => !d.options.length)) return false;
  let answered = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.kind === 'tool-call') {
      const presented = planProposal(m.tool);
      if (presented === null || m.tool.name === 'ExitPlanMode') continue;
      const version = planProposalRevision(m.tool);
      return answered && presented.trim() === markdown.trim() && version === revision;
    }
    if (m?.kind !== 'user-text' || m.peer || answered || m.attachments?.length) continue;
    const lines = m.text.split('\n');
    answered =
      lines.length === decisions.length &&
      decisions.every((d, j) => d.options.some((o) => planDecisionAnswer(d, o) === lines[j]));
  }
  return false;
}
export function usePlanAnswers(
  active: boolean,
  revision: number | undefined,
  messages: readonly Message[],
  markdown: string | null | undefined,
  send: (answer: string) => Promise<boolean>,
  scroll: (force: boolean) => void,
) {
  const [reopened, setReopened] = useState<number>();
  const reopenPlan = useCallback(() => setReopened(revision), [revision]);
  const answeredPlan = useMemo(
    () => active && planAnswered(messages, revision, markdown),
    [active, messages, revision, markdown],
  );
  function answerPlan(answer: string) {
    void send(answer).then((accepted) => {
      if (accepted) {
        setReopened(undefined);
        scroll(true);
      }
    });
  }
  return { answeredPlan: answeredPlan && reopened !== revision, answerPlan, reopenPlan };
}
