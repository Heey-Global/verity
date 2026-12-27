import { fireEvent, render, waitFor } from '@testing-library/react-native';

import CheckoutCleanupScreen from '../app/settings/checkout-cleanup';

const mockGet = jest.fn();
const mockSet = jest.fn();
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => ({
  createVerityClient: () => ({ getCheckoutCleanup: mockGet, setCheckoutCleanup: mockSet }),
}));

const none = { count: 0, bytes: 0, unmeasured: 0 };
const status = {
  mode: 'report',
  observedAt: 1,
  complete: true,
  eligible: { count: 60, bytes: 3_000_000_000, unmeasured: 2 },
  kept: [{ reason: 'changes', count: 4, bytes: 0, unmeasured: 4 }],
  removed: { ...none, lastAt: null },
  copies: { count: 0, nextDeletionAt: null },
  unchangedDays: 30,
  copyDays: 14,
};

beforeEach(() => {
  mockGet.mockReset().mockResolvedValue(status);
  mockSet.mockReset().mockImplementation((mode: string) => Promise.resolve({ ...status, mode }));
});

it('shows what would be removed and what is kept', async () => {
  const screen = await render(<CheckoutCleanupScreen />);
  expect(await screen.findByText(/Can be removed: 60 folders, at least 3/)).toBeTruthy();
  expect(screen.getByText('Kept, Unsaved changes: 4 folders')).toBeTruthy();
});

it('names both periods and asks before it switches removal on', async () => {
  const screen = await render(<CheckoutCleanupScreen />);
  await fireEvent.press(await screen.findByLabelText('Remove automatically'));
  expect(mockSet).not.toHaveBeenCalled();
  expect(screen.getByText(/unchanged for 30 days.*for 14 days/)).toBeTruthy();
  const buttons = screen.getAllByText('Remove automatically');
  await fireEvent.press(buttons[buttons.length - 1]!);
  await waitFor(() => expect(mockSet).toHaveBeenCalledWith('remove'));
});

it('switches off without a question', async () => {
  const screen = await render(<CheckoutCleanupScreen />);
  await fireEvent.press(await screen.findByLabelText('Off'));
  await waitFor(() => expect(mockSet).toHaveBeenCalledWith('off'));
});

it('keeps the message after a failed change, until one succeeds', async () => {
  mockSet.mockRejectedValueOnce(new Error('offline'));
  const screen = await render(<CheckoutCleanupScreen />);
  await fireEvent.press(await screen.findByLabelText('Off'));
  expect(await screen.findByText('The setting was not changed. Try again.')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Off'));
  await waitFor(() => expect(screen.queryByText(/not changed/)).toBeNull());
});
