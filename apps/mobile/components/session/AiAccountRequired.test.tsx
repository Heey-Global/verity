// The card replaces a refusal the person would otherwise meet only after writing
// a message. It has to lead to the account screen, and once they come back from
// connecting one, ask again: a stale refusal would keep the composer locked.
import { fireEvent, render, screen } from '@testing-library/react-native';

const mockPush = jest.fn();
let mockFocus: (() => void) | undefined;
jest.mock('expo-router', () => ({
  router: { push: (...args: unknown[]) => mockPush(...args) },
  useFocusEffect: (effect: () => void) => {
    mockFocus = effect;
    effect();
  },
}));

import { AiAccountRequired } from './AiAccountRequired';

it('leads to the AI accounts and asks again on return', async () => {
  const onReturn = jest.fn();
  await render(
    <AiAccountRequired
      reason="Connect your own AI account in Verity to send messages in this shared project."
      onReturn={onReturn}
    />,
  );
  expect(screen.getByText(/send messages in this shared project/)).toBeOnTheScreen();
  expect(onReturn).not.toHaveBeenCalled();

  await fireEvent.press(screen.getByRole('button', { name: 'Connect AI account' }));
  expect(mockPush).toHaveBeenCalledWith('/settings/ai-accounts');

  mockFocus?.();
  expect(onReturn).toHaveBeenCalledTimes(1);
});
