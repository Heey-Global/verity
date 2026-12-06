import { VerityApiError, type VerityClient } from '@verity/mobile';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
import { NetworkShareConnections } from '../components/settings/NetworkShareConnections';
import { ProjectNetworkShares } from '../components/settings/ProjectNetworkShares';
import { resetSettingsHarness } from './support/settingsHarness';
afterEach(resetSettingsHarness);

const studio = {
  id: 'studio',
  label: 'Studio NAS',
  address: 'smb://nas.studio.lan/team',
  username: 'verity',
  projectCount: 1,
  createdAt: '2026-11-27T00:00:00.000Z',
};
const briefs = {
  id: 'f1',
  connectionId: 'studio',
  connectionLabel: 'Studio NAS',
  path: 'Projects/Briefs',
  name: 'Briefs',
  accessMode: 'read-write' as const,
  stale: false,
  viewerAccess: 'read-write' as const,
  members: [
    { userId: 'anna', displayName: 'Anna Keller', accessMode: 'read-write' as const },
    { userId: 'ben', displayName: 'Ben Ortiz', accessMode: 'none' as const },
  ],
};
const team = briefs.members.map(({ userId, displayName }) => ({ userId, displayName }));

function shareClient(overrides: Record<string, unknown> = {}) {
  const networkShares: Record<string, unknown> = {
    listConnections: jest.fn().mockResolvedValue([studio]),
    testConnection: jest.fn().mockResolvedValue({ ok: true }),
    addConnection: jest.fn(),
    updateConnection: jest.fn(),
    removeConnection: jest.fn(),
    listProjectFolders: jest.fn().mockResolvedValue([briefs]),
    browseFolders: jest.fn(async (_id: string, path: string) =>
      path === ''
        ? { path: '', folders: [{ name: 'Projects', path: 'Projects' }] }
        : { path, folders: [] },
    ),
    grantProjectFolder: jest.fn().mockResolvedValue(briefs),
    setProjectFolderAccess: jest.fn().mockResolvedValue({ ...briefs, accessMode: 'read-only' }),
    removeProjectFolder: jest.fn(),
    ...overrides,
  };
  // The screen reads folders and team together; derived from the folder list a test sets.
  networkShares.projectFolderAccess ??= jest.fn(async (projectId: string) => ({
    folders: await (networkShares.listProjectFolders as (id: string) => Promise<unknown>)(
      projectId,
    ),
    members: team,
  }));
  return { networkShares } as unknown as VerityClient;
}

describe('network share settings', () => {
  it('shows each share with its test result', async () => {
    const client = shareClient();
    await render(<NetworkShareConnections client={client} />);
    expect(await screen.findByText('Studio NAS')).toBeTruthy();
    expect(await screen.findByText('Connected')).toBeTruthy();
    expect(screen.getByText('nas.studio.lan/team · Used in 1 project')).toBeTruthy();
  });

  // A sign-in error belongs under the password, not as a generic banner the
  // administrator has to map back to a field.
  it('shows a failed sign-in at the password field', async () => {
    const client = shareClient({
      listConnections: jest.fn().mockResolvedValue([]),
      addConnection: jest.fn().mockRejectedValue(
        new VerityApiError(502, 'The NAS rejected the username or password.', {
          code: 'sign_in_failed',
        }),
      ),
    });
    await render(<NetworkShareConnections client={client} />);
    await fireEvent.press(await screen.findByText('Add network share'));
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Studio NAS');
    await fireEvent.changeText(screen.getByLabelText('Address'), 'smb://nas.studio.lan/team');
    await fireEvent.changeText(screen.getByLabelText('Username'), 'verity');
    await fireEvent.changeText(screen.getByLabelText('Password'), 'wrong');
    await fireEvent.press(screen.getByText('Test and add'));
    expect(await screen.findByText('The NAS rejected the username or password.')).toBeTruthy();
    expect(client.networkShares.addConnection).toHaveBeenCalledWith({
      label: 'Studio NAS',
      address: 'smb://nas.studio.lan/team',
      username: 'verity',
      password: 'wrong',
    });
  });
});

describe('changing a share address', () => {
  // A new address ends every project's folders on the share; a hostname typo
  // fix must not do that without asking.
  it('asks before a new address ends project access', async () => {
    const client = shareClient();
    await render(<NetworkShareConnections client={client} />);
    await fireEvent.press(await screen.findByText('Studio NAS'));
    await fireEvent.press(await screen.findByText('Edit'));
    await fireEvent.changeText(screen.getByLabelText('Address'), 'smb://nas2.studio.lan/team');
    expect(screen.getByText('Enter the password again for the new address.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Password'), 'pw');
    await fireEvent.press(screen.getByText('Test and save'));
    expect(await screen.findByText('Change the address of Studio NAS?')).toBeTruthy();
    expect(client.networkShares.updateConnection).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Change address'));
    await waitFor(() =>
      expect(client.networkShares.updateConnection).toHaveBeenCalledWith('studio', {
        address: 'smb://nas2.studio.lan/team',
        password: 'pw',
      }),
    );
  });
});

describe('changing a share account', () => {
  // Another account may reach different folders, so its grants end like on a
  // new address; a fix of letter case names the same account and share.
  it('asks before a new account ends project access', async () => {
    const client = shareClient();
    await render(<NetworkShareConnections client={client} />);
    await fireEvent.press(await screen.findByText('Studio NAS'));
    await fireEvent.press(await screen.findByText('Edit'));
    await fireEvent.changeText(screen.getByLabelText('Username'), 'backup');
    expect(screen.getByText('Enter the password of the new account.')).toBeTruthy();
    await fireEvent.changeText(screen.getByLabelText('Password'), 'backup-pw');
    await fireEvent.press(screen.getByText('Test and save'));
    expect(await screen.findByText('Change the account of Studio NAS?')).toBeTruthy();
    expect(client.networkShares.updateConnection).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Change account'));
    await waitFor(() =>
      expect(client.networkShares.updateConnection).toHaveBeenCalledWith('studio', {
        username: 'backup',
        password: 'backup-pw',
      }),
    );
  });

  it('saves a change of letter case without asking or a password', async () => {
    const client = shareClient();
    await render(<NetworkShareConnections client={client} />);
    await fireEvent.press(await screen.findByText('Studio NAS'));
    await fireEvent.press(await screen.findByText('Edit'));
    await fireEvent.changeText(screen.getByLabelText('Address'), 'smb://NAS.studio.lan/Team');
    await fireEvent.changeText(screen.getByLabelText('Username'), 'Verity');
    expect(screen.getByText('Leave empty to keep the saved password.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Test and save'));
    await waitFor(() =>
      expect(client.networkShares.updateConnection).toHaveBeenCalledWith('studio', {
        address: 'smb://NAS.studio.lan/Team',
        username: 'Verity',
      }),
    );
    expect(screen.queryByText('Change the address of Studio NAS?')).toBeNull();
  });
});

describe('disconnecting a share', () => {
  // The confirmation stays open on failure and leaves the reporting to the
  // screen; without it a refused disconnect looks like nothing happened.
  it('says why a disconnect failed', async () => {
    const client = shareClient({
      removeConnection: jest.fn().mockRejectedValue(new Error('The server is not reachable.')),
    });
    await render(<NetworkShareConnections client={client} />);
    await fireEvent.press(await screen.findByText('Studio NAS'));
    await fireEvent.press(await screen.findByText('Disconnect share'));
    expect(await screen.findByText('Disconnect Studio NAS?')).toBeTruthy();
    await fireEvent.press(screen.getByText('Disconnect'));
    expect(await screen.findByText('The server is not reachable.')).toBeTruthy();
  });
});

describe('project network share folders', () => {
  it('adds a folder read only for owners and without access for team members', async () => {
    const client = shareClient({ listProjectFolders: jest.fn().mockResolvedValue([]) });
    await render(<ProjectNetworkShares client={client} projectId="p" />);
    await fireEvent.press(await screen.findByText('Add folder'));
    await fireEvent.press(await screen.findByText('Projects'));
    await waitFor(() =>
      expect(client.networkShares.browseFolders).toHaveBeenCalledWith('studio', 'Projects'),
    );
    await fireEvent.press(await screen.findByText('Use this folder'));
    expect(await screen.findByText('Access to “Projects”')).toBeTruthy();
    expect(screen.getByText('Owners & admins')).toBeTruthy();
    expect(screen.getByText('Anna Keller')).toBeTruthy();
    // Nothing chosen: a server without member levels must not get the field.
    await fireEvent.press(screen.getAllByText('Add folder').at(-1)!);
    await waitFor(() =>
      expect(client.networkShares.grantProjectFolder).toHaveBeenCalledWith('p', {
        connectionId: 'studio',
        path: 'Projects',
        accessMode: 'read-only',
      }),
    );
  });

  it('adds a folder with a team member’s own level, above the owners’', async () => {
    const client = shareClient({ listProjectFolders: jest.fn().mockResolvedValue([]) });
    await render(<ProjectNetworkShares client={client} projectId="p" />);
    await fireEvent.press(await screen.findByText('Add folder'));
    await fireEvent.press(await screen.findByText('Use this folder'));
    await screen.findByText('Owners & admins');
    // Rows in order: owners, Anna, Ben.
    await fireEvent.press(screen.getAllByText('No access')[0]!);
    await fireEvent.press(screen.getAllByText('Read & write')[1]!);
    await fireEvent.press(screen.getAllByText('Add folder').at(-1)!);
    await waitFor(() =>
      expect(client.networkShares.grantProjectFolder).toHaveBeenCalledWith('p', {
        connectionId: 'studio',
        path: '',
        accessMode: 'none',
        members: [{ userId: 'anna', accessMode: 'read-write' }],
      }),
    );
  });

  it('changes and removes a folder’s access', async () => {
    const client = shareClient();
    await render(<ProjectNetworkShares client={client} projectId="p" />);
    expect(await screen.findByText('Read & write')).toBeTruthy();
    await fireEvent.press(screen.getByText('Briefs'));
    await screen.findByText('Owners & admins');
    // Without a width, the radio group in the wrapping answer row collapses its labels.
    expect(screen.getByLabelText('Access for Owners & admins')).toHaveStyle({
      width: '100%',
    });
    // Rows in order: owners, Anna, Ben; each with No access, Read only, Read & write.
    await fireEvent.press(screen.getAllByText('Read only')[0]!);
    await waitFor(() =>
      expect(client.networkShares.setProjectFolderAccess).toHaveBeenCalledWith('p', 'f1', {
        accessMode: 'read-only',
      }),
    );
    await fireEvent.press(screen.getAllByText('Read only')[2]!);
    await waitFor(() =>
      expect(client.networkShares.setProjectFolderAccess).toHaveBeenCalledWith('p', 'f1', {
        members: [{ userId: 'ben', accessMode: 'read-only' }],
      }),
    );
    await fireEvent.press(screen.getByText('Remove from project'));
    await waitFor(() =>
      expect(client.networkShares.removeProjectFolder).toHaveBeenCalledWith('p', 'f1'),
    );
  });

  // Members may see which folders agents use, but the server refuses changes;
  // the screen must not offer controls that can only fail.
  it('shows folders read-only to people who cannot manage shares', async () => {
    const client = shareClient({
      listConnections: jest.fn().mockRejectedValue(new VerityApiError(403, 'forbidden')),
    });
    await render(<ProjectNetworkShares client={client} projectId="p" />);
    expect(await screen.findByText('Briefs')).toBeTruthy();
    expect(screen.queryByText('Add folder')).toBeNull();
    await fireEvent.press(screen.getByText('Briefs'));
    expect(screen.queryByText('Remove from project')).toBeNull();
  });

  // The combined connectors screen lists every service; a server without
  // shares must not show an empty folder group there, as its index hides the row.
  it('stays out of the combined screen while nothing is shared', async () => {
    const client = shareClient({
      listConnections: jest.fn().mockResolvedValue([]),
      listProjectFolders: jest.fn().mockResolvedValue([]),
    });
    await render(<ProjectNetworkShares client={client} projectId="p" onlyWhenUsed />);
    await waitFor(() => expect(client.networkShares.listConnections).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByText('Folders for this project')).toBeNull();
    expect(screen.queryByText('Add folder')).toBeNull();
  });

  it('still reports a failed load on the combined screen', async () => {
    const client = shareClient({
      listConnections: jest.fn().mockRejectedValue(new Error('The server is not reachable.')),
      listProjectFolders: jest.fn().mockResolvedValue([]),
    });
    await render(<ProjectNetworkShares client={client} projectId="p" onlyWhenUsed />);
    expect(await screen.findByText('The server is not reachable.')).toBeTruthy();
  });

  it('shows on the combined screen once a share can be used', async () => {
    const client = shareClient({ listProjectFolders: jest.fn().mockResolvedValue([]) });
    await render(<ProjectNetworkShares client={client} projectId="p" onlyWhenUsed />);
    expect(await screen.findByText('Add folder')).toBeTruthy();
  });

  it('does not reopen the sheet when a folder loads after it was closed', async () => {
    let finish: (listing: { path: string; folders: never[] }) => void = () => undefined;
    const client = shareClient({
      listProjectFolders: jest.fn().mockResolvedValue([]),
      browseFolders: jest.fn(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      ),
    });
    await render(<ProjectNetworkShares client={client} projectId="p" />);
    await fireEvent.press(await screen.findByText('Add folder'));
    expect(await screen.findByText('Use this folder')).toBeTruthy();
    await fireEvent.press(screen.getAllByLabelText('Close').at(-1)!);
    await act(async () => finish({ path: '', folders: [] }));
    expect(screen.queryByText('Use this folder')).toBeNull();
  });

  it('does not reopen the sheet when an access change answers after it was closed', async () => {
    let finish: (folder: unknown) => void = () => undefined;
    const client = shareClient({
      setProjectFolderAccess: jest.fn(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      ),
    });
    await render(<ProjectNetworkShares client={client} projectId="p" />);
    await fireEvent.press(await screen.findByText('Briefs'));
    await fireEvent.press((await screen.findAllByText('Read only'))[0]!);
    await fireEvent.press(screen.getAllByLabelText('Close').at(-1)!);
    await act(async () => finish({ ...briefs, accessMode: 'read-only' }));
    expect(screen.queryByText('Remove from project')).toBeNull();
  });
});
