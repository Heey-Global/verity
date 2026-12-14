import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());

import NetworkProtectionScreen from '../app/settings/network-protection';
import { veritySettingsSnapshot } from '../lib/settingsStore';
import {
  makeClient,
  makeSettings,
  mockCreateVerityClient,
  mockPush,
  resetSettingsHarness,
} from './support/settingsHarness';

afterEach(() => resetSettingsHarness());

async function setup(
  enabled: boolean | undefined,
  available: boolean | undefined,
  reason?: string,
) {
  const settings = makeSettings({
    projectEgressEnabled: enabled,
    projectEgressAvailable: available,
    ...(reason ? { projectEgressStatus: { available: available === true, reason } } : {}),
  });
  const update = jest.fn().mockImplementation(async (patch) => ({ ...settings, ...patch }));
  mockCreateVerityClient.mockReturnValue(
    makeClient('unlocked', { settings, updateVeritySettings: update }),
  );
  const view = await render(<NetworkProtectionScreen />);
  const toggle = () => view.getByRole('switch');
  return { update, toggle };
}

it.each([
  [false, true, 'Off', false],
  [true, true, 'On', false],
  [false, false, 'Host service unavailable', true],
  [true, false, 'Host service unavailable', false],
  [undefined, undefined, 'Server update required', true],
] as const)(
  'shows the confirmed mode %s with availability %s',
  async (enabled, available, status, disabled) => {
    const { toggle } = await setup(enabled, available);
    await screen.findByText(status);
    await waitFor(() =>
      expect(toggle().props.accessibilityState?.disabled ?? toggle().props.disabled ?? false).toBe(
        disabled,
      ),
    );
    expect(toggle().props.accessibilityState.checked).toBe(enabled === true);
  },
);

it('saves only the switch without asking to recreate containers', async () => {
  const { update, toggle } = await setup(false, true);
  await screen.findByText('Off');
  await fireEvent.press(toggle());
  await screen.findByText('On');
  expect(update).toHaveBeenCalledWith({ projectEgressEnabled: true });
  expect(veritySettingsSnapshot().applyPending).toBe(false);
});

it('keeps the confirmed mode after a failed save and retries it', async () => {
  const { update, toggle } = await setup(false, true);
  update.mockRejectedValueOnce(new Error('Host unavailable'));
  await screen.findByText('Off');
  await fireEvent.press(toggle());
  await screen.findByText('Could not save settings');
  expect(toggle().props.accessibilityState.checked).toBe(false);
  await fireEvent.press(screen.getByText('Retry'));
  await screen.findByText('On');
  expect(update).toHaveBeenCalledTimes(2);
});

it('can disable protection while the host service is unavailable', async () => {
  const { update, toggle } = await setup(true, false);
  await screen.findByText('Host service unavailable');
  await fireEvent.press(toggle());
  await waitFor(() => expect(toggle().props.accessibilityState.checked).toBe(false));
  expect(update).toHaveBeenCalledWith({ projectEgressEnabled: false });
});

it.each([
  [
    'provisioning_pending',
    'Automatic host service provisioning is pending. Install the next compatible server update.',
  ],
  [
    'assessment_authorization_invalid',
    'The updater could not authorize the Staging host assessment.',
  ],
  [
    'docker_host_unsupported',
    'The Docker version or daemon configuration is not supported for this host assessment.',
  ],
  [
    'native_package_unavailable',
    'A required host package is unavailable from the configured package repositories.',
  ],
  [
    'native_packages_changed',
    'Host packages changed since the last assessment. Verity re-assesses the host automatically.',
  ],
  ['relay_runtime_missing', 'The required project or relay runtime is missing.'],
  ['provisioning_in_progress', 'Automatic host service provisioning is in progress.'],
  [
    'runtime_unsupported',
    'This host does not have a validated runtime profile for network protection.',
  ],
  ['key_unreadable', 'The server cannot read the host service control key.'],
  ['socket_missing', 'The host service control socket is missing. The service may be stopped.'],
  ['authentication_failed', 'The server and host service control keys do not match.'],
  [
    'mandatory_inventory_incomplete',
    'The host has not yet verified all configured broker destinations.',
  ],
  ['timeout', 'The host service did not respond before the readiness deadline.'],
  ['protocol_mismatch', 'The server and host service versions are incompatible.'],
  ['packet_enforcement_unavailable', 'The host service is running without packet enforcement.'],
  ['future_reason', 'The host service is not installed or cannot be reached.'],
])(
  'explains unavailable protection for %s without exposing raw host errors',
  async (reason, message) => {
    const { toggle } = await setup(false, false, reason);
    await screen.findByText(new RegExp(message));
    expect(toggle().props.accessibilityState.disabled).toBe(true);
  },
);

it('opens Logs with Network selected', async () => {
  await setup(true, true);
  await fireEvent.press(await screen.findByLabelText(/^Network logs/));
  expect(mockPush).toHaveBeenCalledWith({
    pathname: '/settings/audit-logs',
    params: { category: 'network' },
  });
});
