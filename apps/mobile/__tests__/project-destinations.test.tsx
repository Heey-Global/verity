import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { type VerityClient, VerityApiError } from '@verity/mobile';

jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
import { refocus } from './support/settingsHarness';
import { ProjectDestinations } from '../components/settings/ProjectDestinations';

const target = { host: 'example.com', protocol: 'tcp' as const, port: 443 };
const request = {
  id: '11111111-1111-4111-8111-111111111111',
  revision: 7,
  target,
  requestedBy: ['sandbox'],
  createdAt: Date.now(),
  expiresAt: Date.now() + 60000,
  status: 'pending' as const,
};
const grant = {
  id: '22222222-2222-4222-8222-222222222222',
  target: { host: 'dns.example.com', protocol: 'udp' as const, port: 53 },
  approvedBy: 'user',
  approvedAt: Date.now(),
  expiresAt: null,
};
const policy = { revision: 7, requests: { example: request }, grants: [grant] };
async function setup(canDecide = true) {
  const client = {
    getProjectEgress: jest.fn().mockResolvedValue(policy),
    decideProjectEgress: jest.fn().mockResolvedValue(undefined),
    revokeProjectEgress: jest.fn().mockResolvedValue(undefined),
  };
  const view = await render(
    <ProjectDestinations
      client={client as unknown as VerityClient}
      projectId="project-a"
      canDecide={canDecide}
    />,
  );
  return { client, view };
}

it('renders exact targets and sends current revisions for allow, deny and revoke', async () => {
  const { client } = await setup();
  await screen.findByText('Port 443 (HTTPS) · TCP');
  expect(screen.getByText('example.com')).toBeTruthy();
  expect(screen.getByText('Always allowed')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Always allow example.com · Port 443 (HTTPS) · TCP'));
  await waitFor(() => expect(client.getProjectEgress).toHaveBeenCalledTimes(2));
  expect(client.decideProjectEgress).toHaveBeenLastCalledWith('project-a', {
    requestId: request.id,
    revision: 7,
    allow: true,
    duration: 'always',
  });
  await fireEvent.press(screen.getByLabelText('Deny example.com · Port 443 (HTTPS) · TCP'));
  await waitFor(() => expect(client.getProjectEgress).toHaveBeenCalledTimes(3));
  expect(client.decideProjectEgress).toHaveBeenLastCalledWith('project-a', {
    requestId: request.id,
    revision: 7,
    allow: false,
  });
  await fireEvent.press(screen.getByLabelText('Revoke dns.example.com · Port 53 · UDP'));
  await waitFor(() => expect(client.getProjectEgress).toHaveBeenCalledTimes(4));
  expect(client.revokeProjectEgress).toHaveBeenCalledWith('project-a', {
    grantId: grant.id,
    revision: 7,
  });
});

it('groups grants by host and blocks the host with the current policy revision', async () => {
  const block = jest.fn().mockResolvedValue(undefined);
  const host = grant.target.host;
  const second = {
    ...grant,
    id: 'alternate',
    target: { ...grant.target, protocol: 'tcp', port: 22 },
  };
  const getProjectEgress = jest
    .fn()
    .mockResolvedValueOnce({
      ...policy,
      grants: [grant, second],
      protection: 'off',
      sandboxProtection: 'protected',
    })
    .mockResolvedValue({
      ...policy,
      revision: 8,
      grants: [],
      blockedHosts: { [host]: { blockedAt: 1, blockedBy: 'user' } },
    });
  const client = { getProjectEgress, setProjectEgressHostBlocked: block };
  await render(
    <ProjectDestinations client={client as unknown as VerityClient} projectId="project-a" />,
  );
  expect(await screen.findAllByText(host)).toHaveLength(1);
  expect(screen.getByText('Port 22 (SSH) · TCP')).toBeTruthy();
  expect(screen.getByText('Port 53 · UDP')).toBeTruthy();
  expect(screen.getByText('Off')).toBeTruthy();
  expect(screen.getByText('Protected')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText(`Block ${host}`));
  expect(block).not.toHaveBeenCalled();
  await fireEvent.press(await screen.findByRole('button', { name: 'Block' }));
  await screen.findByLabelText(`Unblock ${host}`);
  expect(block).toHaveBeenCalledWith('project-a', { host, revision: 7, blocked: true });
});

it('reads a member’s activity through the project endpoint', async () => {
  const projectNetworkActivity = jest.fn().mockResolvedValue({
    events: [
      {
        eventId: 'denial',
        operationId: 'denial',
        kind: 'network.denied',
        domain: 'network',
        recordedAt: '2026-12-07T08:30:00Z',
        project: { id: 'project-a', label: 'Shop App' },
        imageId: null,
        payload: target,
      },
    ],
    nextBefore: null,
    oldestRecordedAt: null,
  });
  const client = {
    getProjectEgress: jest.fn().mockResolvedValue(policy),
    projectNetworkActivity,
    auditEvents: jest.fn(),
  };
  await render(
    <ProjectDestinations
      client={client as unknown as VerityClient}
      projectId="project-a"
      canDecide={false}
      showActivity
    />,
  );
  expect(await screen.findByText('Denied example.com')).toBeTruthy();
  expect(projectNetworkActivity).toHaveBeenCalledWith('project-a');
  expect(client.auditEvents).not.toHaveBeenCalled();
  expect(screen.queryByLabelText(/^Block /)).toBeNull();
});

it('reloads stale rules without replaying the decision', async () => {
  const { client } = await setup();
  await screen.findByText('Port 443 (HTTPS) · TCP');
  client.decideProjectEgress.mockRejectedValueOnce(new VerityApiError(409, 'stale'));
  client.getProjectEgress.mockResolvedValueOnce({ revision: 8, requests: {}, grants: [] });
  await fireEvent.press(screen.getByLabelText('Always allow example.com · Port 443 (HTTPS) · TCP'));
  await screen.findByText(/Review the refreshed list before deciding again/);
  await screen.findByText('No hosts allowed yet');
  expect(client.decideProjectEgress).toHaveBeenCalledTimes(1);
});

it('blocks further actions after management permission is denied', async () => {
  const { client } = await setup();
  await screen.findByText('Port 443 (HTTPS) · TCP');
  client.decideProjectEgress.mockRejectedValueOnce(new VerityApiError(403, 'forbidden'));
  await fireEvent.press(screen.getByLabelText('Deny example.com · Port 443 (HTTPS) · TCP'));
  await screen.findByText('Managing destination rules requires project management permission.');
  await waitFor(() => expect(client.getProjectEgress).toHaveBeenCalledTimes(2));
  expect(screen.getByLabelText('Revoke dns.example.com · Port 53 · UDP')).toBeDisabled();
});

it('hides stale project rules when a reload loses read permission', async () => {
  const { client } = await setup();
  await screen.findByText('Port 443 (HTTPS) · TCP');
  // The reload after a decision is the read that loses permission.
  client.getProjectEgress.mockRejectedValueOnce(new VerityApiError(403, 'forbidden'));
  await fireEvent.press(screen.getByLabelText('Deny example.com · Port 443 (HTTPS) · TCP'));
  await screen.findByText('You do not have permission to view destination rules.');
  expect(screen.queryByText('example.com')).toBeNull();
});

it('requires explicit reopening when another policy change made a card stale', async () => {
  const client = {
    getProjectEgress: jest.fn().mockResolvedValue({ ...policy, revision: 8 }),
    reopenProjectEgress: jest.fn().mockResolvedValue(undefined),
    decideProjectEgress: jest.fn(),
  };
  await render(
    <ProjectDestinations client={client as unknown as VerityClient} projectId="project-a" />,
  );
  await screen.findByText('Needs review');
  expect(screen.queryByLabelText('Always allow example.com · Port 443 (HTTPS) · TCP')).toBeNull();
  client.getProjectEgress.mockResolvedValueOnce({
    ...policy,
    revision: 9,
    requests: { example: { ...request, revision: 9 } },
  });
  await fireEvent.press(
    screen.getByLabelText('Request approval again for example.com · Port 443 (HTTPS) · TCP'),
  );
  await screen.findByLabelText('Always allow example.com · Port 443 (HTTPS) · TCP');
  expect(client.reopenProjectEgress).toHaveBeenCalledWith('project-a', { target, revision: 8 });
  expect(client.decideProjectEgress).not.toHaveBeenCalled();
});

it('never renders a late response for a different project', async () => {
  let finish: ((value: unknown) => void) | undefined;
  const client = {
    getProjectEgress: jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValueOnce({ revision: 0, requests: {}, grants: [] }),
  };
  const view = await render(
    <ProjectDestinations client={client as unknown as VerityClient} projectId="project-a" />,
  );
  await view.rerender(
    <ProjectDestinations client={client as unknown as VerityClient} projectId="project-b" />,
  );
  await screen.findByText('No hosts allowed yet');
  finish?.(policy);
  await waitFor(() => expect(screen.queryByText('example.com')).toBeNull());
  expect(client.getProjectEgress.mock.calls.map(([projectId]) => projectId)).toEqual([
    'project-a',
    'project-b',
  ]);
});

it('offers unanswered requests without a deadline after returning to settings', async () => {
  const client = {
    getProjectEgress: jest.fn().mockResolvedValue({
      ...policy,
      requests: { example: { ...request, createdAt: 1, expiresAt: null } },
    }),
    decideProjectEgress: jest.fn().mockResolvedValue(undefined),
  };
  await render(
    <ProjectDestinations client={client as unknown as VerityClient} projectId="project-a" />,
  );
  await screen.findByText('Waiting for your decision');
  await fireEvent.press(screen.getByLabelText('Always allow example.com · Port 443 (HTTPS) · TCP'));
  await waitFor(() =>
    expect(client.decideProjectEgress).toHaveBeenCalledWith('project-a', {
      requestId: request.id,
      revision: 7,
      allow: true,
      duration: 'always',
    }),
  );
});

it('shows the rules to someone without manage, with nothing to decide', async () => {
  // Deciding, reopening and revoking need manage; a creator without it reaches
  // this screen to pause the sandbox (ADR 0023 §1).
  await setup(false);
  expect(await screen.findByText('Port 443 (HTTPS) · TCP')).toBeTruthy();
  expect(screen.getByText('example.com')).toBeTruthy();
  expect(screen.getByText('dns.example.com')).toBeTruthy();
  expect(screen.getByText('Port 53 · UDP')).toBeTruthy();
  expect(
    screen.queryByLabelText(/^(Always allow|Allow|Deny|Revoke|Request approval again)/),
  ).toBeNull();
});

it('shows requests that arrived while the screen was in the background on return', async () => {
  const { client } = await setup();
  await screen.findByText('Port 443 (HTTPS) · TCP');
  expect(client.getProjectEgress).toHaveBeenCalledTimes(1);
  client.getProjectEgress.mockResolvedValueOnce({
    ...policy,
    requests: {
      ...policy.requests,
      later: {
        ...request,
        id: '33333333-3333-4333-8333-333333333333',
        target: { ...target, host: 'later.example.com' },
      },
    },
  });
  await act(() => refocus());
  expect(await screen.findByText('later.example.com')).toBeTruthy();
  expect(client.getProjectEgress).toHaveBeenCalledTimes(2);
});

it('says that an allowed destination is not open in the running sandbox', async () => {
  const getProjectEgress = jest.fn().mockResolvedValue({
    ...policy,
    protection: 'on',
    sandboxProtection: 'protected',
    grants: [{ ...grant, inactive: 'dns_failed' }],
  });
  await render(
    <ProjectDestinations
      client={{ getProjectEgress } as unknown as VerityClient}
      projectId="project-a"
    />,
  );
  expect(await screen.findByText('Always allowed · Not open: name lookup failed')).toBeTruthy();
});
