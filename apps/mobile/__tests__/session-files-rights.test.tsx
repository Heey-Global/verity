// The session's Files sheet as a member sees it (ADR 0023 §1). Writing a file
// needs Execute in the project, and Google Drive is the administrator's own
// account; the routes refuse both, so a control left in place fails only after
// the member pressed it.
import type { VerityClient } from '@verity/mobile';
import { render, screen } from '@testing-library/react-native';

import { FileRowActions } from '../components/files/FileRowActions';
import { SessionFilesSheet } from '../components/files/session/SessionFilesSheet';

jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());

const client = {
  listSessionFiles: jest.fn().mockResolvedValue({
    path: '',
    entries: [{ name: 'README.md', path: 'README.md', kind: 'file', size: 12, mtime: null }],
    truncated: false,
    codeAvailable: true,
  }),
  sessionFileDownloadUrl: jest.fn(() => 'http://host/download'),
  networkShares: { listProjectFolders: jest.fn().mockResolvedValue([]) },
} as unknown as VerityClient;

/** The swipe-to-delete action on the file's row; undefined when none is offered. */
const rowDelete = (): unknown =>
  (screen.UNSAFE_getByType(FileRowActions).props as { onDelete?: unknown }).onDelete;

function open(rights: { canWrite?: boolean; drive?: boolean }) {
  render(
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
  open({ canWrite: false, drive: false });
  await screen.findByText('README.md');
  expect(screen.getByRole('button', { name: 'New or upload files' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'Google Drive' })).toBeNull();
  expect(rowDelete()).toBeUndefined();
});

it('offers adding files and Google Drive to an administrator', async () => {
  open({});
  await screen.findByText('README.md');
  expect(screen.getByRole('button', { name: 'New or upload files' })).toBeEnabled();
  expect(screen.getByLabelText('Google Drive')).toBeOnTheScreen();
  expect(rowDelete()).toBeInstanceOf(Function);
});
