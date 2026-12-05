import type { InboxAction } from '@verity/mobile';
import { fireEvent, render, screen } from '@testing-library/react-native';

import { Button } from '../ui';
import { AnswerButtons, INLINE_ANSWERS, SHORT_ANSWER } from './AnswerSheet';

jest.mock('../ui', () => {
  const actual = jest.requireActual<typeof import('../ui')>('../ui');
  return { ...actual, Button: jest.fn(actual.Button) };
});

beforeEach(() => jest.clearAllMocks());

const answer = (label: string): InboxAction => ({
  kind: 'answer',
  label,
  answer: label,
  sessionId: 's1',
});

it('shows the maximum short answers as small answer buttons', async () => {
  const onAnswer = jest.fn();
  const answers = Array.from({ length: INLINE_ANSWERS }, (_, i) =>
    answer(`${String(i)}${'x'.repeat(SHORT_ANSWER - 1)}`),
  );
  await render(
    <AnswerButtons
      answers={answers}
      pending={false}
      disabled={false}
      onAnswer={onAnswer}
      onMore={jest.fn()}
    />,
  );
  expect(screen.getAllByRole('button')).toHaveLength(INLINE_ANSWERS);
  expect(Button).toHaveBeenCalledTimes(INLINE_ANSWERS);
  for (const [props] of jest.mocked(Button).mock.calls) {
    expect(props).toMatchObject({ size: 'small', variant: 'answer' });
  }
  await fireEvent.press(screen.getByRole('button', { name: answers[0]!.label }));
  expect(onAnswer).toHaveBeenCalledWith(answers[0]);
});

it.each(['long', 'many'])('groups all %s answers into one sheet entry', async (kind) => {
  const onAnswer = jest.fn();
  const onMore = jest.fn();
  const answers =
    kind === 'long'
      ? [answer('x'.repeat(SHORT_ANSWER + 1)), answer('Short')]
      : Array.from({ length: INLINE_ANSWERS + 1 }, (_, i) => answer(String(i)));
  await render(
    <AnswerButtons
      answers={answers}
      pending={false}
      disabled={false}
      onAnswer={onAnswer}
      onMore={onMore}
    />,
  );
  expect(screen.queryByText(answers[0]!.label)).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: `${String(answers.length)} answers` }));
  expect(onMore).toHaveBeenCalledTimes(1);
  expect(onAnswer).not.toHaveBeenCalled();
});

it('locks a pending answer group against reopening', async () => {
  const onMore = jest.fn();
  await render(
    <AnswerButtons
      answers={[answer('x'.repeat(SHORT_ANSWER + 1))]}
      pending="answer:pending"
      disabled
      onAnswer={jest.fn()}
      onMore={onMore}
    />,
  );
  expect(screen.getByTestId('button-spinner')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: '1 answers' }));
  expect(onMore).not.toHaveBeenCalled();
});
