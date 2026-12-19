import { act, renderHook } from '@testing-library/react-native';
import type { Message } from '@verity/mobile';
import { planAnswered, usePlanAnswers } from '../hooks/usePlanAnswers';
const plan = '# Plan\n## Open decisions\n1. **Proceed?** — Yes | No';
const proposal = (markdown: string): Message => ({
  kind: 'tool-call',
  id: 'p',
  localId: null,
  createdAt: 1,
  children: [],
  tool: {
    name: 'verity_present_plan',
    state: 'completed',
    input: { plan: markdown },
    result: { planningRevision: 2 },
    createdAt: 1,
    startedAt: null,
    completedAt: null,
    description: null,
  },
});
const answer: Message = {
  kind: 'user-text',
  id: 'a',
  localId: null,
  createdAt: 2,
  text: 'Proceed? → Yes',
};
it('restores a delivered questionnaire from history only for its revision', () => {
  expect(planAnswered([answer, proposal(plan)], 2, plan)).toBe(false);
  expect(planAnswered([proposal(plan), answer], 2, plan)).toBe(true);
  expect(planAnswered([proposal(plan), answer], 3, plan)).toBe(false);
});
it('keeps chat-only decisions pinned after a partial answer', () => {
  const mixed = plan + '\n2. **Which date?**';
  expect(planAnswered([proposal(mixed), answer], 2, mixed)).toBe(false);
});

it('keeps proposals without a revision actionable', () => {
  const row = proposal(plan);
  if (row.kind === 'tool-call') delete row.tool.result;
  expect(planAnswered([row, answer], 2, plan)).toBe(false);
});
it('reopens the decision controls from an answered proposal', async () => {
  const view = await renderHook(() =>
    usePlanAnswers(true, 2, [proposal(plan), answer], plan, async () => true, jest.fn()),
  );
  expect(view.result.current.answeredPlan).toBe(true);
  await act(async () => view.result.current.reopenPlan());
  expect(view.result.current.answeredPlan).toBe(false);
});

it('does not transfer answers to a later native proposal', () => {
  const native = proposal(plan);
  if (native.kind === 'tool-call') native.tool.name = 'ExitPlanMode';
  expect(planAnswered([proposal(plan), answer, native], 2, plan)).toBe(false);
});
