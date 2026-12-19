import { act, renderHook } from '@testing-library/react-native';
import { usePlanAnswers } from '../hooks/usePlanAnswers';

it('unpins only successfully submitted answers for the current plan', async () => {
  const send = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const scroll = jest.fn();
  const view = await renderHook((revision: number) => usePlanAnswers('s', revision, send, scroll), {
    initialProps: 1,
  });
  await act(async () => view.result.current.answerPlan('Yes'));
  expect(view.result.current.answeredPlan).toBe(false);
  await act(async () => view.result.current.answerPlan('Yes'));
  expect(view.result.current.answeredPlan).toBe(true);
  expect(scroll).toHaveBeenCalledTimes(1);
  await view.rerender(2);
  expect(view.result.current.answeredPlan).toBe(false);
});

it('restores a withdrawn answer without resetting unrelated questions', async () => {
  const view = await renderHook(() => usePlanAnswers('s', 1, async () => true, jest.fn()));
  await act(async () => view.result.current.answerPlan('Yes'));
  await act(async () => view.result.current.restoreAnswers([{ prompt: 'Other' }]));
  expect(view.result.current.answeredPlan).toBe(true);
  await act(async () =>
    view.result.current.restoreAnswers([{ prompt: 'Other' }, { prompt: 'Yes' }]),
  );
  expect(view.result.current.answeredPlan).toBe(false);
});
