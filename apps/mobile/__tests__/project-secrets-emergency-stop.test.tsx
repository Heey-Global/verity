// Project settings › Secrets: the Secret Safe emergency stop (ADR 0038). People with
// Manage stop every secret at once; resuming is signed on a device that approves
// secrets and names exactly the stop the person saw.
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { EmergencyStopState, VerityClient } from '@verity/mobile';
import { router } from 'expo-router';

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
// The signing hook needs a client of its own; the signer below never uses it.
jest.mock('../lib/client', () => ({
  ...jest.requireActual('../lib/client'),
  createVerityClient: () => ({}),
}));
const mockReadiness = jest.fn();
jest.mock('../lib/approvalDevices', () => ({
  secretSigningReadiness: () => mockReadiness(),
  enrollFirstApprovalDevice: jest.fn(),
  // Signs what the screen builds; the real signer needs secure hardware.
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
const running: EmergencyStopState = { projectId: 'shop', stopped: false, lastSequence: 6 };
const canary: EmergencyStopState = {
  projectId: 'shop',
  stopped: true,
  sequence: 7,
  since: '2026-12-13T14:32:00Z',
  cause: { kind: 'canary', secretId: 'backup' },
};

function fakeClient(state: EmergencyStopState, manage = true) {
  const emergencyStop = {
    get: jest.fn(async () => state),
    stop: jest.fn(async (): Promise<EmergencyStopState> => ({
      projectId: 'shop',
      stopped: true,
      sequence: 7,
      since: '2026-12-13T14:32:00Z',
      cause: { kind: 'manual', personId: 'anna' },
    })),
    resume: jest.fn(async () => running),
  };
  const secret = (id: string, name: string) => ({
    id,
    name,
    usage: 'code',
    owner: 'project',
    ownedByYou: false,
    version: 1,
    reference: name,
    createdBy: 'sam',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedBy: 'sam',
    updatedAt: '2026-12-01T00:00:00.000Z',
  });
  const client = {
    safeSecrets: {
      list: jest.fn(async () => ({
        viewerId: 'anna',
        secrets: [secret('stripe', 'STRIPE_SECRET_KEY'), secret('backup', 'STRIPE_BACKUP_KEY')],
      })),
      emergencyStop,
      decoy: { get: jest.fn(async () => ({ state: 'none' })) },
    },
    getProject: async () => ({
      project: { id: 'shop', name: 'Shop', owner: 'local', repo: 'shop', kind: 'local' },
      sessions: [],
      viewer: { canExecute: true, canCode: true, canManage: manage, isAdministrator: false },
    }),
    listProjects: async () => [],
    doppler: { listBindings: async () => [] },
    getBackupStatus: async () => ({ available: false, configured: false, alerts: [] }),
    getProjectTeam: async () => ({
      members: [
        { userId: 'anna', displayName: 'Anna' },
        { userId: 'sam', displayName: 'Sam Weber' },
      ],
      invitations: [],
    }),
  } as unknown as VerityClient;
  return { client, emergencyStop };
}

beforeEach(() => {
  mockRouter.push.mockReset();
  mockReadiness.mockResolvedValue({ state: 'ready' });
});

it('stops every secret after a confirmation and names who stopped them', async () => {
  const { client, emergencyStop } = fakeClient(running);
  await render(<ProjectSecretsView client={client} projectId="shop" doppler={false} />);
  await fireEvent.press(await screen.findByText('Stop all secrets'));
  await fireEvent.press(await screen.findByText('Stop'));
  await waitFor(() => expect(emergencyStop.stop).toHaveBeenCalledWith('shop'));
  expect(await screen.findByText('Secrets stopped')).toBeTruthy();
  expect(screen.getByText(/^You stopped all secrets of this project at /)).toBeTruthy();
  // Stopping again changes nothing at the Safe, so it is not offered.
  expect(screen.queryByText('Stop all secrets')).toBeNull();
});

it('names the canary and resumes only the stop the person saw', async () => {
  const { client, emergencyStop } = fakeClient(canary);
  await render(<ProjectSecretsView client={client} projectId="shop" doppler={false} />);
  expect(await screen.findByText('Canary triggered')).toBeTruthy();
  expect(await screen.findByText(/an agent tried to use STRIPE_BACKUP_KEY\./)).toBeTruthy();
  await fireEvent.press(await screen.findByText('Resume with Face ID'));
  await fireEvent.press(await screen.findByText('Resume'));
  await waitFor(() => expect(emergencyStop.resume).toHaveBeenCalledTimes(1));
  // A canary that fires meanwhile gets the next number; this approval cannot end it.
  const [projectId, approval] = emergencyStop.resume.mock.calls[0] as unknown as [
    string,
    { statement: Record<string, unknown> },
  ];
  expect(projectId).toBe('shop');
  expect(approval.statement).toMatchObject({
    kind: 'resume',
    projectId: 'shop',
    stopSequence: 7,
    cause: { kind: 'canary', secretId: 'backup' },
  });
  await waitFor(() => expect(screen.queryByText('Canary triggered')).toBeNull());
  expect(screen.getByText('Stop all secrets')).toBeTruthy();
});

it('shows the stop that is current when the Safe refuses a resume for an older one', async () => {
  const { client, emergencyStop } = fakeClient(canary);
  const later: EmergencyStopState = {
    ...canary,
    sequence: 8,
    cause: { kind: 'manual', personId: 'sam' },
  };
  emergencyStop.resume.mockRejectedValueOnce(new Error('The Secret Safe refused this operation.'));
  await render(<ProjectSecretsView client={client} projectId="shop" doppler={false} />);
  await fireEvent.press(await screen.findByText('Resume with Face ID'));
  emergencyStop.get.mockResolvedValue(later);
  await fireEvent.press(await screen.findByText('Resume'));
  // The refusal, and the newer stop a fresh resume must sign for, with its cause.
  expect(
    await screen.findByText(/^The Secret Safe refused this operation\. Sam Weber stopped /),
  ).toBeTruthy();
  expect(screen.getByText('Secrets stopped')).toBeTruthy();
  expect(screen.queryByText('Canary triggered')).toBeNull();
});

it('sends a device that does not approve secrets yet to Secret approvals', async () => {
  mockReadiness.mockResolvedValue({ state: 'add-device' });
  const { client, emergencyStop } = fakeClient(canary);
  await render(<ProjectSecretsView client={client} projectId="shop" doppler={false} />);
  await fireEvent.press(await screen.findByText(/^Set up this /));
  expect(mockRouter.push).toHaveBeenCalledWith('/settings/secret-approvals');
  expect(emergencyStop.resume).not.toHaveBeenCalled();
});

it('says up front why this device cannot resume', async () => {
  mockReadiness.mockResolvedValue({
    state: 'unavailable',
    message: 'This device has no secure hardware for approvals.',
  });
  const { client, emergencyStop } = fakeClient(canary);
  await render(<ProjectSecretsView client={client} projectId="shop" doppler={false} />);
  expect(await screen.findByText(/no secure hardware for approvals\.$/)).toBeTruthy();
  await fireEvent.press(screen.getByText('Resume with Face ID'));
  expect(screen.queryByText('Resume')).toBeNull();
  expect(emergencyStop.resume).not.toHaveBeenCalled();
});

it('shows nothing of the stop to members without Manage', async () => {
  const { client, emergencyStop } = fakeClient(canary, false);
  await render(<ProjectSecretsView client={client} projectId="shop" doppler={false} />);
  expect(await screen.findByText('STRIPE_SECRET_KEY')).toBeTruthy();
  expect(screen.queryByText('Canary triggered')).toBeNull();
  expect(screen.queryByText('Stop all secrets')).toBeNull();
  expect(emergencyStop.get).not.toHaveBeenCalled();
});
