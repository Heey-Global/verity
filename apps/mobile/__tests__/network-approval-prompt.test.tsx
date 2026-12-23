import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { type VerityClient, VerityApiError } from '@verity/mobile';

import { NetworkApprovalPrompt } from '../components/NetworkApprovalPrompt';

const request = {
  id: '11111111-1111-4111-8111-111111111111',
  target: { host: 'example.com', protocol: 'tcp' as const, port: 443 },
  revision: 1,
  requestedBy: ['sandbox'],
  createdAt: 0,
  expiresAt: null,
  status: 'pending' as const,
};
const policy = { revision: 1, allowOnce: true as const, requests: { target: request }, grants: [] };
const clientMock = () => ({
  getProjectEgress: jest.fn().mockResolvedValue(policy),
  decideProjectEgress: jest.fn().mockResolvedValue(undefined),
  reopenProjectEgress: jest.fn().mockResolvedValue(undefined),
});
afterEach(() => jest.useRealTimers());

it('shows an old unanswered request directly in the session and submits its exact revision', async () => {
  const client = clientMock();
  await render(<NetworkApprovalPrompt client={client as unknown as VerityClient} projectId="p1" />);
  await screen.findByText('example.com');
  expect(screen.getByText('Every session and background process')).toBeTruthy();
  // Without a session nothing continues after approval, so nothing may promise it.
  expect(screen.queryByText(/The agent retries automatically/)).toBeNull();
  // A permanent rule stays possible from the card, as a fourth answer.
  expect(screen.getByRole('button', { name: 'Always allow' })).toBeEnabled();
  // Nothing binds a session grant here, so the third answer stays visible but off.
  expect(screen.getByRole('button', { name: 'Allow for this session' })).toBeDisabled();
  client.getProjectEgress.mockResolvedValue({ ...policy, requests: {} });
  await fireEvent.press(screen.getByText('Allow once'));
  await waitFor(() =>
    expect(client.decideProjectEgress).toHaveBeenCalledWith('p1', {
      requestId: request.id,
      revision: 1,
      allow: true,
      duration: 'once',
    }),
  );
  await waitFor(() => expect(screen.queryByText('example.com')).toBeNull());
});

it('binds a temporary approval to the session on the visible card', async () => {
  const client = clientMock();
  client.getProjectEgress.mockResolvedValue({
    ...policy,
    requests: { target: { ...request, sandboxGeneration: 'generation-a' } },
  });
  await render(
    <NetworkApprovalPrompt
      client={client as unknown as VerityClient}
      projectId="p1"
      sessionId="session-a"
    />,
  );
  expect(screen.queryByText('Allow for one hour')).toBeNull();
  expect(await screen.findByText(/for the whole project until this session ends/)).toBeTruthy();
  await fireEvent.press(await screen.findByText('Allow for this session'));
  expect(client.decideProjectEgress).toHaveBeenCalledWith('p1', {
    requestId: request.id,
    revision: 1,
    allow: true,
    duration: 'for_now',
    sessionId: 'session-a',
    // The session the card sits in continues once the destination is approved.
    resumeSessionId: 'session-a',
  });
});

it('discovers new requests while the session remains open and allows denial', async () => {
  jest.useFakeTimers();
  const client = clientMock();
  client.getProjectEgress.mockResolvedValueOnce({ ...policy, requests: {} });
  await render(<NetworkApprovalPrompt client={client as unknown as VerityClient} projectId="p1" />);
  await act(async () => {});
  expect(screen.queryByText('example.com')).toBeNull();
  await act(async () => jest.advanceTimersByTime(5000));
  expect(screen.getByText('example.com')).toBeTruthy();
  await fireEvent.press(screen.getByText('Deny'));
  await waitFor(() =>
    expect(client.decideProjectEgress).toHaveBeenCalledWith('p1', {
      requestId: request.id,
      revision: 1,
      allow: false,
    }),
  );
});

it('requires an explicit review of changed policy before showing an allow button', async () => {
  const client = clientMock();
  client.getProjectEgress.mockResolvedValue({ ...policy, revision: 2 });
  await render(<NetworkApprovalPrompt client={client as unknown as VerityClient} projectId="p1" />);
  await screen.findByText(/Network rules changed/);
  expect(screen.queryByText('Allow once')).toBeNull();
  expect(client.decideProjectEgress).not.toHaveBeenCalled();
  client.getProjectEgress.mockResolvedValue({
    ...policy,
    revision: 3,
    requests: { target: { ...request, revision: 3 } },
  });
  await fireEvent.press(screen.getByText('Review current request'));
  await waitFor(() =>
    expect(client.reopenProjectEgress).toHaveBeenCalledWith('p1', {
      target: request.target,
      revision: 2,
    }),
  );
  await screen.findByText('Allow once');
  expect(client.decideProjectEgress).not.toHaveBeenCalled();
});

it('refreshes a conflicting decision and never retries the allow automatically', async () => {
  const client = clientMock();
  client.decideProjectEgress.mockRejectedValueOnce(new VerityApiError(409, 'stale'));
  await render(<NetworkApprovalPrompt client={client as unknown as VerityClient} projectId="p1" />);
  await screen.findByText('Allow once');
  await fireEvent.press(screen.getByText('Allow once'));
  await screen.findByText(/Network rules changed/);
  expect(client.decideProjectEgress).toHaveBeenCalledTimes(1);
});

it('does not carry a request over to a different project after a delayed fetch', async () => {
  const client = clientMock();
  let finish!: (value: typeof policy) => void;
  client.getProjectEgress.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  client.getProjectEgress.mockResolvedValue({ ...policy, requests: {} });
  const view = await render(
    <NetworkApprovalPrompt client={client as unknown as VerityClient} projectId="p1" />,
  );
  await view.rerender(
    <NetworkApprovalPrompt client={client as unknown as VerityClient} projectId="p2" />,
  );
  await act(async () => finish(policy));
  expect(screen.queryByText('example.com')).toBeNull();
});

it('keeps the reviewed target selected when another stale request becomes oldest', async () => {
  const client = clientMock();
  const second = {
    ...request,
    id: 'second',
    createdAt: 1,
    target: { ...request.target, host: 'second.example' },
  };
  client.getProjectEgress.mockResolvedValue({
    ...policy,
    revision: 2,
    requests: { target: request, second },
  });
  await render(<NetworkApprovalPrompt client={client as unknown as VerityClient} projectId="p1" />);
  await screen.findByText('example.com');
  client.getProjectEgress.mockResolvedValue({
    ...policy,
    revision: 3,
    requests: {
      target: { ...request, id: 'reviewed', createdAt: 2, revision: 3 },
      second,
    },
  });
  await fireEvent.press(screen.getByText('Review current request'));
  await screen.findByText('Allow once');
  expect(screen.getByText('example.com')).toBeTruthy();
  await fireEvent.press(screen.getByText('Allow once'));
  await waitFor(() =>
    expect(client.decideProjectEgress).toHaveBeenCalledWith('p1', {
      requestId: 'reviewed',
      revision: 3,
      allow: true,
      duration: 'once',
    }),
  );
});

it('requires explicit reopening of an expired request from an older server', async () => {
  const client = clientMock();
  client.getProjectEgress.mockResolvedValue({
    ...policy,
    requests: { target: { ...request, expiresAt: Date.now() - 1 } },
  });
  await render(<NetworkApprovalPrompt client={client as unknown as VerityClient} projectId="p1" />);
  await screen.findByText(/This request expired/);
  expect(screen.queryByText('Allow once')).toBeNull();
  expect(screen.queryByText('Deny')).toBeNull();
  client.getProjectEgress.mockResolvedValue({
    ...policy,
    requests: { target: { ...request, id: 'reopened', expiresAt: Date.now() + 60000 } },
  });
  await fireEvent.press(screen.getByText('Review current request'));
  await waitFor(() =>
    expect(client.reopenProjectEgress).toHaveBeenCalledWith('p1', {
      target: request.target,
      revision: policy.revision,
    }),
  );
  await screen.findByText('Allow once');
  expect(client.decideProjectEgress).not.toHaveBeenCalled();
});

// A server update is the header's connection bar's to report. The card polls
// every five seconds, so without this each failed poll put a second, red copy
// of the outage into every open session — and kept it after the server returned.
it('leaves an outage to the connection bar and reloads once the server is back', async () => {
  const { SERVER_MAINTENANCE_MESSAGE } =
    jest.requireActual<typeof import('@verity/mobile')>('@verity/mobile');
  const { serverConnection } =
    jest.requireActual<typeof import('../lib/serverConnection')>('../lib/serverConnection');
  serverConnection.reportFailure('maintenance', SERVER_MAINTENANCE_MESSAGE);
  try {
    const client = clientMock();
    client.getProjectEgress.mockRejectedValue(new VerityApiError(503, SERVER_MAINTENANCE_MESSAGE));
    await render(
      <NetworkApprovalPrompt client={client as unknown as VerityClient} projectId="p1" />,
    );
    await waitFor(() => expect(client.getProjectEgress).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryByText('Could not refresh network requests. Try again.')).toBeNull();
    expect(screen.queryByText('Network access')).toBeNull();
    client.getProjectEgress.mockResolvedValue(policy);
    await act(() => serverConnection.reportSuccess());
    expect(await screen.findByText('example.com')).toBeTruthy();
    expect(screen.queryByText('Could not refresh network requests. Try again.')).toBeNull();
  } finally {
    await act(() => serverConnection.reset());
  }
});

it('still reports a refresh failure the connection bar does not show', async () => {
  jest.useFakeTimers();
  const client = clientMock();
  client.getProjectEgress.mockRejectedValueOnce(new VerityApiError(500, 'internal'));
  await render(<NetworkApprovalPrompt client={client as unknown as VerityClient} projectId="p1" />);
  expect(await screen.findByText('Could not refresh network requests. Try again.')).toBeTruthy();
  // The next successful poll ends the failure instead of leaving it beside the request.
  await act(async () => jest.advanceTimersByTime(5000));
  expect(screen.getByText('example.com')).toBeTruthy();
  expect(screen.queryByText('Could not refresh network requests. Try again.')).toBeNull();
});

// An app updated over the air can meet a server without "Allow once", which rejects it.
it('keeps the answers an older server understands', async () => {
  const client = clientMock();
  const { allowOnce: _unsupported, ...older } = policy;
  client.getProjectEgress.mockResolvedValue({
    ...older,
    requests: { target: { ...request, sandboxGeneration: 'generation-a' } },
  });
  await render(
    <NetworkApprovalPrompt
      client={client as unknown as VerityClient}
      projectId="p1"
      sessionId="session-a"
    />,
  );
  await screen.findByText('Always allow');
  expect(screen.queryByText('Allow once')).toBeNull();
  expect(screen.queryByText(/five minutes/)).toBeNull();
  await fireEvent.press(screen.getByText('Allow for now'));
  expect(client.decideProjectEgress).toHaveBeenCalledWith('p1', {
    requestId: request.id,
    revision: 1,
    allow: true,
    duration: 'for_now',
    sessionId: 'session-a',
    resumeSessionId: 'session-a',
  });
  client.decideProjectEgress.mockClear();
  await waitFor(() => expect(screen.getByText('Always allow')).toBeEnabled());
  await fireEvent.press(screen.getByText('Always allow'));
  await waitFor(() =>
    expect(client.decideProjectEgress).toHaveBeenCalledWith('p1', {
      requestId: request.id,
      revision: 1,
      allow: true,
      duration: 'always',
      resumeSessionId: 'session-a',
    }),
  );
});

it('makes a permanent rule from the card with Always allow', async () => {
  const client = clientMock();
  await render(<NetworkApprovalPrompt client={client as unknown as VerityClient} projectId="p1" />);
  await screen.findByText('example.com');
  client.getProjectEgress.mockResolvedValue({ ...policy, requests: {} });
  await fireEvent.press(screen.getByText('Always allow'));
  await waitFor(() =>
    expect(client.decideProjectEgress).toHaveBeenCalledWith('p1', {
      requestId: request.id,
      revision: 1,
      allow: true,
      duration: 'always',
    }),
  );
  // One answer only: the other buttons cannot send a second decision meanwhile.
  expect(client.decideProjectEgress).toHaveBeenCalledTimes(1);
});
