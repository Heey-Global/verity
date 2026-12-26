import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ProjectEgressPolicy, VerityClient } from '@verity/mobile';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  // Runs on mount, like a screen gaining focus.
  useFocusEffect: (effect: () => void | (() => void)) => {
    const { useEffect } = jest.requireActual<typeof import('react')>('react');
    useEffect(effect, [effect]);
  },
}));

const mockServer = { url: 'https://one.example', id: undefined as string | undefined };
jest.mock('../lib/serverProfile', () => ({
  ...jest.requireActual('../lib/serverProfile'),
  getServerProfile: () => (mockServer.id ? { serverId: mockServer.id } : null),
}));
jest.mock('../lib/client', () => ({
  ...jest.requireActual('../lib/client'),
  getVerityBaseUrl: () => mockServer.url,
}));

import { LocalNetworkNotice } from '../components/home/LocalNetworkNotice';
import { NetworkApprovalPrompt } from '../components/NetworkApprovalPrompt';
import { ProjectDestinations } from '../components/settings/ProjectDestinations';
import { SandboxCard } from '../components/settings/SandboxCard';
import { localNetworkLabel, portLabel } from '../lib/networkEgressTarget';

const nas = { host: '100.101.20.7', protocol: 'tcp' as const, port: 445 };
const id = '00000000-0000-4000-8000-000000000001';
const policy = (change: Partial<ProjectEgressPolicy> = {}): ProjectEgressPolicy => ({
  revision: 3,
  allowOnce: true,
  localNetwork: 'enforced',
  protection: 'off',
  sandboxProtection: 'open',
  requests: {},
  grants: [],
  ...change,
});
const clientFor = (current: ProjectEgressPolicy) => {
  const client = {
    getProjectEgress: jest.fn(async () => current),
    allowProjectEgress: jest.fn(async () => undefined),
  };
  return client as typeof client & VerityClient;
};

beforeEach(async () => {
  await AsyncStorage.clear();
});

it('labels private and VPN addresses, and nothing on the internet', () => {
  expect(localNetworkLabel('192.168.1.40')).toBe('Local network');
  expect(localNetworkLabel('100.101.20.7')).toBe('Local network (VPN)');
  expect(localNetworkLabel('fd7a:115c:a1e0::1')).toBe('Local network');
  for (const host of [
    '192.168.1.400',
    '100.128.0.1',
    '172.32.0.1',
    '8.8.8.8',
    'fd.example.com',
    '10.example.com',
  ])
    expect(localNetworkLabel(host)).toBeUndefined();
  expect(portLabel(nas)).toBe('Port 445 (SMB) · TCP');
});

it('asks for a local device with the ordinary network card', async () => {
  await render(
    <NetworkApprovalPrompt
      client={clientFor(
        policy({
          requests: {
            [id]: {
              id,
              target: nas,
              revision: 3,
              requestedBy: ['sandbox'],
              createdAt: 1,
              expiresAt: null,
              status: 'pending',
            },
          },
        }),
      )}
      projectId="p1"
      sessionId="s1"
    />,
  );
  expect(await screen.findByText('Allow network access to 100.101.20.7?')).toBeTruthy();
  expect(screen.getByText('Local network (VPN) · Port 445 (SMB) · TCP')).toBeTruthy();
  for (const answer of ['Deny', 'Allow once', 'Allow for this project'])
    expect(screen.getByText(answer)).toBeTruthy();
});

it('allows a device in advance and refuses an internet address', async () => {
  const client = clientFor(policy());
  await render(<ProjectDestinations client={client} projectId="p1" showActivity={false} />);
  expect(await screen.findByText('Needs approval')).toBeTruthy();
  await fireEvent.press(screen.getByText('Allow a local device'));
  await fireEvent.changeText(screen.getByLabelText('IP address'), '8.8.8.8');
  await fireEvent.changeText(screen.getByLabelText('Port'), '445');
  await fireEvent.press(screen.getByText('Allow for this project'));
  expect(screen.getByText('Not a local address')).toBeTruthy();
  expect(client.allowProjectEgress).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByLabelText('IP address'), ' 100.101.20.7 ');
  await fireEvent.press(screen.getByText('Allow for this project'));
  await waitFor(() =>
    expect(client.allowProjectEgress).toHaveBeenCalledWith('p1', { target: nas, revision: 3 }),
  );
});

// A missing block must never read as protection, on either page that reports it.
it('says that the local network is open when the block is missing', async () => {
  await render(
    <ProjectDestinations
      client={clientFor(policy({ localNetwork: 'open', localNetworkProblem: 'guard_container' }))}
      projectId="p1"
    />,
  );
  expect(await screen.findByText(/reach every device on your local network/u)).toBeTruthy();
  expect(screen.queryByText('Needs approval')).toBeNull();
  await screen.unmount();
  await render(
    <SandboxCard
      status={{ intent: 'ready', label: 'Running' }}
      needsRepair={false}
      localNetworkOpen
      notices={[]}
      actions={[]}
    />,
  );
  expect(screen.getByText('Local network is open')).toBeTruthy();
  expect(screen.queryByText('Protected')).toBeNull();
});

it('does not call the internet open while the sandbox state is unknown', async () => {
  await render(
    <ProjectDestinations
      client={clientFor(policy({ protection: 'unavailable', sandboxProtection: 'unknown' }))}
      projectId="p1"
    />,
  );
  expect(await screen.findByText('Unknown')).toBeTruthy();
  expect(screen.queryByText('Open')).toBeNull();
});

// After an update nobody opens a project just to check. Without this, a missing block shows
// nowhere on the first screen.
it('warns on Home while the block is missing, and offers no way to dismiss it', async () => {
  const client = {
    getVeritySettings: jest.fn(async () => ({
      localNetworkChanged: true,
      localNetworkProblem: 'firewall_rules',
    })),
  } as unknown as VerityClient;
  await render(<LocalNetworkNotice client={client} />);
  expect(await screen.findByText('Local network is open')).toBeTruthy();
  expect(screen.getByText('The server’s firewall did not accept the rules.')).toBeTruthy();
  expect(screen.getByText('Open server logs')).toBeTruthy();
  expect(screen.queryByText('Got it')).toBeNull();
});

it('leaves the status of full network protection unchanged', async () => {
  await render(
    <ProjectDestinations
      client={clientFor(policy({ protection: 'on', sandboxProtection: 'protected' }))}
      projectId="p1"
    />,
  );
  expect(await screen.findByText('Server protection')).toBeTruthy();
  expect(screen.queryByText('Allow a local device')).toBeNull();
});

it('announces the change once, and only where it changed something', async () => {
  const settings = (localNetworkChanged?: boolean) =>
    ({
      getVeritySettings: jest.fn(async () => ({ localNetworkChanged })),
    }) as unknown as VerityClient;
  await render(<LocalNetworkNotice client={settings()} />);
  await waitFor(() => expect(screen.queryByText('Got it')).toBeNull());
  await screen.unmount();
  await render(<LocalNetworkNotice client={settings(true)} />);
  await fireEvent.press(await screen.findByText('Got it'));
  expect(screen.queryByText('Got it')).toBeNull();
  await screen.unmount();
  const later = settings(true);
  await render(<LocalNetworkNotice client={later} />);
  await waitFor(() => expect(screen.queryByText('Got it')).toBeNull());
  expect(later.getVeritySettings).toHaveBeenCalled();
  await screen.unmount();
  // Another server announces its own change, and keeps the answer under a new address.
  mockServer.id = 'server-two';
  await render(<LocalNetworkNotice client={settings(true)} />);
  await fireEvent.press(await screen.findByText('Got it'));
  await screen.unmount();
  mockServer.url = 'https://moved.example';
  const moved = settings(true);
  await render(<LocalNetworkNotice client={moved} />);
  await waitFor(() => expect(screen.queryByText('Got it')).toBeNull());
  expect(moved.getVeritySettings).toHaveBeenCalled();
});
