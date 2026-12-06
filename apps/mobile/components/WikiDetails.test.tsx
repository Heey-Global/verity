import { fireEvent, render, screen } from '@testing-library/react-native';
import { WikiDetails } from './WikiDetails';

it('keeps both recovery routes behind Details and preserves the Wiki return route', async () => {
  const navigate = jest.fn();
  const { rerender } = await render(
    <WikiDetails root="documents" documentSession disabled={false} navigate={navigate} />,
  );
  expect(screen.queryByText('Current session files')).toBeNull();
  expect(screen.queryByText('Files from other sessions')).toBeNull();
  await fireEvent.press(screen.getByText('Details'));
  await fireEvent.press(screen.getByText('Current session files'));
  expect(navigate).toHaveBeenLastCalledWith('worktree');
  await fireEvent.press(screen.getByText('Files from other sessions'));
  expect(navigate).toHaveBeenLastCalledWith('drafts');
  await rerender(
    <WikiDetails root="drafts" documentSession disabled={false} navigate={navigate} />,
  );
  await fireEvent.press(screen.getByText('Back to Wiki'));
  expect(navigate).toHaveBeenLastCalledWith('documents');
});

it('keeps generated files quiet but reports unsupported files before opening Details', async () => {
  const props = {
    root: 'documents' as const,
    documentSession: false,
    disabled: false,
    navigate: jest.fn(),
  };
  const { rerender } = await render(
    <WikiDetails
      {...props}
      status={{
        running: false,
        pending: false,
        excludedEntries: [{ path: '__pycache__', reason: 'generated' }],
      }}
    />,
  );
  expect(screen.queryByText(/Some files could not/)).toBeNull();
  await fireEvent.press(screen.getByText('Details'));
  expect(screen.getByText(/__pycache__: Generated files/)).toBeOnTheScreen();
  await rerender(
    <WikiDetails
      {...props}
      status={{
        running: false,
        pending: true,
        excludedEntries: [{ path: 'link', reason: 'unsupported' }],
      }}
    />,
  );
  expect(screen.getByText(/Some files could not/)).toBeOnTheScreen();
});

it('hides Wiki controls in Code and Sources and reports unknown save status', async () => {
  const props = { documentSession: false, disabled: false, navigate: jest.fn() };
  const { rerender } = await render(<WikiDetails {...props} root="worktree" />);
  expect(screen.queryByText('Details')).toBeNull();
  await rerender(<WikiDetails {...props} root="sources" />);
  expect(screen.queryByText('Details')).toBeNull();
  await rerender(
    <WikiDetails
      {...props}
      root="documents"
      status={{ running: false, pending: true, inspectionError: true }}
    />,
  );
  expect(screen.getByText(/save status could not be checked/)).toBeOnTheScreen();
});

it('keeps request errors and conflicts visible without exposing technical errors until expanded', async () => {
  await render(
    <WikiDetails
      root="documents"
      documentSession={false}
      disabled={false}
      navigate={jest.fn()}
      error="EACCES: private path"
      hasConflicts
    />,
  );
  expect(screen.getByText(/request could not be completed/)).toBeOnTheScreen();
  expect(screen.getByText(/Open the Conflicts folder/)).toBeOnTheScreen();
  expect(screen.queryByText('EACCES: private path')).toBeNull();
  await fireEvent.press(screen.getByText('Details'));
  expect(screen.getByText('EACCES: private path')).toBeOnTheScreen();
});

it('explains unavailable knowledge and hides recovery routes that require it', async () => {
  await render(
    <WikiDetails
      root="documents"
      documentSession={false}
      disabled={false}
      navigate={jest.fn()}
      error="this session has no knowledge folder"
    />,
  );
  expect(screen.getByText(/Open the Wiki from the project page/)).toBeOnTheScreen();
  await fireEvent.press(screen.getByText('Details'));
  expect(screen.queryByText('Files from other sessions')).toBeNull();
});

it.each([
  'This session is not linked to a project. Open the Wiki from a project.',
  'Knowledge storage is not configured. Ask your administrator to configure it.',
  'Session not found. Reopen the session and try again.',
])('shows actionable knowledge availability errors: %s', async (error) => {
  await render(
    <WikiDetails
      root="documents"
      documentSession={false}
      disabled={false}
      navigate={jest.fn()}
      error={error}
    />,
  );
  expect(screen.getByText(error)).toBeOnTheScreen();
  await fireEvent.press(screen.getByText('Details'));
  expect(screen.queryByText('Files from other sessions')).toBeNull();
});
