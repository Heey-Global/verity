// Forgejo as a code host next to GitHub: the Connections "Code" group in every
// setup, connecting the one Forgejo instance, and managing it afterwards.
import { VerityApiError, type VerityClient } from '@verity/mobile';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

jest.mock('expo-clipboard', () => require('./support/settingsHarness').clipboardMock());
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());

import ConnectionsScreen from '../app/settings/services/index';
import ForgejoConnectionScreen from '../app/settings/forgejo/[id]';
import NewForgejoConnectionScreen from '../app/settings/forgejo/new';
import {
  makeClient,
  makeSettings,
  mockBack,
  mockCreateVerityClient,
  mockPush,
  mockReplace,
  resetSettingsHarness,
  setSearchParams,
} from './support/settingsHarness';

const forgejo = {
  id: 'forgejo-1',
  provider: 'forgejo',
  baseUrl: 'https://git.example.org',
  label: 'Forgejo',
};
const githubOff = makeSettings({
  githubAppId: null,
  githubAppInstallationId: null,
  githubAppPrivateKeyConfigured: false,
});

function useClient(
  opts: {
    github?: boolean;
    forgejo?: boolean;
    extra?: Partial<Record<keyof VerityClient, unknown>>;
  } = {},
) {
  const client = makeClient('unlocked', opts.github === false ? { settings: githubOff } : {});
  Object.assign(client, {
    listConnections: jest.fn().mockResolvedValue({
      connections: opts.forgejo ? [forgejo] : [],
      forgejoProjectsAvailable: true,
    }),
    getConnectionUsage: jest.fn().mockResolvedValue({
      github: 4,
      claude: 0,
      codex: 0,
      opencode: 0,
      google: 0,
      matrix: 0,
      doppler: 0,
      mcp: 0,
      forgejo: { 'forgejo-1': 2 },
    }),
    ...opts.extra,
  });
  mockCreateVerityClient.mockReturnValue(client);
  return client;
}

beforeEach(() => resetSettingsHarness());

describe('Connections → Code', () => {
  // A missing or duplicated row is what makes one provider look secondary.
  it.each([
    [
      'GitHub only',
      true,
      false,
      /^GitHub,.*Connected/,
      /^Forgejo, Self-hosted Git server, Connect/,
    ],
    [
      'Forgejo only',
      false,
      true,
      /^GitHub,.*Connect$/,
      /^Forgejo, git\.example\.org · Used in 2 projects, Connected/,
    ],
    [
      'both',
      true,
      true,
      /^GitHub,.*Used in 4 projects, Connected/,
      /^Forgejo, git\.example\.org · Used in 2 projects, Connected/,
    ],
    ['none', false, false, /^GitHub,.*Connect$/, /^Forgejo, Self-hosted Git server, Connect/],
  ] as const)('%s', async (_name, github, withForgejo, githubRow, forgejoRow) => {
    useClient({ github, forgejo: withForgejo });
    await render(<ConnectionsScreen />);
    expect(await screen.findByLabelText(forgejoRow)).toBeOnTheScreen();
    expect(screen.getByLabelText(githubRow)).toBeOnTheScreen();
    expect(screen.getAllByLabelText(/^Forgejo,/)).toHaveLength(1);
  });

  it('opens the connect form, or the existing instance', async () => {
    useClient({ forgejo: false });
    const first = await render(<ConnectionsScreen />);
    await fireEvent.press(await screen.findByLabelText(/^Forgejo, Self-hosted/));
    expect(mockPush).toHaveBeenCalledWith('/settings/forgejo/new');
    await first.unmount();

    useClient({ forgejo: true });
    await render(<ConnectionsScreen />);
    await fireEvent.press(await screen.findByLabelText(/^Forgejo, git\.example\.org/));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/settings/forgejo/[id]',
      params: { id: 'forgejo-1' },
    });
  });

  it('shows no Forgejo row where the server cannot list connections', async () => {
    useClient({ extra: { listConnections: jest.fn().mockResolvedValue(null) } });
    await render(<ConnectionsScreen />);
    expect(await screen.findByLabelText(/^GitHub,/)).toBeOnTheScreen();
    await act(async () => {});
    expect(screen.queryByLabelText(/^Forgejo,/)).toBeNull();
  });
});

describe('Connect Forgejo', () => {
  it('validates through the server and opens the new connection', async () => {
    const createForgejoConnection = jest.fn().mockResolvedValue(forgejo);
    useClient({ extra: { createForgejoConnection } });
    await render(<NewForgejoConnectionScreen />);
    expect(
      await screen.findByText(
        /Repository-specific tokens are supported; user access is not required/,
      ),
    ).toBeOnTheScreen();
    await fireEvent.changeText(
      await screen.findByLabelText('Server URL'),
      ' https://git.example.org ',
    );
    await fireEvent.changeText(screen.getByLabelText('Access token'), 'token-fixture');
    await fireEvent.press(screen.getByRole('button', { name: 'Connect Forgejo' }));
    await waitFor(() =>
      expect(createForgejoConnection).toHaveBeenCalledWith({
        baseUrl: 'https://git.example.org',
        label: 'Forgejo',
        token: 'token-fixture',
      }),
    );
    expect(mockReplace).toHaveBeenCalledWith({
      pathname: '/settings/forgejo/[id]',
      params: { id: 'forgejo-1' },
    });
  });

  it('explains a rejected connection without echoing the token', async () => {
    useClient({
      extra: {
        createForgejoConnection: jest
          .fn()
          .mockRejectedValue(new VerityApiError(422, 'Forgejo connection validation failed')),
      },
    });
    await render(<NewForgejoConnectionScreen />);
    await fireEvent.changeText(
      await screen.findByLabelText('Server URL'),
      'http://git.example.org',
    );
    await fireEvent.changeText(screen.getByLabelText('Access token'), 'token-fixture');
    await fireEvent.press(screen.getByRole('button', { name: 'Connect Forgejo' }));
    expect(await screen.findByText('Could not connect')).toBeOnTheScreen();
    expect(screen.queryByText(/token-fixture/)).toBeNull();
  });

  // The app keeps one instance; a stale link must not create a second one.
  it('forwards to the existing connection', async () => {
    useClient({ forgejo: true });
    await render(<NewForgejoConnectionScreen />);
    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith({
        pathname: '/settings/forgejo/[id]',
        params: { id: 'forgejo-1' },
      }),
    );
  });
});

describe('Forgejo connection', () => {
  beforeEach(() => setSearchParams({ id: 'forgejo-1' }));

  it('blocks disconnecting while projects use it', async () => {
    useClient({ forgejo: true });
    await render(<ForgejoConnectionScreen />);
    expect(await screen.findByText('2 projects')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Disconnect Forgejo' })).toBeDisabled();
  });

  it('replaces the token and disconnects an unused instance', async () => {
    // The save finishes only when the test says so, so the screen is busy at a
    // known point on every run instead of depending on the runner's speed.
    let finishSave: () => void = () => undefined;
    const updateForgejoConnection = jest.fn(
      () =>
        new Promise((resolve) => {
          finishSave = () => resolve(forgejo);
        }),
    );
    const deleteConnection = jest.fn().mockResolvedValue(undefined);
    const client = useClient({
      forgejo: true,
      extra: { updateForgejoConnection, deleteConnection },
    });
    (client.getConnectionUsage as jest.Mock).mockResolvedValue({
      github: 0,
      claude: 0,
      codex: 0,
      opencode: 0,
      google: 0,
      matrix: 0,
      doppler: 0,
      mcp: 0,
      forgejo: {},
    });
    await render(<ForgejoConnectionScreen />);
    await fireEvent.press(await screen.findByLabelText('Access token'));
    await fireEvent.changeText(screen.getByLabelText('New access token'), 'rotated-fixture');
    await fireEvent.press(screen.getByRole('button', { name: 'Replace token' }));
    await waitFor(() =>
      expect(updateForgejoConnection).toHaveBeenCalledWith('forgejo-1', {
        token: 'rotated-fixture',
      }),
    );
    // While the save is in flight Disconnect is disabled and a press is ignored;
    // pressing only after it re-enables keeps the confirmation from going missing.
    const disconnect = () => screen.getByRole('button', { name: 'Disconnect Forgejo' });
    expect(disconnect()).toBeDisabled();
    await act(async () => finishSave());
    await waitFor(() => expect(disconnect()).toBeEnabled());
    await fireEvent.press(disconnect());
    await fireEvent.press(await screen.findByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(deleteConnection).toHaveBeenCalledWith('forgejo-1'));
    expect(mockBack).toHaveBeenCalled();
  });
});
