import { fireEvent, render, screen } from '@testing-library/react-native';

import { PermissionRequestPreview } from './PermissionRequestPreview';

const deleteCard = {
  action: 'delete',
  folderId: 'f1',
  path: 'old-kickoff.md',
  kind: 'file',
  expectedVersion: 'v1',
  networkShare: {
    action: 'delete',
    kind: 'file',
    share: 'Studio NAS',
    location: ['Studio NAS', 'Projects', 'Briefs', 'old-kickoff.md'],
  },
};

it('shows a network share change in words, with the request one tap away', async () => {
  await render(<PermissionRequestPreview tool="verity_network_shares" input={deleteCard} />);
  expect(screen.getByText('Studio NAS › Projects › Briefs › old-kickoff.md')).toBeTruthy();
  expect(screen.getByText(/Verity keeps no copy/)).toBeTruthy();
  expect(screen.queryByTestId('permission-request-details')).toBeNull();
  await fireEvent.press(screen.getByText('Show all details'));
  expect(screen.getByText('Expected version')).toBeTruthy();
  expect(screen.getByText('v1')).toBeTruthy();
});

it('shows the destination of a move and a replacement preview', async () => {
  await render(
    <PermissionRequestPreview
      tool="verity_network_shares"
      input={{
        networkShare: {
          action: 'move',
          kind: 'folder',
          share: 'Studio NAS',
          location: ['Studio NAS', 'Briefs', 'Reviews'],
          destination: ['Studio NAS', 'Archive', 'Reviews'],
        },
      }}
    />,
  );
  expect(screen.getByText('To')).toBeTruthy();
  expect(screen.getByText('Studio NAS › Archive › Reviews')).toBeTruthy();
  expect(screen.queryByText(/Verity keeps no copy/)).toBeNull();
});

it('keeps the full request for anything it cannot describe', async () => {
  await render(
    <PermissionRequestPreview tool="verity_network_shares" input={{ folderId: 'f1' }} />,
  );
  expect(screen.getByTestId('permission-request-details')).toBeTruthy();
  await screen.unmount();
  await render(<PermissionRequestPreview tool="verity_other" input={deleteCard} />);
  expect(screen.getByTestId('permission-request-details')).toBeTruthy();
});

it('shows the approved scope and permanent deletion warning for a folder tree', async () => {
  await render(
    <PermissionRequestPreview
      tool="verity_network_shares"
      input={{
        networkShare: {
          action: 'delete_tree',
          kind: 'folder',
          share: 'Studio NAS',
          location: ['Studio NAS', 'Archive', 'Old exports'],
          recursiveDelete: { files: 25, folders: 3, bytes: 8_400_000 },
        },
      }}
    />,
  );
  expect(screen.getByText('25 files · 3 subfolders · 8.4 MB')).toBeTruthy();
  expect(
    screen.getByText('Deletion is permanent. Verity cannot restore the folder or its contents.'),
  ).toBeTruthy();
});

it('shows a diagnostics read in words, with the request one tap away', async () => {
  await render(
    <PermissionRequestPreview
      tool="verity_diagnostics"
      input={{ runtime: { since: '2026-12-14T21:25:00Z', until: '2026-12-14T21:33:00Z' } }}
    />,
  );
  expect(screen.getByTestId('diagnostics-approval')).toBeTruthy();
  expect(screen.getByText(/Nothing is changed/)).toBeTruthy();
  expect(screen.queryByTestId('permission-request-details')).toBeNull();
  await fireEvent.press(screen.getByText('Show all details'));
  expect(screen.getByText('Since')).toBeTruthy();
  expect(screen.queryByText(/"since"|[{}]/)).toBeNull();
});
