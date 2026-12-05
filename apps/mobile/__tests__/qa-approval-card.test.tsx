import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { VerityApiError, type VerityClient } from '@verity/mobile';
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
import { QAApprovalCard } from '../components/QAApprovalCard';
it('explains standing consent and submits only the selected project proposal', async () => {
  const decideQAApproval = jest.fn().mockResolvedValue(undefined);
  const client = {
    qaApprovals: jest.fn().mockResolvedValue({
      proposals: [
        { id: 'proposal', project_id: 'p', owner: 'team', repo: 'app', resource: 'pr:42' },
      ],
    }),
    decideQAApproval,
  } as unknown as VerityClient;
  await render(<QAApprovalCard client={client} sessionId="qa" />);
  await screen.findByText(/also permits future repairs/);
  expect(decideQAApproval).not.toHaveBeenCalled();
  await fireEvent.press(
    screen.getByRole('button', { name: 'Allow automatic repairs for this project' }),
  );
  await waitFor(() => expect(decideQAApproval).toHaveBeenCalledWith('p', 'proposal', true));
});

it('stops asking a server that refuses the approvals to this person', async () => {
  jest.useFakeTimers();
  try {
    const qaApprovals = jest.fn().mockRejectedValue(new VerityApiError(403, 'forbidden'));
    const client = { qaApprovals } as unknown as VerityClient;
    await render(<QAApprovalCard client={client} sessionId="s" />);
    await waitFor(() => expect(qaApprovals).toHaveBeenCalledTimes(1));
    // An older server refuses members; polling it every three seconds would only
    // repeat the refusal for as long as the session stays open.
    await act(async () => {
      jest.advanceTimersByTime(10_000);
    });
    expect(qaApprovals).toHaveBeenCalledTimes(1);
    // The Jest render wrapper mounts a single GestureHandlerRootView.
    expect(screen.container.children).toEqual([expect.objectContaining({ children: [] })]);
  } finally {
    jest.useRealTimers();
  }
});
