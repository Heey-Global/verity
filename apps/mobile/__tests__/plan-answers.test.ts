import type { Message } from '@verity/mobile';
import { planAnswered } from '../hooks/usePlanAnswers';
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
