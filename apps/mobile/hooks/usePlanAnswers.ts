import {
  currentPlanProposal,
  planProposal,
  planProposalRevision,
  planProposalContent,
  planDecisionAnswer,
  type Message,
  type PendingPermission,
  type PermissionDecision,
} from '@verity/mobile';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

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
  const proposal = currentPlanProposal(messages);
  if (
    !proposal ||
    planProposalRevision(proposal.tool) !== revision ||
    planProposal(proposal.tool)?.trim() !== markdown.trim()
  )
    return undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m === proposal) break;
    if (m?.kind !== 'user-text' || m.peer || m.attachments?.length) continue;
    const lines = m.text.split('\n');
    if (
      lines.length === decisions.length &&
      decisions.every((d, j) => d.options.some((o) => planDecisionAnswer(d, o) === lines[j]))
    )
      return m.id;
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

/**
 * Sends a chat turn and, while a plan is up for decision, declines Claude's own
 * `ExitPlanMode` prompt with it. The plan card hides that prompt; if the server has
 * not declined it itself, it would hold the turn and the reply would wait unseen.
 */
export function usePlanReply<Args extends unknown[]>(
  send: (...args: Args) => Promise<boolean>,
  /** The waiting request while a plan is up for decision; `false` without a plan. */
  pending: PendingPermission | null | undefined | false,
  decide: (toolUseId: string, decision: PermissionDecision) => void,
): (...args: Args) => Promise<boolean> {
  // Read once the send is accepted: the prompt may appear or settle meanwhile.
  const exit = useRef<string>(undefined);
  useLayoutEffect(() => {
    exit.current = pending && pending.tool === 'ExitPlanMode' ? pending.toolUseId : undefined;
  }, [pending]);
  return useCallback(
    async (...args: Args) => {
      const accepted = await send(...args);
      if (accepted && exit.current !== undefined) decide(exit.current, { behavior: 'deny' });
      return accepted;
    },
    [send, decide],
  );
}
