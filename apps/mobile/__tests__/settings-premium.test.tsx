import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());
jest.mock('../components/premium/Confetti', () => ({ Confetti: () => null }));
jest.mock('expo-haptics', () => ({
  notificationAsync: jest.fn().mockResolvedValue(undefined),
  NotificationFeedbackType: { Success: 'success' },
}));
import PremiumScreen from '../app/settings/premium';
import {
  makeClient,
  makeSettings,
  mockCreateVerityClient,
  mockPush,
  resetSettingsHarness,
} from './support/settingsHarness';

const diagnostics = (control: 'connected' | 'rejected' = 'connected') => ({
  control,
  sharing: 'ready',
  remoteControl: 'ready',
  features: {
    sharing: { granted: true, enabled: true, effective: true },
    remoteAccess: { granted: true, enabled: true, effective: true },
  },
});
afterEach(() => {
  resetSettingsHarness();
  jest.restoreAllMocks();
});
function clientWithKey(configured = false) {
  const settings = makeSettings({ uplinkSubscriptionKeyConfigured: configured });
  const update = jest.fn(async (patch) => ({
    ...settings,
    ...patch,
    uplinkSubscriptionKeyConfigured: patch.uplinkSubscriptionKey !== null,
  }));
  const client = makeClient('unlocked', { settings, updateVeritySettings: update });
  client.getUplinkDiagnostics = jest.fn().mockResolvedValue(diagnostics());
  mockCreateVerityClient.mockReturnValue(client);
  return { client, update };
}
it('explains Premium before accepting a key and celebrates only confirmed activation', async () => {
  const { update } = clientWithKey();
  await render(<PremiumScreen />);
  expect(await screen.findByText('reachable anywhere.')).toBeOnTheScreen();
  expect(screen.queryByLabelText(/^Uplink subscription key(,|$)/)).toBeNull();
  await fireEvent.press(screen.getByLabelText(/^Enter subscription key(,|$)/));
  await fireEvent.changeText(
    screen.getByPlaceholderText('Paste your subscription key'),
    'fixture-key',
  );
  await fireEvent.press(screen.getByLabelText(/^Activate(,|$)/));
  expect(await screen.findByText('Premium is active')).toBeOnTheScreen();
  expect(update).toHaveBeenCalledWith({ uplinkSubscriptionKey: 'fixture-key' });
  await fireEvent.press(screen.getByLabelText(/^Continue(,|$)/));
  expect(screen.getByText('Subscription')).toBeOnTheScreen();
  expect(screen.getByLabelText(/^Online sharing(,|$)/)).toBeOnTheScreen();
});
it('does not celebrate a rejected key and keeps replacement available', async () => {
  const { client } = clientWithKey();
  client.getUplinkDiagnostics = jest
    .fn()
    .mockResolvedValue({ ...diagnostics('rejected'), reason: 'unknown_key' });
  await render(<PremiumScreen />);
  await fireEvent.press(await screen.findByLabelText(/^Enter subscription key(,|$)/));
  await fireEvent.changeText(screen.getByPlaceholderText('Paste your subscription key'), 'bad-key');
  await fireEvent.press(screen.getByLabelText(/^Activate(,|$)/));
  expect(
    await screen.findByText('This key is not known to Verity Uplink. Check it in your account.'),
  ).toBeOnTheScreen();
  // The reason is explained under the field; the key stays so it can be corrected.
  expect(screen.getByRole('alert', { name: /^Unknown\. / })).toBeOnTheScreen();
  expect(screen.getByLabelText(/^Uplink subscription key(,|$)/).props.value).toBe('bad-key');
  expect(screen.queryByText('Premium is active')).toBeNull();
});
it('confirms revocation before switching Online sharing off', async () => {
  const { update } = clientWithKey(true);
  await render(<PremiumScreen />);
  await fireEvent.press(await screen.findByLabelText(/^Online sharing(,|$)/));
  expect(update).not.toHaveBeenCalled();
  expect(screen.getByText('Turn off Online sharing?')).toBeOnTheScreen();
  expect(screen.getByText('Active public links will be revoked.')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Turn off' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith({ premiumSharingEnabled: false }));
});

// Dismissing the question must never be read as consent to revoke links.
it('keeps Online sharing on when the confirmation is cancelled', async () => {
  const { update } = clientWithKey(true);
  await render(<PremiumScreen />);
  await fireEvent.press(await screen.findByLabelText(/^Online sharing(,|$)/));
  await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByText('Turn off Online sharing?')).toBeNull());
  expect(update).not.toHaveBeenCalled();
});

it('removes the subscription key only after it is confirmed', async () => {
  const { update } = clientWithKey(true);
  await render(<PremiumScreen />);
  await fireEvent.press(await screen.findByRole('button', { name: 'Remove subscription key' }));
  expect(update).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Remove key' }));
  await waitFor(() => expect(update).toHaveBeenCalledWith({ uplinkSubscriptionKey: null }));
});
it('hides switches for servers that predate feature preferences', async () => {
  const { client } = clientWithKey(true);
  client.getVeritySettings = jest.fn().mockResolvedValue(
    makeSettings({
      uplinkSubscriptionKeyConfigured: true,
      premiumSharingEnabled: undefined,
      premiumRemoteAccessEnabled: undefined,
    }),
  );
  await render(<PremiumScreen />);
  expect(await screen.findByText('Subscription')).toBeOnTheScreen();
  expect(screen.queryByRole('switch')).toBeNull();
});

it('allows activation after successfully loading an empty settings record', async () => {
  const { client, update } = clientWithKey();
  client.getVeritySettings = jest.fn().mockResolvedValue(null);
  await render(<PremiumScreen />);
  await fireEvent.press(await screen.findByLabelText(/^Enter subscription key(,|$)/));
  await fireEvent.changeText(
    screen.getByPlaceholderText('Paste your subscription key'),
    'first-key',
  );
  await fireEvent.press(screen.getByLabelText(/^Activate(,|$)/));
  expect(await screen.findByText('Premium is active')).toBeOnTheScreen();
  expect(update).toHaveBeenCalledWith({ uplinkSubscriptionKey: 'first-key' });
});

it('retries failed switch writes from the error banner', async () => {
  const { client, update } = clientWithKey(true);
  update.mockRejectedValueOnce(new Error('offline'));
  await render(<PremiumScreen />);
  await fireEvent.press(await screen.findByLabelText(/^Online sharing(,|$)/));
  await fireEvent.press(screen.getByRole('button', { name: 'Turn off' }));
  await fireEvent.press(await screen.findByText('Retry'));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
  expect(update).toHaveBeenLastCalledWith({ premiumSharingEnabled: false });
  expect(client.getVeritySettings).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(screen.queryByText('Retry')).toBeNull());
});

it('shows the managed subscription as one card with tag, switches and a diagnostics entry', async () => {
  clientWithKey(true);
  await render(<PremiumScreen />);
  expect(await screen.findByText('Active')).toBeOnTheScreen();
  expect(screen.getByText('Connected to Uplink')).toBeOnTheScreen();
  expect(screen.getByText('Soon')).toBeOnTheScreen();
  expect(screen.getAllByRole('switch')).toHaveLength(2);
  expect(screen.getByText('Uplink connected · all features on')).toBeOnTheScreen();
  expect(screen.queryByLabelText(/^Enter subscription key(,|$)/)).toBeNull();
});

it('accepts a verified activation that already returned to idle', async () => {
  const { client } = clientWithKey();
  client.getUplinkDiagnostics = jest.fn().mockResolvedValue({
    ...diagnostics(),
    control: 'idle',
    entitlement: 'checked',
    sharing: 'unavailable',
    remoteControl: 'unavailable',
  });
  await render(<PremiumScreen />);
  await fireEvent.press(await screen.findByLabelText(/^Enter subscription key(,|$)/));
  await fireEvent.changeText(
    screen.getByPlaceholderText('Paste your subscription key'),
    'fixture-key',
  );
  await fireEvent.press(screen.getByLabelText(/^Activate(,|$)/));
  expect(await screen.findByText('Premium is active')).toBeOnTheScreen();
});

it('ignores Return on an empty key field so a stored key is never overwritten', async () => {
  const { update } = clientWithKey(true);
  await render(<PremiumScreen />);
  await fireEvent.press(await screen.findByLabelText(/^Replace subscription key(,|$)/));
  await fireEvent(screen.getByLabelText(/^Uplink subscription key(,|$)/), 'submitEditing');
  expect(update).not.toHaveBeenCalled();
});

// The rights check moved here from Diagnostics; it is where a subscriber looks.
it('asks Uplink again for the subscription rights from the Uplink card', async () => {
  const { client } = clientWithKey(true);
  client.checkUplinkEntitlements = jest.fn().mockResolvedValue(diagnostics());
  await render(<PremiumScreen />);
  await fireEvent.press(
    await screen.findByLabelText('Check the Uplink connection and subscription rights'),
  );
  await waitFor(() => expect(client.checkUplinkEntitlements).toHaveBeenCalledTimes(1));
});

it('mentions Verity Backup only where the subscription includes it and links to its switch', async () => {
  const { client } = clientWithKey(true);
  const { unmount } = await render(<PremiumScreen />);
  expect(await screen.findByLabelText(/^Remote access(,|$)/)).toBeOnTheScreen();
  expect(screen.queryByText('Verity Backup')).toBeNull();
  await unmount();
  client.getUplinkDiagnostics = jest.fn().mockResolvedValue({
    ...diagnostics(),
    // Idle connections report no current grant; the Backup status still knows it.
    features: { ...diagnostics().features, backup: { granted: false } },
  });
  const status = { available: true, configured: true, alerts: [] };
  client.getBackupStatus = jest.fn().mockResolvedValue(status);
  const without = await render(<PremiumScreen />);
  await waitFor(() => expect(client.getBackupStatus).toHaveBeenCalled());
  expect(screen.queryByText('Verity Backup')).toBeNull();
  await without.unmount();
  client.getBackupStatus = jest.fn().mockResolvedValue({ ...status, remote: { enabled: false } });
  await render(<PremiumScreen />);
  expect(await screen.findByText('Set up')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: /^Verity Backup/ }));
  expect(mockPush).toHaveBeenCalledWith('/settings/backup');
});
