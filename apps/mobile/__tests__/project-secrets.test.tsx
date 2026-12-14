// Project settings › Secrets (ADR 0035): the list, one secret and its use in other
// projects. Values never reach the screen; only names, rules and projects do.
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { SafeSecret, VerityClient } from '@verity/mobile';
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

import { SecretProjectsView } from '../app/project/[id]/settings/secret-projects';
import { ProjectSecretView } from '../app/project/[id]/settings/secret';
import { ProjectSecretsView } from '../app/project/[id]/settings/secrets';
import { resetVeritySettingsStore } from '../lib/settingsStore';

const mockRouter = router as unknown as { push: jest.Mock; back: jest.Mock };

const secret = (overrides: Partial<SafeSecret>): SafeSecret => ({
  id: 'stripe',
  name: 'STRIPE_SECRET_KEY',
  usage: 'code',
  owner: 'project',
  ownedByYou: false,
  version: 3,
  reference: 'STRIPE_SECRET_KEY',
  createdBy: 'anna',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedBy: 'anna',
  updatedAt: '2026-12-03T00:00:00.000Z',
  ...overrides,
});
const project = (id: string, name: string, canManage: boolean) => ({
  id,
  name,
  owner: 'local',
  repo: id,
  kind: 'local',
  viewer: { canManage },
});

function fakeClient(options: { manage: boolean; administrator?: boolean; backup?: boolean }) {
  const safeSecrets = {
    list: jest.fn(async () => ({
      viewerId: 'anna',
      secrets: [
        secret({ sharedWith: ['web'] }),
        secret({
          id: 'mine',
          name: 'NPM_TOKEN',
          usage: 'owner',
          owner: 'person',
          ownedByYou: true,
        }),
        secret({ id: 'app', name: 'APP_STORE_KEY', sharedFrom: 'web' }),
      ],
    })),
    changeUsage: jest.fn(async (_p: string, _s: string, input: { usage: string }) =>
      secret({ usage: input.usage as SafeSecret['usage'], version: 4 }),
    ),
    share: jest.fn(async () => ({ sharedWith: ['admin', 'web'] })),
    unshare: jest.fn(async () => undefined),
    // The Protection section reads the Safe's state (ADR 0038).
    protection: {
      get: jest.fn(async () => ({
        protection: 'none' as const,
        current: { version: 3, valueSha256: 'e'.repeat(64) },
      })),
      set: jest.fn(),
    },
    remove: jest.fn(async () => undefined),
    leave: jest.fn(async () => undefined),
    emergencyStop: {
      get: jest.fn(async () => ({ projectId: 'shop', stopped: false, lastSequence: 0 })),
    },
    // No trap yet, so the Advanced group stays hidden (ADR 0038).
    decoy: { get: jest.fn(async () => ({ state: 'none' as const })) },
  };
  const client = {
    safeSecrets,
    getProject: async () => ({
      project: project('shop', 'Shop', options.manage),
      sessions: [],
      viewer: {
        canExecute: true,
        canCode: true,
        canManage: options.manage,
        isAdministrator: options.administrator === true,
      },
    }),
    listProjects: async () => [
      project('shop', 'Shop', options.manage),
      project('web', 'Website', true),
      project('admin', 'Admin dashboard', true),
      project('news', 'Newsletter', false),
    ],
    doppler: { listBindings: async () => [] },
    getBackupStatus: async () => ({
      available: true,
      configured: options.backup ?? true,
      alerts: [],
    }),
    getProjectTeam: async () => ({ members: [{}, {}], invitations: [], teamSharing: 'available' }),
  } as unknown as VerityClient;
  return { client, safeSecrets };
}

beforeEach(() => {
  resetVeritySettingsStore();
  mockRouter.push.mockReset();
  mockRouter.back.mockReset();
});

it('lists own secrets with their rule, shared ones with their project, and opens a secret', async () => {
  const { client } = fakeClient({ manage: true, administrator: true, backup: false });
  await render(<ProjectSecretsView client={client} projectId="shop" doppler />);
  expect(await screen.findByText('STRIPE_SECRET_KEY')).toBeTruthy();
  expect(screen.getByText('Everyone who can work with code')).toBeTruthy();
  expect(screen.getByText('Only you')).toBeTruthy();
  expect(await screen.findByText('From Website · Everyone who can work with code')).toBeTruthy();
  // The administrator learns that the stored values have no backup.
  expect(await screen.findByText('No backup')).toBeTruthy();
  expect(await screen.findByText('Add secret')).toBeTruthy();
  await fireEvent.press(screen.getByText('STRIPE_SECRET_KEY'));
  expect(mockRouter.push).toHaveBeenCalledWith({
    pathname: '/project/[id]/settings/secret',
    params: { id: 'shop', secretId: 'stripe' },
  });
});

it('shows members with Code the list without actions', async () => {
  const { client } = fakeClient({ manage: false });
  await render(<ProjectSecretsView client={client} projectId="shop" doppler={false} />);
  expect(await screen.findByText('STRIPE_SECRET_KEY')).toBeTruthy();
  await waitFor(() => expect(screen.queryByText('Add secret')).toBeNull());
  expect(screen.queryByText('No backup')).toBeNull();
  await fireEvent.press(screen.getByText('STRIPE_SECRET_KEY'));
  expect(mockRouter.push).not.toHaveBeenCalled();
});

it('changes the rule at the version the person saw and names every project on delete', async () => {
  const { client, safeSecrets } = fakeClient({ manage: true });
  await render(<ProjectSecretView client={client} projectId="shop" secretId="stripe" />);
  await fireEvent.press(await screen.findByText('Everyone in the project'));
  await waitFor(() =>
    expect(safeSecrets.changeUsage).toHaveBeenCalledWith('shop', 'stripe', {
      version: 3,
      usage: 'everyone',
    }),
  );
  await fireEvent.press(screen.getByText('Delete secret'));
  expect(
    await screen.findByText(
      'Agents in Shop and Website can no longer use it. The value cannot be recovered.',
    ),
  ).toBeTruthy();
});

it('offers a shared secret only to be removed from this project', async () => {
  const { client } = fakeClient({ manage: true });
  await render(<ProjectSecretView client={client} projectId="shop" secretId="app" />);
  expect(await screen.findByText('Remove from this project')).toBeTruthy();
  expect(screen.queryByText('Replace value')).toBeNull();
  expect(screen.queryByText('Use in other projects')).toBeNull();
});

it('switches the secret on in projects the person manages', async () => {
  const { client, safeSecrets } = fakeClient({ manage: true });
  await render(<SecretProjectsView client={client} projectId="shop" secretId="stripe" />);
  expect(await screen.findByText('Website')).toBeTruthy();
  expect(screen.getByText('Admin dashboard')).toBeTruthy();
  // Not managed there, and not shared there: not offered.
  expect(screen.queryByText('Newsletter')).toBeNull();
  expect(screen.queryByText('Shop')).toBeNull();
  await fireEvent(screen.getByLabelText('Admin dashboard'), 'valueChange', true);
  await waitFor(() => expect(safeSecrets.share).toHaveBeenCalledWith('shop', 'stripe', 'admin'));
});

it('reports a delete the Server refused and keeps the secret', async () => {
  const { client, safeSecrets } = fakeClient({ manage: true });
  const { VerityApiError } = jest.requireActual('@verity/mobile');
  safeSecrets.remove.mockRejectedValueOnce(
    new VerityApiError(409, 'changed', { code: 'secret_changed' }),
  );
  await render(<ProjectSecretView client={client} projectId="shop" secretId="stripe" />);
  await fireEvent.press(await screen.findByText('Delete secret'));
  await fireEvent.press(await screen.findByText('Delete'));
  expect(
    await screen.findByText('The secret changed in the meantime. Open it again.'),
  ).toBeTruthy();
  expect(mockRouter.back).not.toHaveBeenCalled();
});

it('names someone else’s “Only me” secret as theirs, without a rule to change', async () => {
  const { client, safeSecrets } = fakeClient({ manage: true });
  safeSecrets.list.mockResolvedValue({
    viewerId: 'admin',
    secrets: [secret({ id: 'npm', name: 'NPM_TOKEN', usage: 'owner', owner: 'person' })],
  });
  await render(<ProjectSecretView client={client} projectId="shop" secretId="npm" />);
  expect(await screen.findByText('Only the person who chose “Only me”')).toBeTruthy();
  expect(screen.queryByText('Only you')).toBeNull();
  expect(screen.queryByText('Replace value')).toBeNull();
  expect(screen.queryByText('Use in other projects')).toBeNull();
  // Managers may still delete it.
  expect(screen.getByText('Delete secret')).toBeTruthy();
});

it('lets the secret’s managers end a share into a project they do not manage', async () => {
  const { client, safeSecrets } = fakeClient({ manage: true });
  safeSecrets.list.mockResolvedValue({
    viewerId: 'anna',
    secrets: [secret({ sharedWith: ['news'] })],
  });
  await render(<SecretProjectsView client={client} projectId="shop" secretId="stripe" />);
  await fireEvent(await screen.findByLabelText('Newsletter'), 'valueChange', false);
  await waitFor(() => expect(safeSecrets.unshare).toHaveBeenCalledWith('shop', 'stripe', 'news'));
});
