// The Network shares tab of a session's Files. What is worth guarding: the
// tab exists only while a folder is readable, and a folder offers exactly what
// the person's own level allows, in the same words and order as Code and the
// Wiki — a read-only folder must not show an action the server would refuse.
jest.mock('expo-router', () =>
  require('../../../__tests__/support/settingsHarness').expoRouterMock(),
);

import {
  NETWORK_SHARE_MAX_FILE_BYTES,
  type ProjectNetworkShareFolder,
  type VerityClient,
} from '@verity/mobile';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';

import { FileRootTabs } from '../FileRootTabs';
import { FILE_ACTION, fileActions } from '../explorer/fileActions';
import { NetworkSharesPane } from './NetworkSharesPane';
import { readableNetworkShareFolders } from './useNetworkShareFolders';

const folder = (
  id: string,
  name: string,
  viewerAccess: ProjectNetworkShareFolder['accessMode'],
  stale = false,
): ProjectNetworkShareFolder => ({
  id,
  connectionId: 'c1',
  connectionLabel: 'NAS',
  path: `Projects/${name}`,
  name,
  accessMode: 'read-only',
  stale,
  viewerAccess,
  members: [],
});

const FOLDERS = [folder('f1', 'Production', 'read-write'), folder('f2', 'Reference', 'read-only')];

function fakeClient() {
  const networkShares = {
    listFolderEntries: jest.fn(async (_projectId: string, folderId: string) => ({
      path: '',
      entries: [
        { name: 'Schedules', kind: 'folder', size: 0, path: 'Schedules' },
        { name: 'film.mov', kind: 'file', size: 20_000_000, path: 'film.mov' },
        {
          name: folderId === 'f1' ? 'run-of-show.md' : 'venue-guide.md',
          kind: 'file',
          size: 8_000,
          path: folderId === 'f1' ? 'run-of-show.md' : 'venue-guide.md',
        },
      ],
    })),
    remove: jest.fn(async () => undefined),
    readText: jest.fn(),
    downloadUrl: jest.fn(() => 'https://verity.test/x'),
    download: jest.fn(),
  };
  return { client: { networkShares } as unknown as VerityClient, networkShares };
}

const pane = async (client: VerityClient, folders = FOLDERS) =>
  await render(
    <NetworkSharesPane
      client={client}
      projectId="p1"
      baseUrl="https://verity.test"
      folders={folders}
      tabs={null}
      onClose={() => {}}
      onFoldersChanged={() => {}}
      onBusyChange={() => {}}
    />,
  );

const menuLabels = () =>
  screen.getAllByRole('menuitem').map((item) => item.props.accessibilityLabel as string);

describe('Network shares tab', () => {
  it('appears only while a folder can be read', async () => {
    const tabs = (shares: boolean) => (
      <FileRootTabs
        codeIcon="folder"
        codeActive
        codeDisabled={false}
        driveActive={false}
        drive
        shares={shares}
        disabled={false}
        onCode={() => {}}
        onDrive={() => {}}
        onShares={() => {}}
      />
    );
    const view = await render(tabs(false));
    expect(screen.queryByLabelText('Network shares')).toBeNull();
    await view.rerender(tabs(true));
    expect(screen.getByLabelText('Network shares')).toBeTruthy();
    // No level, or a folder whose share moved, keeps the tab away.
    expect(
      readableNetworkShareFolders([folder('a', 'A', 'none'), folder('b', 'B', 'read-write', true)]),
    ).toEqual([]);
  });

  it('lists the folders with the person’s level and no menu of their own, like Drive’s links', async () => {
    const { client } = fakeClient();
    await pane(client);
    expect(screen.getByText('NAS · Read & write')).toBeTruthy();
    expect(screen.getByText('NAS · Read only')).toBeTruthy();
    expect(screen.queryByLabelText('Actions for Production')).toBeNull();
    expect(screen.getByLabelText('Open a folder to add files')).toBeDisabled();
  });

  it('offers only reading in a read-only folder', async () => {
    const { client } = fakeClient();
    await pane(client);
    await fireEvent.press(screen.getByText('Reference'));
    await fireEvent.press(await screen.findByLabelText('Actions for venue-guide.md'));
    expect(menuLabels()).toEqual([FILE_ACTION.open.label, FILE_ACTION.openWith.label]);
    // A sub-folder there offers nothing but opening, so it has no empty menu.
    expect(screen.queryByLabelText('Actions for Schedules')).toBeNull();
    expect(screen.getByLabelText('This network share folder is read-only')).toBeDisabled();
  });

  it('offers the menu Code and the Wiki show where the person may write', async () => {
    const { client } = fakeClient();
    await pane(client);
    await fireEvent.press(screen.getByText('Production'));
    await fireEvent.press(await screen.findByLabelText('Actions for run-of-show.md'));
    const all = () => undefined;
    // The explorer's own order, for exactly the actions a writable text file has.
    expect(menuLabels()).toEqual(
      fileActions({
        open: all,
        select: all,
        openWith: all,
        edit: all,
        rename: all,
        move: all,
        delete: all,
      }).map((action) => action.label),
    );
    expect(screen.getByLabelText('New or upload files')).toBeEnabled();
  });

  it('deletes only after the confirmation Code uses', async () => {
    const { client, networkShares } = fakeClient();
    await pane(client);
    await fireEvent.press(screen.getByText('Production'));
    await fireEvent.press(await screen.findByLabelText('Actions for run-of-show.md'));
    await fireEvent.press(screen.getByLabelText(FILE_ACTION.delete.label));
    expect(await screen.findByText('Delete file?')).toBeTruthy();
    expect(screen.getByText(/This permanently removes the selected files\./)).toBeTruthy();
    expect(networkShares.remove).not.toHaveBeenCalled();
    // The sheet's button, drawn after the rows' own swipe shortcut.
    await fireEvent.press(screen.getAllByText('Delete').at(-1)!);
    await waitFor(() =>
      expect(networkShares.remove).toHaveBeenCalledWith('p1', 'f1', {
        path: 'run-of-show.md',
        kind: 'file',
      }),
    );
  });

  // The share deletes a file only after checking it is unchanged, which it does
  // up to its file limit; offering Delete past it would only ever fail.
  it('offers no Delete or Select for a file past the share limit', async () => {
    expect(20_000_000).toBeGreaterThan(NETWORK_SHARE_MAX_FILE_BYTES);
    const { client } = fakeClient();
    await pane(client);
    await fireEvent.press(screen.getByText('Production'));
    await fireEvent.press(await screen.findByLabelText('Actions for film.mov'));
    expect(menuLabels()).toEqual(
      fileActions({ open: () => {}, openWith: () => {}, rename: () => {}, move: () => {} }).map(
        (action) => action.label,
      ),
    );
  });
});
