import { fireEvent, render, screen } from '@testing-library/react-native';
import type { GmailSessionConnection, SessionGoogleWorkspaceFile } from '@verity/mobile';

import { SessionConnectionBars } from './SessionConnectionBars';

const file = {
  name: 'Q4 plan',
  kind: 'docs',
  webViewLink: 'https://docs.google.com/document/d/1',
  accountEmail: 'admin@example.com',
} as SessionGoogleWorkspaceFile;
const gmail = {
  enabled: true,
  source: 'project',
  accountEmail: 'admin@example.com',
} as GmailSessionConnection;

async function bars(administrator: boolean) {
  const handlers = { onStopEditing: jest.fn(), onChangeAccount: jest.fn(), onDisable: jest.fn() };
  await render(
    <SessionConnectionBars
      administrator={administrator}
      workspaceFile={file}
      connections={{ gmail, calendar: null, contacts: null }}
      {...handlers}
    />,
  );
  return handlers;
}

// Ending the file's editing and every connector act on the administrator's
// Google account; the routes refuse a member, after the press.
it('shows a member the file the session edits, without ending it or the connectors', async () => {
  await bars(false);
  expect(screen.getByRole('link', { name: 'Q4 plan. Open in Google Docs.' })).toBeOnTheScreen();
  expect(screen.queryByRole('button', { name: 'Stop editing Q4 plan' })).toBeNull();
  expect(screen.queryByText(/Gmail/)).toBeNull();
});

it('lets an administrator end the file’s editing and change or disable a connector', async () => {
  const handlers = await bars(true);
  await fireEvent.press(screen.getByRole('button', { name: 'Stop editing Q4 plan' }));
  expect(handlers.onStopEditing).toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Change Gmail account' }));
  expect(handlers.onChangeAccount).toHaveBeenCalledWith('gmail');
  await fireEvent.press(screen.getByRole('button', { name: 'Disable Gmail for this chat' }));
  expect(handlers.onDisable).toHaveBeenCalledWith('gmail');
  expect(screen.queryByText(/Google Calendar/)).toBeNull();
});
