// ADR 0038: a protected secret is allowed once, signed with Face ID on a registered device.
jest.mock('../lib/client', () => ({ createVerityClient: jest.fn(() => ({ client: true })) }));
jest.mock('../lib/approvalDevices', () => ({
  secretSigningReadiness: jest.fn(),
  signSecretUse: jest.fn(),
  enrollFirstApprovalDevice: jest.fn(),
}));
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { ManagedDevServer } from '@verity/mobile';
import { Alert } from 'react-native';

import { DevServerApprovalHost } from '../components/project/DevServerApprovalHost';
import { ManagedServerBlock } from '../components/project/ManagedServers';
import {
  confirmAndApproveManagedServer,
  managedServerApproval,
} from '../components/project/managedServerApproval';
import { ToolApprovalCard } from '../components/ToolApprovalCard';
import {
  enrollFirstApprovalDevice,
  secretSigningReadiness,
  signSecretUse,
} from '../lib/approvalDevices';

const readiness = jest.mocked(secretSigningReadiness);
const sign = jest.mocked(signSecretUse);
const enroll = jest.mocked(enrollFirstApprovalDevice);
const signature = { statement: { approvalId: 'signed' }, signature: 'sig' } as never;

const entry = (protection: 'device' | 'none') => ({
  alias: 'STRIPE_SECRET_KEY',
  secretId: 'sec-1',
  version: 1,
  ownerProjectId: 'shop',
  valueSha256: 'b'.repeat(64),
  protection,
});
const card = (protection: 'device' | 'none' = 'device') => ({
  projectId: 'shop',
  secrets: [entry(protection)],
});
const httpRequest = {
  url: 'https://api.stripe.com/v1/customers',
  secretAlias: 'STRIPE_SECRET_KEY',
  auth: { header: 'Authorization', scheme: 'Bearer' },
};
const httpCard = (protection: 'device' | 'none' = 'device') => ({
  tool: 'verity_http_request',
  input: { ...httpRequest, secretApproval: card(protection) },
  secretSource: { project: '', config: '', builtin: true as const },
});

async function renderCard(request = httpCard()) {
  const decide = jest.fn();
  const allow = jest.fn();
  await render(
    <ToolApprovalCard
      request={request}
      actions={{ allow, decide, deciding: false, disabled: false }}
    />,
  );
  // The device's readiness is read when the card appears.
  await act(async () => undefined);
  return { decide, allow };
}

beforeEach(() => {
  jest.clearAllMocks();
  sign.mockResolvedValue(signature);
});

it('allows a protected secret once, signed for the request the card shows', async () => {
  readiness.mockResolvedValue({ state: 'ready' });
  const { decide, allow } = await renderCard();
  // A protected secret is signed for one use: no session grant may be offered.
  expect(screen.queryByRole('button', { name: /this session/ })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Allow in project for 30 days' })).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Allow once with Face ID' }));
  await act(async () => undefined);
  // Signed from what the card shows, without what the Server added to describe it.
  expect(sign).toHaveBeenCalledWith({ client: true }, 'shop', card(), {
    kind: 'http',
    request: httpRequest,
  });
  expect(decide).toHaveBeenCalledWith({ behavior: 'allow', deviceApproval: signature });
  expect(allow).not.toHaveBeenCalled();
});

it('keeps the usual choices for a card without a protected secret', async () => {
  readiness.mockResolvedValue({ state: 'ready' });
  const { allow } = await renderCard(httpCard('none'));
  await fireEvent.press(screen.getByRole('button', { name: 'Allow once' }));
  expect(allow).toHaveBeenCalledWith();
  expect(sign).not.toHaveBeenCalled();
});

it('offers only Deny where this device cannot approve, such as a browser', async () => {
  readiness.mockResolvedValue({ state: 'unavailable', message: 'Not in a browser.' });
  const { decide } = await renderCard();
  expect(screen.queryByRole('button', { name: 'Allow once with Face ID' })).toBeNull();
  expect(screen.getByText('Cannot approve here')).toBeTruthy();
  expect(screen.getByText(/Not in a browser\./u)).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Deny' }));
  expect(decide).toHaveBeenCalledWith({ behavior: 'deny' });
});

it('sets this device up as the first approval device, then approves', async () => {
  readiness.mockResolvedValue({ state: 'first-device' });
  const { decide } = await renderCard();
  await fireEvent.press(screen.getByRole('button', { name: 'Allow once with Face ID' }));
  await act(async () => undefined);
  expect(screen.getByText('Use this device to approve secrets?')).toBeTruthy();
  expect(enroll).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Use this device' }));
  await act(async () => undefined);
  expect(enroll).toHaveBeenCalledWith({ client: true }, 'shop');
  expect(decide).toHaveBeenCalledWith({ behavior: 'allow', deviceApproval: signature });
});

// Another device must confirm this one; enrolling it alone would be refused by the Safe.
it('sends a device another one must add to Secret approvals', async () => {
  readiness.mockResolvedValue({ state: 'add-device' });
  const { decide } = await renderCard();
  await fireEvent.press(screen.getByRole('button', { name: 'Allow once with Face ID' }));
  await act(async () => undefined);
  expect(screen.getByText(/Secret approvals first/u)).toBeTruthy();
  expect(enroll).not.toHaveBeenCalled();
  expect(decide).not.toHaveBeenCalled();
});

it('allows only Deny for a card this app cannot read', async () => {
  readiness.mockResolvedValue({ state: 'ready' });
  const { decide } = await renderCard({
    ...httpCard('none'),
    input: { ...httpRequest, secretApproval: { projectId: 'shop', secrets: 'newer' } } as never,
  });
  for (const name of ['Allow once', 'Allow for this session'])
    expect(screen.getByRole('button', { name })).toBeDisabled();
  expect(screen.getByText('Update the app')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Deny' }));
  expect(decide).toHaveBeenCalledWith({ behavior: 'deny' });
});

// Each tap would ask for Face ID and sign a statement of its own.
it('signs once while an approval is under way', async () => {
  readiness.mockResolvedValue({ state: 'ready' });
  let finish: (value: never) => void = () => undefined;
  sign.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  const { decide } = await renderCard();
  const button = screen.getByRole('button', { name: 'Allow once with Face ID' });
  await fireEvent.press(button);
  await act(async () => undefined);
  await fireEvent.press(button);
  await act(async () => undefined);
  expect(sign).toHaveBeenCalledTimes(1);
  // Nor can Deny race the approval that is being signed.
  await fireEvent.press(screen.getByRole('button', { name: 'Deny' }));
  expect(decide).not.toHaveBeenCalledWith({ behavior: 'deny' });
  await act(async () => finish(signature));
  expect(decide).toHaveBeenCalledTimes(1);
});

it('signs once when tapped twice while it still asks whether this device approves', async () => {
  let ready: (value: { state: 'ready' }) => void = () => undefined;
  readiness.mockImplementation(() => new Promise((resolve) => (ready = resolve)));
  const { decide } = await renderCard();
  const button = screen.getByRole('button', { name: 'Allow once with Face ID' });
  await fireEvent.press(button);
  await fireEvent.press(button);
  await act(async () => ready({ state: 'ready' }));
  await act(async () => undefined);
  expect(sign).toHaveBeenCalledTimes(1);
  expect(decide).toHaveBeenCalledTimes(1);
});

const devServer = (extra: Partial<ManagedDevServer> = {}): ManagedDevServer => ({
  id: 'shop-preview',
  name: 'Shop Preview',
  command: 'npm run dev',
  workdir: 'apps/shop',
  approved: false,
  secretBindings: [{ secretAlias: 'STRIPE_SECRET_KEY', env: 'STRIPE_KEY' }],
  providerSnapshot: { provider: 'doppler', project: 'Verity', config: 'STRIPE_SECRET_KEY' },
  secretDelivery: [
    { reference: 'STRIPE_SECRET_KEY', delivery: 'placeholder', destinations: ['api.stripe.com'] },
  ],
  secretApproval: card(),
  deviceApprovalExpiresAt: null,
  instance: null,
  elsewhere: [],
  ...extra,
});

it('approves a protected dev server on its card, for its starts', async () => {
  readiness.mockResolvedValue({ state: 'ready' });
  const alert = jest.spyOn(Alert, 'alert');
  const approveManagedDevServer = jest.fn(async () => []);
  const server = devServer({
    command: 'npm  run "dev mode"',
    providerSnapshot: {
      provider: 'doppler',
      project: 'shop',
      config: 'dev',
      sources: [
        { connectionId: 'verity-safe', project: 'Verity', config: 'STRIPE_SECRET_KEY' },
        { connectionId: 'team', project: 'shop', config: 'dev' },
      ],
    },
  });
  await render(<DevServerApprovalHost />);
  let approved: unknown;
  await act(async () => {
    void confirmAndApproveManagedServer(
      { approveManagedDevServer },
      'session-1',
      server,
      managedServerApproval(server),
      { title: 'Allow?', action: 'Allow', warning: '' },
      { local: true },
    ).then((result) => {
      approved = result;
    });
  });
  expect(alert).not.toHaveBeenCalled();
  expect(screen.getByText('Start Shop Preview')).toBeTruthy();
  expect(screen.getByText(server.command, { normalizer: (text) => text })).toBeTruthy();
  expect(
    screen.getByText(/Stored in Verity, Doppler · shop \/ dev · Connection \(team\)/),
  ).toBeTruthy();
  expect(screen.getByText('Starts and restarts for 12 hours')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Approve with Face ID' }));
  await act(async () => undefined);
  expect(sign).toHaveBeenCalledWith({ client: true }, 'shop', card(), {
    kind: 'dev-server',
    request: {
      serverId: 'shop-preview',
      command: server.command,
      workdir: 'apps/shop',
      secretBindings: [{ secretAlias: 'STRIPE_SECRET_KEY', env: 'STRIPE_KEY' }],
      delivery: server.secretDelivery,
    },
  });
  expect(approveManagedDevServer).toHaveBeenCalledWith(
    'session-1',
    'shop-preview',
    managedServerApproval(server),
    { local: true, deviceApproval: signature },
  );
  expect(approved).toEqual([]);
  expect(screen.queryByText('Start Shop Preview')).toBeNull();
});

it('says when a dev server needs Face ID again', async () => {
  const block = (server: ManagedDevServer) => (
    <ManagedServerBlock
      server={server}
      publicLink={undefined}
      publicSharing="available"
      pending={undefined}
      pinCopied={false}
      onLocal={jest.fn()}
      onOnline={jest.fn()}
      onOpenLocal={jest.fn()}
      onOpenPublic={jest.fn()}
      onSharePublic={jest.fn()}
      onCopyPin={jest.fn()}
      onDetails={jest.fn()}
      onStopElsewhere={jest.fn()}
      onOpenSettings={undefined}
    />
  );
  const { rerender } = await render(block(devServer()));
  expect(screen.getByText('Turn on to approve with Face ID.')).toBeTruthy();
  const ran = {
    id: 'instance-1',
    sessionId: 'session-1',
    state: 'stopped' as const,
    desired: 'stopped' as const,
    detail: null,
    url: null,
    sandboxPort: 5173,
    awaitingApproval: false,
    restartToApply: false,
    startedAt: null,
  };
  await rerender(block(devServer({ instance: ran })));
  expect(screen.getByText('Approval expired. Turn on to approve with Face ID.')).toBeTruthy();
  await rerender(
    block(devServer({ instance: ran, deviceApprovalExpiresAt: '2026-12-12T22:00:00Z' })),
  );
  expect(screen.getByText('Starts the server on your network')).toBeTruthy();
});

it('keeps server retry details scrollable and direct credentials beside the action', async () => {
  readiness.mockResolvedValue({ state: 'ready' });
  sign.mockRejectedValueOnce(new Error('Signing failed'));
  const server = devServer({
    secretBindings: [
      ...devServer().secretBindings,
      { secretAlias: 'EXPO_TOKEN', env: 'EXPO_TOKEN' },
    ],
    secretDelivery: [
      { reference: 'STRIPE_SECRET_KEY', delivery: 'placeholder', destinations: ['api.stripe.com'] },
      { reference: 'EXPO_TOKEN', delivery: 'plaintext', reason: 'no_destinations' },
    ],
  });
  await render(<DevServerApprovalHost />);
  let result!: ReturnType<typeof confirmAndApproveManagedServer>;
  await act(async () => {
    result = confirmAndApproveManagedServer(
      { approveManagedDevServer: jest.fn() },
      'session-1',
      server,
      managedServerApproval(server),
      { title: 'Allow?', action: 'Allow', warning: 'Network access warning' },
    );
  });
  const retry = () => screen.getByRole('button', { name: 'Share credentials with Face ID' });
  await fireEvent.press(retry());
  const body = within(screen.getByTestId('secret-approval-body'));
  expect(body.getByText('Not approved')).toBeTruthy();
  expect(body.getByText('Network access warning')).toBeTruthy();
  expect(body.getByText('Starts and restarts for 12 hours')).toBeTruthy();
  expect(body.getByText(server.command)).toBeTruthy();
  expect(body.queryByText('EXPO_TOKEN')).toBeNull();
  expect(screen.getByText('EXPO_TOKEN')).toBeTruthy();
  expect(retry()).toBeEnabled();
  await fireEvent.press(screen.getByRole('button', { name: 'Deny' }));
  await expect(result).resolves.toBeNull();
});
