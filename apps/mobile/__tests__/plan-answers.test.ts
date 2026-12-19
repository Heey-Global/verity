import { act, renderHook } from '@testing-library/react-native';
import { groupRows, type Message } from '@verity/mobile';
import { planAnswerId, usePlanAnswers } from '../hooks/usePlanAnswers';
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
  expect(planAnswerId([answer, proposal(plan)], 2, plan)).toBeUndefined();
  expect(planAnswerId([proposal(plan), answer], 2, plan)).toBe(answer.id);
  expect(planAnswerId([proposal(plan), answer], 3, plan)).toBeUndefined();
});
it('keeps chat-only decisions pinned after a partial answer', () => {
  const mixed = plan + '\n2. **Which date?**';
  expect(planAnswerId([proposal(mixed), answer], 2, mixed)).toBeUndefined();
});

it('keeps proposals without a revision actionable', () => {
  const row = proposal(plan);
  if (row.kind === 'tool-call') delete row.tool.result;
  expect(planAnswerId([row, answer], 2, plan)).toBeUndefined();
});
it('reopens the decision controls from an answered proposal', async () => {
  const view = await renderHook(() =>
    usePlanAnswers(true, 2, [proposal(plan), answer], plan, async () => true, jest.fn()),
  );
  expect(view.result.current.answeredPlan).toBe(true);
  await act(async () => view.result.current.reopenPlan());
  await act(async () => view.result.current.answerPlan('Proceed? → No'));
  expect(view.result.current.answeredPlan).toBe(false);
});

it.each([true, false])(
  'keeps answers on the Verity plan when a native exit arrives (before reply: %s)',
  async (before) => {
    const native = proposal('# Revised plan');
    native.id = 'native';
    if (native.kind === 'tool-call') native.tool.name = 'ExitPlanMode';
    const original = proposal(plan);
    const messages = before ? [original, native, answer] : [original, answer, native];
    const rows = groupRows(messages).filter((row) => row.kind === 'plan-proposal');
    expect(rows.map((row) => [row.message.id, row.latest])).toEqual([
      ['p', true],
      ['native', false],
    ]);
    const view = await renderHook(
      (history: Message[]) => usePlanAnswers(true, 2, history, plan, async () => true, jest.fn()),
      { initialProps: messages },
    );
    expect(view.result.current.answeredPlan).toBe(true);
    await view.rerender([...messages, { ...answer, id: 'implement', text: 'Implement plan' }]);
    expect(view.result.current.answeredPlan).toBe(true);
    expect(planAnswerId(messages, 3, plan)).toBeUndefined();
  },
);
it('keeps native-only proposals available and respects new planning rounds', () => {
  const native = proposal(plan);
  native.id = 'native';
  const start = proposal(plan);
  start.id = 'start';
  if (native.kind === 'tool-call') native.tool.name = 'ExitPlanMode';
  if (start.kind === 'tool-call') start.tool.name = 'verity_start_planning';
  const history = [proposal(plan), answer, start, native];
  expect(planAnswerId(history, 2, plan)).toBeUndefined();
  expect(groupRows(history).at(-1)).toMatchObject({ kind: 'plan-proposal', latest: true });
});
