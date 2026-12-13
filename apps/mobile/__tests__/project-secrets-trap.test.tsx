// Project settings › Secrets: the trap secret Verity sets up (ADR 0038). People see it
// marked in the list and cannot open it; with Manage they turn it off, signed on this
// device, and on again without a signature.
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { SafeDecoyState, VerityClient } from '@verity/mobile';
import { router } from 'expo-router';
import { Platform } from 'react-native';

jest.mock('expo-router', () => ({
  Stack: Object.assign(() => null, { Screen: () => null }),
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
  useFocusEffect: (callback: () => void) =>
    jest.requireActual('react').useEffect(callback, [callback]),
  useLocalSearchParams: () => ({}),
}));
jest.mock('expo-secure-store', () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
}));
jest.mock('../lib/serverProfile', () => ({ getServerProfile: () => ({ serverId: 'server-1' }) }));
jest.mock('../lib/client', () => ({
  ...jest.requireActual('../lib/client'),
  createVerityClient: () => ({}),
}));
const mockReadiness = jest.fn();
jest.mock('../lib/approvalDevices', () => ({
  secretSigningReadiness: () => mockReadiness(),
  enrollFirstApprovalDevice: jest.fn(),
  signWithThisDevice: async (
    _client: unknown,
    _projectId: string,
    build: (context: object) => object,
  ) => ({
    statement: build({
      safe: 'a'.repeat(64),
      signerKeyId: 'c'.repeat(64),
      now: Date.parse('2026-12-13T14:40:00Z'),
      random: (bytes: number) => new Uint8Array(bytes).fill(7),
    }),
    signature: 'signature',
  }),
}));

import { ProjectSecretsView } from '../app/project/[id]/settings/secrets';

const mockRouter = router as unknown as { push: jest.Mock };
const on: SafeDecoyState = {
  state: 'on',
  secretId: 'trap',
  name: 'GITHUB_ADMIN_TOKEN',
  version: 1,
};
const off: SafeDecoyState = {
  state: 'off',
  turnedOff: { by: 'anna', at: '2026-12-13T14:41:00.000Z' },
};

function fakeClient(trap: SafeDecoyState, manage = true) {
  const secret = (id: string, name: string, decoy = false) => ({
    id,
    name,
    usage: 'code',
    owner: 'project',
    ownedByYou: false,
    version: 1,
    reference: name,
    createdBy: decoy ? 'verity' : 'sam',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedBy: 'sam',
    updatedAt: '2026-12-01T00:00:00.000Z',
    ...(decoy ? { decoy: true } : {}),
  });
  const decoy = {
    get: jest.fn(async () => trap),
    turnOn: jest.fn(async () => on),
    turnOff: jest.fn(async () => off),
  };
  const protection = {
    get: jest.fn(async () => ({
      protection: 'canary' as const,
      revision: 'BBBBBBBBBBBBBBBBBBBBBA',
      current: { version: 1, valueSha256: 'e'.repeat(64) },
    })),
  };
  const list = jest.fn(async () => ({
    viewerId: 'anna',
    secrets: [
      secret('stripe', 'STRIPE_SECRET_KEY'),
      // The Server marks the trap only for people with Manage.
      ...(trap.state === 'on' ? [secret('trap', 'GITHUB_ADMIN_TOKEN', manage)] : []),
    ],
  }));
  const client = {
    safeSecrets: {
      list,
      protection,
      decoy,
      emergencyStop: {
        get: jest.fn(async () => ({ projectId: 'shop', stopped: false, lastSequence: 0 })),
      },
    },
    getProject: async () => ({
      project: { id: 'shop', name: 'Shop', owner: 'local', repo: 'shop', kind: 'local' },
      sessions: [],
      viewer: { canExecute: true, canCode: true, canManage: manage, isAdministrator: false },
    }),
    listProjects: async () => [],
    doppler: { listBindings: async () => [] },
    getBackupStatus: async () => ({ available: false, configured: false, alerts: [] }),
    getProjectTeam: async () => ({ members: [], invitations: [] }),
  } as unknown as VerityClient;
  return { client, decoy, list };
}

const view = (client: VerityClient) =>
  render(<ProjectSecretsView client={client} projectId="shop" doppler={false} />);

beforeEach(() => {
  mockRouter.push.mockReset();
  mockReadiness.mockResolvedValue({ state: 'ready' });
});

it('marks the trap in the list and does not open it, where it could be disarmed', async () => {
  const { client } = fakeClient(on);
  await view(client);
  expect(await screen.findByText('Trap · set up by Verity')).toBeTruthy();
  await fireEvent.press(screen.getByText('GITHUB_ADMIN_TOKEN'));
  await fireEvent.press(screen.getByText('STRIPE_SECRET_KEY'));
  expect(mockRouter.push).toHaveBeenCalledTimes(1);
  expect(mockRouter.push).toHaveBeenCalledWith(
    expect.objectContaining({ params: expect.objectContaining({ secretId: 'stripe' }) }),
  );
});

it('turns the trap off only with a signed removal of exactly its canary', async () => {
  const { client, decoy, list } = fakeClient(on);
  await view(client);
  await fireEvent(await screen.findByRole('switch', { name: /Trap secret/ }), 'valueChange', false);
  expect(await screen.findByText('Turn off the trap?')).toBeTruthy();
  expect(
    screen.getByText('Verity removes GITHUB_ADMIN_TOKEN. You confirm with Face ID.'),
  ).toBeTruthy();
  await fireEvent.press(screen.getByText('Turn off'));
  await waitFor(() => expect(decoy.turnOff).toHaveBeenCalled());
  const [, approval] = decoy.turnOff.mock.calls[0] as unknown as [
    string,
    { statement: Record<string, unknown> },
  ];
  // The Safe removes a canary only for a statement naming its active revision.
  expect(approval.statement).toMatchObject({
    kind: 'protection',
    projectId: 'shop',
    secretId: 'trap',
    protection: 'none',
    revision: 'BBBBBBBBBBBBBBBBBBBBBA',
    current: { version: 1 },
  });
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(screen.getByRole('switch', { name: /Trap secret/ })).not.toBeChecked(),
  );
});

it('turns the trap on again without a signature', async () => {
  const { client, decoy } = fakeClient(off);
  await view(client);
  await fireEvent(await screen.findByRole('switch', { name: /Trap secret/ }), 'valueChange', true);
  await waitFor(() => expect(decoy.turnOn).toHaveBeenCalledWith('shop'));
  expect(decoy.turnOff).not.toHaveBeenCalled();
});

it('leaves turning it off to the app in a browser', async () => {
  const os = Platform.OS;
  Platform.OS = 'web';
  mockReadiness.mockResolvedValue({ state: 'unavailable', message: 'Use the Verity app.' });
  try {
    const { client } = fakeClient(on);
    await view(client);
    expect(await screen.findByText('Turn the trap off in the Verity app.')).toBeTruthy();
    expect(screen.getByRole('switch', { name: /Trap secret/ })).toBeDisabled();
  } finally {
    Platform.OS = os;
  }
});

it('does not offer turning it off on a device that is not set up to sign', async () => {
  mockReadiness.mockResolvedValue({ state: 'add-device' });
  const { client, decoy } = fakeClient(on);
  await view(client);
  expect(await screen.findByText(/under Secret approvals to turn the trap off/)).toBeTruthy();
  expect(screen.getByRole('switch', { name: /Trap secret/ })).toBeDisabled();
  expect(decoy.turnOff).not.toHaveBeenCalled();
});

it('shows nothing of the trap to people without Manage', async () => {
  const { client, decoy } = fakeClient(on, false);
  await view(client);
  expect(await screen.findByText('GITHUB_ADMIN_TOKEN')).toBeTruthy();
  expect(screen.queryByText('Trap · set up by Verity')).toBeNull();
  expect(screen.queryByText('Advanced')).toBeNull();
  expect(decoy.get).not.toHaveBeenCalled();
});
