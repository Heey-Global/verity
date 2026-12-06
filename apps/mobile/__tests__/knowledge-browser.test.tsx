// The knowledge browser (components/knowledge): Shared and project libraries.
//
// What is worth guarding: every folder and file is its own screen on a phone, so
// the header's back arrow and the swipe go up one level (there is no in-page
// "Back to folder" any more); a Markdown file reads as rendered text; a failed
// save keeps the draft and saves on top of the newer version; in the wide layout
// a folder opens in its column and a file in the right column.
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());

jest.mock('../components/files/FileRowActions', () => ({
  FileRowActions: ({
    children,
    label,
    onDelete,
    onRename,
    onMenu,
  }: {
    children: React.ReactNode;
    label: string;
    onDelete?: () => void;
    onRename?: () => void;
    onMenu?: () => void;
  }) => {
    const { View, Pressable, Text } = require('react-native');
    return (
      <View>
        {children}
        {onRename ? (
          <Pressable accessibilityLabel={`Rename ${label}`} onPress={onRename}>
            <Text>Rename entry</Text>
          </Pressable>
        ) : null}
        {onMenu ? (
          <Pressable accessibilityLabel={`More ${label}`} onPress={onMenu}>
            <Text>More</Text>
          </Pressable>
        ) : null}
        {onDelete ? (
          <Pressable accessibilityLabel={`Delete ${label}`} onPress={onDelete}>
            <Text>Delete entry</Text>
          </Pressable>
        ) : null}
      </View>
    );
  },
}));

import type { VerityClient } from '@verity/mobile';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { FileRootTabs } from '../components/files/FileRootTabs';
import { EmbeddedKnowledge, KnowledgeScreen } from '../components/knowledge/KnowledgeBrowser';
import { KnowledgeFileView } from '../components/knowledge/KnowledgeFileView';
import { followMove, KnowledgePaneContext } from '../components/knowledge/KnowledgePane';
import { folderTitle, SHARED } from '../components/knowledge/knowledgeScope';
import { invalidateWikiCatalog } from '../components/knowledge/useWikiCatalog';
import {
  attemptBack,
  mockCreateVerityClient,
  mockPush,
  mockRemoved,
  resetSettingsHarness,
} from './support/settingsHarness';

const PROJECT = { kind: 'project', projectId: 'p' } as const;
const file = {
  path: 'insights/reference.md',
  content: '# Reference\n\nShared **rules** for agents.',
  editable: true,
  version: 'a'.repeat(64),
  size: 40,
};

function client(extra: Record<string, unknown> = {}) {
  const list = jest.fn().mockResolvedValue({
    root: 'shared',
    path: 'insights',
    entries: [
      { path: 'insights/uplink', name: 'uplink', kind: 'directory' },
      { path: file.path, name: 'reference.md', kind: 'file' },
    ],
    truncated: false,
  });
  const read = jest.fn().mockResolvedValue(file);
  const value = {
    listSharedKnowledgeFiles: list,
    listProjectKnowledgeFiles: list,
    getSharedKnowledgeFile: read,
    getProjectKnowledgeFile: read,
    writeSharedKnowledgeFile: jest.fn(),
    writeProjectKnowledgeFile: jest.fn(),
    // A server from before the Wiki catalog: the Wiki is a folder, as here.
    getProjectWiki: jest.fn().mockResolvedValue(null),
    ...extra,
  };
  mockCreateVerityClient.mockReturnValue(value as unknown as VerityClient);
  return value as typeof value & Record<string, jest.Mock>;
}

beforeEach(() => {
  resetSettingsHarness();
  invalidateWikiCatalog('p');
});

it('opens each folder and file of a phone as its own screen', async () => {
  const api = client();
  await render(<KnowledgeScreen scope={SHARED} folder="insights" />);
  await fireEvent.press(await screen.findByText('uplink'));
  expect(mockPush).toHaveBeenLastCalledWith({
    pathname: '/settings/shared-knowledge',
    params: { folder: 'insights/uplink' },
  });
  await fireEvent.press(screen.getByText('reference.md'));
  expect(mockPush).toHaveBeenLastCalledWith({
    pathname: '/settings/shared-knowledge',
    params: { file: 'insights/reference.md' },
  });
  expect(api.listSharedKnowledgeFiles).toHaveBeenCalledWith('insights');
  // Going up is the header's job now.
  expect(screen.queryByText('Back to folder')).toBeNull();
});

it('reads a Markdown file as rendered text, not in a text box', async () => {
  client();
  await render(<KnowledgeScreen scope={SHARED} file={file.path} />);
  const heading = await screen.findByRole('header');
  expect(heading).toHaveTextContent('Reference');
  expect(screen.queryByText(/^# Reference/)).toBeNull();
  expect(screen.queryByLabelText('Content')).toBeNull();
  expect(screen.getByLabelText('Download original')).toBeTruthy();
});

it.each([
  ['Shared', SHARED, [file.path, 'After', 'b'.repeat(64)]],
  ['project', PROJECT, ['p', file.path, 'After', 'b'.repeat(64)]],
] as const)(
  'keeps a %s draft through a failed save and saves it on the newer version',
  async (_label, scope, lastWrite) => {
    const write = jest
      .fn()
      .mockRejectedValueOnce(new Error('File changed; reload'))
      .mockResolvedValue({ ...file, content: 'After', version: 'c'.repeat(64) });
    const read = jest
      .fn()
      .mockResolvedValueOnce(file)
      .mockResolvedValue({ ...file, content: 'Remote edit', version: 'b'.repeat(64) });
    client({
      getSharedKnowledgeFile: read,
      getProjectKnowledgeFile: read,
      writeSharedKnowledgeFile: write,
      writeProjectKnowledgeFile: write,
    });
    await render(<KnowledgeScreen scope={scope} file={file.path} />);
    await fireEvent.press(await screen.findByText('Edit'));
    await fireEvent.changeText(screen.getByLabelText('Content'), 'After');
    await act(async () => await fireEvent.press(screen.getByText('Save')));
    expect(await screen.findByText('File changed; reload')).toBeTruthy();
    expect(screen.getByDisplayValue('After')).toBeTruthy();
    await act(async () => await fireEvent.press(screen.getByText('Retry')));
    // The newer version arrived; the draft did not give way to it.
    expect(screen.getByDisplayValue('After')).toBeTruthy();
    await act(async () => await fireEvent.press(screen.getByText('Save')));
    expect(write).toHaveBeenLastCalledWith(...lastWrite);
    await waitFor(() => expect(screen.queryByLabelText('Content')).toBeNull());
  },
);

it('asks before closing a file beside the session with unsaved edits', async () => {
  const api = client();
  const onClose = jest.fn();
  const onDirtyChange = jest.fn();
  const view = await render(
    <KnowledgeFileView
      client={api as unknown as VerityClient}
      scope={SHARED}
      file={file.path}
      chrome="pane"
      onClose={onClose}
      onDirtyChange={onDirtyChange}
    />,
  );
  await fireEvent.press(await screen.findByText('Edit'));
  await fireEvent.changeText(screen.getByLabelText('Content'), 'Unsaved');
  // The wide layout asks before another file or session replaces this one.
  expect(onDirtyChange).toHaveBeenLastCalledWith(true);
  await fireEvent.press(screen.getByLabelText('Close file'));
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => await fireEvent.press(screen.getByRole('button', { name: 'Discard' })));
  expect(onClose).toHaveBeenCalled();
  await view.unmount();
  expect(onDirtyChange).toHaveBeenLastCalledWith(false);
});

it('asks before back or the swipe discards an edit on a phone', async () => {
  client();
  await render(<KnowledgeScreen scope={SHARED} file={file.path} />);
  expect(attemptBack()).toBe(false);
  expect(mockRemoved).toHaveBeenCalledTimes(1);
  await fireEvent.press(await screen.findByText('Edit'));
  await fireEvent.changeText(screen.getByLabelText('Content'), 'Unsaved');
  await act(() => {
    expect(attemptBack()).toBe(true);
  });
  expect(mockRemoved).toHaveBeenCalledTimes(1);
  // Discard sends the held back again; it must leave, not ask once more.
  await act(async () => await fireEvent.press(screen.getByRole('button', { name: 'Discard' })));
  expect(mockRemoved).toHaveBeenCalledTimes(2);
  expect(screen.queryByLabelText('Content')).toBeNull();
  await fireEvent.press(screen.getByText('Edit'));
  await fireEvent.changeText(screen.getByLabelText('Content'), 'A new unsaved edit');
  await act(() => expect(attemptBack()).toBe(true));
  expect(mockRemoved).toHaveBeenCalledTimes(2);
});

it('never lands a late save of one project’s file in another project’s view', async () => {
  let finish!: (value: unknown) => void;
  const write = jest.fn(() => new Promise((resolve) => (finish = resolve)));
  const read = jest.fn(async (projectId: string) => ({ ...file, content: `From ${projectId}` }));
  const api = client({ getProjectKnowledgeFile: read, writeProjectKnowledgeFile: write });
  const view = (projectId: string) => (
    <KnowledgeFileView
      client={api as unknown as VerityClient}
      scope={{ kind: 'project', projectId }}
      file={file.path}
      chrome="pane"
    />
  );
  const { rerender } = await render(view('a'));
  await fireEvent.press(await screen.findByText('Edit'));
  await fireEvent.changeText(screen.getByLabelText('Content'), 'Edited in a');
  await act(async () => await fireEvent.press(screen.getByText('Save')));
  // Same path, other project: the view stays mounted while a's save is in flight.
  await rerender(view('b'));
  await act(async () => undefined);
  await act(async () => finish({ ...file, content: 'Saved in a', version: 'z'.repeat(64) }));
  expect(screen.queryByText('Saved in a')).toBeNull();
  expect(await screen.findByText('From b')).toBeTruthy();
});

it('starts a project at its areas, without reading the Shared library', async () => {
  const api = client();
  await render(<KnowledgeScreen scope={PROJECT} />);
  await act(async () => undefined);
  expect(screen.queryByText('Decisions')).toBeNull();
  for (const [label, folder] of [
    ['Wiki', 'insights'],
    ['Sources', 'sources'],
  ] as const) {
    await fireEvent.press(screen.getByText(label));
    expect(mockPush).toHaveBeenLastCalledWith({
      pathname: '/project/[id]/knowledge',
      params: { id: 'p', folder },
    });
  }
  // Without this line Sources reads as one more folder, not as the originals.
  expect(screen.getByText('Documents, meeting transcripts and attachments')).toBeTruthy();
  expect(api.listSharedKnowledgeFiles).not.toHaveBeenCalled();
  expect(api.listProjectKnowledgeFiles).not.toHaveBeenCalled();
});

it('in the wide layout opens folders in the column and files beside it', async () => {
  const api = client();
  const openFile = jest.fn();
  await render(
    <KnowledgePaneContext.Provider value={{ openFile }}>
      <EmbeddedKnowledge client={api as unknown as VerityClient} scope={PROJECT} />
    </KnowledgePaneContext.Provider>,
  );
  await fireEvent.press(screen.getByText('Wiki'));
  await fireEvent.press(await screen.findByText('reference.md'));
  expect(openFile).toHaveBeenCalledWith(PROJECT, file.path);
  expect(mockPush).not.toHaveBeenCalled();
  // One level up from the Wiki is the project's areas, named on the way back.
  await fireEvent.press(screen.getByText('Project knowledge'));
  expect(await screen.findByText('Sources')).toBeTruthy();
});

it('keeps the project sections out of a Shared Wiki', async () => {
  client({
    listSharedKnowledgeFiles: jest.fn().mockResolvedValue({
      root: 'shared',
      path: 'insights',
      entries: [{ path: 'insights/decisions', name: 'decisions', kind: 'directory' }],
      truncated: false,
    }),
  });
  await render(<KnowledgeScreen scope={SHARED} folder="insights" />);
  // Shared has no confirmed project decisions; a folder there is just a folder.
  expect(await screen.findByText('decisions')).toBeTruthy();
  expect(screen.queryByText('Confirmed choices, with reason and origin')).toBeNull();
  expect(folderTitle(SHARED, 'insights/decisions')).toBe('decisions');
  expect(folderTitle(PROJECT, 'insights/decisions')).toBe('Decisions');
});

it('lists Decisions first inside a project Wiki and goes back up to the Wiki', async () => {
  const api = client({
    listProjectKnowledgeFiles: jest.fn().mockResolvedValue({
      root: 'knowledge',
      path: 'insights',
      entries: [
        { path: 'insights/architecture', name: 'architecture', kind: 'directory' },
        { path: 'insights/decisions', name: 'decisions', kind: 'directory' },
        { path: file.path, name: 'reference.md', kind: 'file' },
      ],
      truncated: false,
    }),
  });
  await render(
    <KnowledgePaneContext.Provider value={{ openFile: jest.fn() }}>
      <EmbeddedKnowledge client={api as unknown as VerityClient} scope={PROJECT} start="insights" />
    </KnowledgePaneContext.Provider>,
  );
  const decisions = await screen.findByText('Decisions');
  // The server orders folders by name; Decisions is the Wiki's section, so it leads.
  const titles = screen
    .getAllByText(/^(Decisions|architecture)$/)
    .map((node) => node.props.children);
  expect(titles).toEqual(['Decisions', 'architecture']);
  // Opened at the Wiki, the column offers no way up to the areas it replaced.
  expect(screen.queryByText('Project knowledge')).toBeNull();
  await fireEvent.press(decisions);
  await waitFor(() =>
    expect(api.listProjectKnowledgeFiles).toHaveBeenLastCalledWith('p', 'insights/decisions'),
  );
  await fireEvent.press(await screen.findByText('Wiki'));
  await waitFor(() =>
    expect(api.listProjectKnowledgeFiles).toHaveBeenLastCalledWith('p', 'insights'),
  );
});

it('keeps only Code and Drive in session root tabs and Shared in Settings', async () => {
  const files = readFileSync(
    join(__dirname, '../components/files/session/SessionFilesSheet.tsx'),
    'utf8',
  );
  expect(files).toContain('<FileRootTabs');
  // Rendered rather than read from source: a Shared or Wiki tab slipped into the
  // session's tabs through the shared FileTabs would leave any source pattern green.
  await render(
    <FileRootTabs
      codeIcon="folder"
      codeActive
      codeDisabled={false}
      driveActive={false}
      drive
      disabled={false}
      onCode={() => undefined}
      onDrive={() => undefined}
    />,
  );
  expect(screen.getAllByRole('tab').map((tab) => tab.props.accessibilityLabel as string)).toEqual([
    'Code',
    'Google Drive',
  ]);
  const settings = readFileSync(join(__dirname, '../app/settings/index.tsx'), 'utf8');
  expect(settings).toContain("router.push('/settings/shared-knowledge')");
});

it('confirms Wiki folder deletion including its contents and reloads the list', async () => {
  const remove = jest.fn().mockResolvedValue(undefined);
  const api = client({ deleteKnowledgeFile: remove });
  await render(<KnowledgeScreen scope={PROJECT} folder="insights/:files" />);
  await fireEvent.press(await screen.findByLabelText('Delete uplink'));
  expect(screen.getByText(/everything inside it/)).toBeTruthy();
  expect(remove).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(remove).toHaveBeenCalledWith(PROJECT, 'insights/uplink'));
  await waitFor(() => expect(api.listProjectKnowledgeFiles).toHaveBeenCalledTimes(2));
});

it('keeps structured decisions and the Sources import folders out of every change', async () => {
  client({
    listProjectKnowledgeFiles: jest.fn().mockResolvedValue({
      path: 'insights',
      entries: [
        { path: 'insights/decisions', name: 'decisions', kind: 'directory' },
        { path: 'sources/meetings', name: 'meetings', kind: 'directory' },
        { path: 'sources/documents', name: 'documents', kind: 'directory' },
        { path: 'sources/original.txt', name: 'original.txt', kind: 'file' },
        { path: 'sources/meetings/2026', name: '2026', kind: 'directory' },
      ],
      truncated: false,
    }),
  });
  await render(<KnowledgeScreen scope={PROJECT} folder="insights/:files" />);
  await screen.findByText('Decisions');
  // The row is there, with its menu: the missing Delete is the rule, not a missing row.
  expect(screen.getByLabelText('Actions for Decisions')).toBeTruthy();
  expect(screen.queryByLabelText('Delete Decisions')).toBeNull();
  expect(screen.queryByLabelText('Delete documents')).toBeNull();
  // What an import folder holds is ordinary; only the folder itself stays.
  expect(screen.getByLabelText('Delete 2026')).toBeTruthy();
  expect(screen.queryByLabelText('Delete meetings')).toBeNull();
  expect(screen.getByLabelText('Delete original.txt')).toBeTruthy();
  // Their menu still opens them, but offers nothing that changes them.
  await fireEvent.press(screen.getByLabelText('Actions for meetings'));
  expect(screen.getByRole('menuitem', { name: 'Open' })).toBeTruthy();
  for (const action of ['Rename…', 'Move…', 'Delete…'])
    expect(screen.queryByRole('menuitem', { name: action })).toBeNull();
});

it('keeps the Wiki entry visible and shows deletion errors for retry', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  const remove = jest.fn().mockRejectedValue(new Error('Project management access required'));
  client({ deleteKnowledgeFile: remove });
  await render(<KnowledgeScreen scope={PROJECT} folder="insights/:files" />);
  await fireEvent.press(await screen.findByLabelText('Delete reference.md'));
  await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
  await waitFor(() =>
    expect(alert).toHaveBeenCalledWith('Could not delete', 'Project management access required'),
  );
  alert.mockRestore();
  expect(screen.getByText('reference.md')).toBeTruthy();
});

it('lets someone without manage read the Wiki, with nothing to add, rename or delete', async () => {
  // Every knowledge write route needs manage (ADR 0023 §1).
  client();
  await render(<KnowledgeScreen scope={{ ...PROJECT, readOnly: true }} folder="insights/:files" />);
  expect(await screen.findByText('reference.md')).toBeTruthy();
  expect(screen.queryByLabelText('New or upload files')).toBeNull();
  expect(screen.queryByLabelText('Delete reference.md')).toBeNull();
  await fireEvent.press(screen.getByLabelText('More reference.md'));
  for (const action of ['Rename…', 'Move…', 'Delete…', 'Select', 'Edit text'])
    expect(screen.queryByText(action)).toBeNull();
  expect(screen.getByText('Open')).toBeTruthy();
});

it('renames a source from its menu, reloads the folder and keeps the open file on its new path', async () => {
  const list = jest.fn().mockResolvedValue({
    path: 'sources/documents',
    entries: [
      { path: 'sources/documents/import', name: 'import', kind: 'directory' },
      { path: 'sources/documents/call.md', name: 'call.md', kind: 'file' },
    ],
    truncated: false,
  });
  const rename = jest
    .fn()
    .mockResolvedValue({ path: 'sources/documents/kickoff.md', linksUpdated: [] });
  const backlinks = jest.fn().mockResolvedValue({ pages: [] });
  const api = client({
    listProjectKnowledgeFiles: list,
    renameKnowledgeFile: rename,
    listKnowledgeBacklinks: backlinks,
  });
  const moved = jest.fn();
  await render(
    <KnowledgePaneContext.Provider value={{ openFile: jest.fn(), moved }}>
      <EmbeddedKnowledge
        client={api as unknown as VerityClient}
        scope={PROJECT}
        start="sources/documents"
      />
    </KnowledgePaneContext.Provider>,
  );
  await fireEvent.press(await screen.findByLabelText('Actions for call.md'));
  await fireEvent.press(screen.getByRole('menuitem', { name: 'Rename…' }));
  await fireEvent.changeText(screen.getByLabelText('File name'), 'kickoff.md');
  await fireEvent.press(screen.getByRole('button', { name: 'Rename' }));
  await waitFor(() =>
    expect(rename).toHaveBeenCalledWith(PROJECT, 'sources/documents/call.md', 'kickoff.md'),
  );
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  // Wiki pages cite Sources by path, and their links follow; none do here,
  // so nothing was asked.
  expect(backlinks).toHaveBeenCalledWith(PROJECT, 'sources/documents/call.md');
  expect(moved).toHaveBeenCalledWith(
    PROJECT,
    'sources/documents/call.md',
    'sources/documents/kickoff.md',
  );
  expect(screen.queryByLabelText('File name')).toBeNull();
});

it('moves the open file with a renamed file or folder, and nothing else', () => {
  const open = { scope: PROJECT, file: 'sources/interviews/2026/anna.md' };
  expect(followMove(open, PROJECT, 'sources/interviews', 'sources/customers')).toEqual({
    scope: PROJECT,
    file: 'sources/customers/2026/anna.md',
  });
  expect(followMove(open, PROJECT, open.file, 'sources/interviews/2026/ben.md')?.file).toBe(
    'sources/interviews/2026/ben.md',
  );
  // A sibling sharing the name's start is another folder.
  expect(followMove(open, PROJECT, 'sources/inter', 'sources/x')).toBe(open);
  expect(
    followMove(open, { kind: 'project', projectId: 'other' }, 'sources/interviews', 'sources/x'),
  ).toBe(open);
  expect(followMove(null, PROJECT, 'sources/interviews', 'sources/x')).toBeNull();
});

it('keeps the rename dialog open with the server refusal', async () => {
  client({
    listProjectKnowledgeFiles: jest.fn().mockResolvedValue({
      path: 'sources',
      entries: [{ path: 'sources/interviews', name: 'interviews', kind: 'directory' }],
      truncated: false,
    }),
    renameKnowledgeFile: jest.fn().mockRejectedValue(new Error('"taken" already exists')),
    listKnowledgeBacklinks: jest.fn().mockResolvedValue({ pages: [] }),
  });
  await render(<KnowledgeScreen scope={PROJECT} folder="sources" />);
  await fireEvent.press(await screen.findByLabelText('Actions for interviews'));
  await fireEvent.press(screen.getByRole('menuitem', { name: 'Rename…' }));
  await fireEvent.changeText(screen.getByLabelText('File name'), 'taken');
  await fireEvent.press(screen.getByRole('button', { name: 'Rename' }));
  expect(await screen.findByText('"taken" already exists')).toBeTruthy();
  expect(screen.getByLabelText('File name')).toBeTruthy();
});

it('asks before renaming a Wiki page that other pages link to', async () => {
  const rename = jest.fn().mockResolvedValue({ path: 'insights/rules.md', linksUpdated: [] });
  client({
    renameKnowledgeFile: rename,
    listKnowledgeBacklinks: jest.fn().mockResolvedValue({
      pages: [{ path: 'insights/uplink/overview.md', links: 2 }],
    }),
  });
  await render(<KnowledgeScreen scope={PROJECT} folder="insights/:files" />);
  await fireEvent.press(await screen.findByLabelText('Actions for reference.md'));
  await fireEvent.press(screen.getByRole('menuitem', { name: 'Rename…' }));
  await fireEvent.changeText(screen.getByLabelText('File name'), 'rules.md');
  await fireEvent.press(screen.getByRole('button', { name: 'Rename' }));
  expect(await screen.findByText(/1 other page links to it/)).toBeTruthy();
  expect(rename).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Rename' }));
  await waitFor(() =>
    expect(rename).toHaveBeenCalledWith(PROJECT, 'insights/reference.md', 'rules.md'),
  );
});

it('moves a Wiki page through the folder picker, inside the Wiki only', async () => {
  const listing: Record<string, unknown[]> = {
    'insights/:files': [
      { path: 'insights/uplink', name: 'uplink', kind: 'directory' },
      { path: 'insights/reference.md', name: 'reference.md', kind: 'file' },
    ],
    insights: [
      { path: 'insights/uplink', name: 'uplink', kind: 'directory' },
      { path: 'insights/reference.md', name: 'reference.md', kind: 'file' },
    ],
    'insights/uplink': [],
  };
  const move = jest
    .fn()
    .mockResolvedValue({ path: 'insights/uplink/reference.md', linksUpdated: [] });
  client({
    listProjectKnowledgeFiles: jest.fn((_project: string, folder: string) =>
      Promise.resolve({ path: folder, entries: listing[folder] ?? [], truncated: false }),
    ),
    moveKnowledgeFile: move,
    listKnowledgeBacklinks: jest.fn().mockResolvedValue({ pages: [] }),
  });
  await render(<KnowledgeScreen scope={PROJECT} folder="insights/:files" />);
  await fireEvent.press(await screen.findByLabelText('Actions for reference.md'));
  await fireEvent.press(screen.getByRole('menuitem', { name: 'Move…' }));
  expect(await screen.findByText('Move 1 item')).toBeTruthy();
  // The page is where it is; Move stays off until another folder is chosen.
  expect(screen.getByLabelText('Move to Wiki')).toBeDisabled();
  // The list behind the picker shows uplink too; the picker's row is drawn last.
  await waitFor(() => expect(screen.getAllByLabelText('uplink')).toHaveLength(2));
  await fireEvent.press(screen.getAllByLabelText('uplink').at(-1)!);
  await fireEvent.press(await screen.findByLabelText('Move to uplink'));
  await waitFor(() =>
    expect(move).toHaveBeenCalledWith(PROJECT, 'insights/reference.md', 'insights/uplink'),
  );
});

it('opens Shared on its Wiki and Sources as tabs', async () => {
  const api = client();
  await render(<KnowledgeScreen scope={SHARED} />);
  await waitFor(() => expect(api.listSharedKnowledgeFiles).toHaveBeenCalledWith('insights'));
  await fireEvent.press(screen.getByRole('tab', { name: 'Sources' }));
  await waitFor(() => expect(api.listSharedKnowledgeFiles).toHaveBeenLastCalledWith('sources'));
});

it('uses one breadcrumb for nested Sources and can return to Sources or the project', async () => {
  const listing: Record<string, { path: string; name: string; kind: string }[]> = {
    sources: [{ path: 'sources/matrix', name: 'matrix', kind: 'directory' }],
    'sources/matrix': [{ path: 'sources/matrix/room', name: 'room', kind: 'directory' }],
    'sources/matrix/room': [
      { path: 'sources/matrix/room/message.md', name: 'message.md', kind: 'file' },
    ],
  };
  const list = jest.fn(async (_project: string, path: string) => ({
    path,
    entries: listing[path] ?? [],
    truncated: false,
  }));
  const api = client({ listProjectKnowledgeFiles: list });
  const exit = jest.fn();
  await render(
    <KnowledgePaneContext.Provider value={{ openFile: jest.fn() }}>
      <EmbeddedKnowledge
        client={api as unknown as VerityClient}
        scope={PROJECT}
        start="sources"
        exit={{ label: 'Verity', onPress: exit }}
      />
    </KnowledgePaneContext.Provider>,
  );
  await fireEvent.press(await screen.findByText('matrix'));
  await fireEvent.press(await screen.findByText('room'));
  await screen.findByText('message.md');
  for (const label of ['Verity', 'Sources', 'matrix', 'room']) {
    expect(screen.getAllByText(label)).toHaveLength(1);
  }
  expect(screen.queryByRole('button', { name: 'room' })).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Sources' }));
  await waitFor(() => expect(list).toHaveBeenLastCalledWith('p', 'sources'));
  expect(await screen.findByText('matrix')).toBeTruthy();
  expect(screen.queryByText('room')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Verity' }));
  expect(exit).toHaveBeenCalledTimes(1);
});
