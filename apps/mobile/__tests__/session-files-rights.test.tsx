// The session's Files sheet as a member sees it (ADR 0023 §1). Writing a file
// needs Execute in the project, and Google Drive is the administrator's own
// account; the routes refuse both, so a control left in place fails only after
// the member pressed it.
import type { VerityClient } from '@verity/mobile';
import { render, screen, waitFor } from '@testing-library/react-native';

import { SessionFilesSheet } from '../components/files/session/SessionFilesSheet';

jest.mock('../components/files/FileRowActions', () => {
  const { View } = require('react-native');
  return {
    FileRowActions: ({
      children,
      onDelete,
    }: {
      children: import('react').ReactNode;
      onDelete?: () => void;
    }) => (
      <View testID="file-row-actions" onDelete={onDelete}>
        {children}
      </View>
    ),
  };
});
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());

const client = {
  listSessionFiles: jest.fn().mockResolvedValue({
    path: '',
    entries: [{ name: 'README.md', path: 'README.md', kind: 'file', size: 12, mtime: null }],
    truncated: false,
    codeAvailable: true,
  }),
  listProjectDriveFolders: jest.fn().mockResolvedValue([]),
  sessionFileDownloadUrl: jest.fn(() => 'http://host/download'),
  networkShares: { listProjectFolders: jest.fn().mockResolvedValue([]) },
} as unknown as VerityClient;

/** The swipe-to-delete action on the file's row; undefined when none is offered. */
const rowDelete = (): unknown => screen.getByTestId('file-row-actions').props.onDelete;

async function open(rights: { canWrite?: boolean; drive?: boolean }) {
  await render(
    <SessionFilesSheet
      client={client}
      sessionId="s1"
      projectId="p1"
      baseUrl="http://host"
      initialFilePath={null}
      onClose={jest.fn()}
      {...rights}
    />,
  );
}

it('lets a reader browse files but neither add nor delete them', async () => {
  await open({ canWrite: false, drive: false });
  await screen.findByText('README.md');
  expect(screen.getByRole('button', { name: 'New or upload files' })).toBeDisabled();
  expect(screen.queryByLabelText('Google Drive')).toBeNull();
  expect(rowDelete()).toBeUndefined();
});

it('offers adding files and Google Drive to an administrator', async () => {
  await open({});
  await screen.findByText('README.md');
  expect(screen.getByRole('button', { name: 'New or upload files' })).toBeEnabled();
  expect(screen.getByLabelText('Google Drive')).toBeOnTheScreen();
  expect(rowDelete()).toBeInstanceOf(Function);
});

// A documents session opens on Drive; when the rights arrive after the sheet
// opened, a member would be left on a view whose routes all refuse them.
it('leaves Google Drive once the rights say the person is not an administrator', async () => {
  jest.mocked(client.listSessionFiles).mockResolvedValue({
    path: '',
    entries: [{ name: 'README.md', path: 'README.md', kind: 'file', size: 12, mtime: null }],
    truncated: false,
    codeAvailable: true,
    workspaceKind: 'documents',
  } as never);
  const props = {
    client,
    sessionId: 's1',
    projectId: 'p1',
    baseUrl: 'http://host',
    initialFilePath: null,
    onClose: jest.fn(),
  };
  jest.mocked(client.listProjectDriveFolders).mockClear();
  const view = await render(<SessionFilesSheet {...props} />);
  await waitFor(() => expect(client.listProjectDriveFolders).toHaveBeenCalled());
  expect(screen.queryByText('README.md')).toBeNull();
  await view.rerender(<SessionFilesSheet {...props} drive={false} />);
  await screen.findByText('README.md');
});

// Until the rights are read nobody is offered Drive; an administrator who opened
// a documents session that early would otherwise stay on its files.
it('opens Google Drive once the rights say the person is an administrator', async () => {
  jest.mocked(client.listSessionFiles).mockResolvedValue({
    path: '',
    entries: [{ name: 'README.md', path: 'README.md', kind: 'file', size: 12, mtime: null }],
    truncated: false,
    codeAvailable: true,
    workspaceKind: 'documents',
  } as never);
  const props = {
    client,
    sessionId: 's1',
    projectId: 'p1',
    baseUrl: 'http://host',
    initialFilePath: null,
    onClose: jest.fn(),
  };
  jest.mocked(client.listProjectDriveFolders).mockClear();
  const view = await render(<SessionFilesSheet {...props} drive={false} />);
  await screen.findByText('README.md');
  expect(client.listProjectDriveFolders).not.toHaveBeenCalled();
  await view.rerender(<SessionFilesSheet {...props} drive />);
  await waitFor(() => expect(client.listProjectDriveFolders).toHaveBeenCalled());
  expect(screen.queryByText('README.md')).toBeNull();
});
