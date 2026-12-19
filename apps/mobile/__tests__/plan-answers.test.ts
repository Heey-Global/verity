import { act, renderHook } from '@testing-library/react-native';
import { usePlanAnswers } from '../hooks/usePlanAnswers';

it.each([true, false])(
  'waits for delivery and keeps chat-only decisions pinned (mixed: %s)',
  async (mixed) => {
    const markdown =
      '# Plan\n## Open decisions\n1. **Proceed?** — Yes | No' +
      (mixed ? '\n2. **Which date?**' : '');
    const send = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const scroll = jest.fn();
    const answer = { id: 'old', kind: 'user-text', text: 'Proceed? → Yes' };
    const view = await renderHook(
      ({ revision, messages }: { revision: number; messages: (typeof answer)[] }) =>
        usePlanAnswers('s', revision, messages, markdown, send, scroll),
      { initialProps: { revision: 1, messages: [answer] } },
    );
    await act(async () => view.result.current.answerPlan(answer.text));
    expect(scroll).not.toHaveBeenCalled();
    await act(async () => view.result.current.answerPlan(answer.text));
    expect(view.result.current.answeredPlan).toBe(false);
    const messages = [answer, { ...answer, id: 'new' }];
    await view.rerender({ revision: 1, messages });
    expect(view.result.current.answeredPlan).toBe(!mixed);
    await view.rerender({ revision: 2, messages });
    expect(view.result.current.answeredPlan).toBe(false);
  },
);
