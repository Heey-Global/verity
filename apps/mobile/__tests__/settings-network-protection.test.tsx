import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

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

/** Said only while the switch is off: what turning it on changes. */
const HINT = /Some package installs may fail/;

async function setup(
  enabled: boolean | undefined,
  available: boolean | undefined,
  reason?: string,
  auditEvents?: jest.Mock,
) {
  const settings = makeSettings({
    projectEgressEnabled: enabled,
    projectEgressAvailable: available,
    ...(reason ? { projectEgressStatus: { available: available === true, reason } } : {}),
  });
  const update = jest.fn().mockImplementation(async (patch) => ({ ...settings, ...patch }));
  mockCreateVerityClient.mockReturnValue(
    makeClient('unlocked', { settings, updateVeritySettings: update, auditEvents }),
  );
  const view = await render(<NetworkProtectionScreen />);
  const toggle = () => view.getByRole('switch');
  return { update, toggle, settings };
}

it.each([
  [false, true, 'Projects only reach hosts you allow', false],
  [true, true, 'Projects only reach hosts you allow', false],
  [false, false, 'Firewall unavailable', true],
  [true, false, 'Firewall unavailable', false],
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
  await screen.findByText(HINT);
  await fireEvent.press(toggle());
  await waitFor(() => expect(screen.queryByText(HINT)).toBeNull());
  expect(update).toHaveBeenCalledWith({ projectEgressEnabled: true });
  expect(veritySettingsSnapshot().applyPending).toBe(false);
});

it('keeps the confirmed mode after a failed save and retries it', async () => {
  const { update, toggle } = await setup(false, true);
  update.mockRejectedValueOnce(new Error('Host unavailable'));
  await screen.findByText(HINT);
  await fireEvent.press(toggle());
  await screen.findByText('Could not save settings');
  expect(toggle().props.accessibilityState.checked).toBe(false);
  await fireEvent.press(screen.getByText('Retry'));
  await waitFor(() => expect(toggle().props.accessibilityState.checked).toBe(true));
  expect(update).toHaveBeenCalledTimes(2);
});

it('can disable protection while the host service is unavailable', async () => {
  const { update, toggle } = await setup(true, false);
  await screen.findByText('Firewall unavailable');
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
  ['authentication_failed', 'The server and host service control keys do not match.'],
  [
    'mandatory_inventory_incomplete',
    'The host has not yet verified all configured broker destinations.',
  ],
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

it.each(['socket_missing', 'service_unreachable', 'controller_failed', 'timeout'])(
  'says once that the firewall is unreachable (%s) and what follows from it',
  async (reason) => {
    const { toggle } = await setup(true, false, reason);
    expect(await screen.findByText('Firewall unreachable')).toBeOnTheScreen();
    expect(screen.getByText('Sandboxes can’t start. Verity keeps trying.')).toBeOnTheScreen();
    expect(toggle().props.accessibilityState.checked).toBe(true);
  },
);

it('shows no firewall line while protection works', async () => {
  await setup(true, true, 'ready');
  await screen.findByText('Projects only reach hosts you allow');
  expect(screen.queryByText(/^Firewall/)).toBeNull();
});

it('keeps asking the server and clears the problem only after it reaches the firewall', async () => {
  jest.useFakeTimers();
  try {
    const { settings } = await setup(true, false, 'socket_missing');
    await screen.findByText('Firewall unreachable');
    const client = mockCreateVerityClient.mock.results[0]!.value as {
      getVeritySettings: jest.Mock;
    };
    const read = jest.spyOn(client, 'getVeritySettings');
    await act(async () => jest.advanceTimersByTimeAsync(10_000));
    expect(read).toHaveBeenCalled();
    expect(screen.getByText('Firewall unreachable')).toBeOnTheScreen();
    read.mockResolvedValue({
      ...settings,
      projectEgressAvailable: true,
      projectEgressStatus: { available: true, reason: 'ready' },
    });
    await act(async () => jest.advanceTimersByTimeAsync(10_000));
    expect(screen.queryByText('Firewall unreachable')).toBeNull();
  } finally {
    jest.useRealTimers();
  }
});

it('shows the latest five decisions and opens one of them', async () => {
  const events = Array.from({ length: 7 }, (_, index) => ({
    eventId: `event-${index}`,
    recordedAt: '2026-12-27T09:22:00.000Z',
    kind: index === 0 ? 'network.lookup_blocked' : 'network.allowed',
    domain: 'network',
    project: { id: 'p1', label: 'General' },
    payload: { host: `host-${index}.example.com`, port: 443, protocol: 'tcp' },
  }));
  const auditEvents = jest
    .fn()
    .mockResolvedValue({ events, nextBefore: null, oldestRecordedAt: null });
  await setup(true, true, 'ready', auditEvents);
  expect(await screen.findByText('host-0.example.com')).toBeOnTheScreen();
  expect(auditEvents).toHaveBeenCalledWith({ domain: 'network' });
  expect(screen.getByText('Blocked')).toBeOnTheScreen();
  expect(screen.getAllByText('Allowed')).toHaveLength(4);
  expect(screen.queryByText('host-5.example.com')).toBeNull();
  await fireEvent.press(screen.getByText('host-0.example.com'));
  expect(await screen.findByText('Blocked DNS lookup for host-0.example.com')).toBeOnTheScreen();
});
