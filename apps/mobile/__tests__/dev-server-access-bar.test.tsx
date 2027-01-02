// The dev-server start cards answer with the shared bar when the Server offers it.
jest.mock('../lib/client', () => ({ createVerityClient: jest.fn(() => ({ client: true })) }));
jest.mock('../lib/approvalDevices', () => ({
  secretSigningReadiness: jest.fn(),
  signSecretUse: jest.fn(),
  enrollFirstApprovalDevice: jest.fn(),
}));
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { ManagedDevServer } from '@verity/mobile';
import { DevServerApprovalHost } from '../components/project/DevServerApprovalHost';
import {
  confirmAndApproveManagedServer,
  managedServerApproval,
} from '../components/project/managedServerApproval';
import { secretSigningReadiness, signSecretUse } from '../lib/approvalDevices';

const readiness = jest.mocked(secretSigningReadiness);
const sign = jest.mocked(signSecretUse);
const signature = { statement: { approvalId: 'signed' }, signature: 'sig' } as never;
const protectedCard = {
  projectId: 'shop',
  secrets: [
    {
      alias: 'STRIPE_SECRET_KEY',
      secretId: 'sec-1',
      version: 1,
      ownerProjectId: 'shop',
      valueSha256: 'b'.repeat(64),
      protection: 'device' as const,
    },
  ],
};
const signedServer = (): ManagedDevServer => ({
  id: 'shop-preview',
  name: 'Shop Preview',
  command: 'npm run dev',
  workdir: 'apps/shop',
  approved: false,
  allowOnce: true,
  secretBindings: [{ secretAlias: 'STRIPE_SECRET_KEY', env: 'STRIPE_KEY' }],
  providerSnapshot: { provider: 'doppler', project: 'Verity', config: 'STRIPE_SECRET_KEY' },
  secretDelivery: [
    { reference: 'STRIPE_SECRET_KEY', delivery: 'placeholder', destinations: ['api.stripe.com'] },
  ],
  secretApproval: protectedCard,
  deviceApprovalExpiresAt: null,
  instance: null,
  elsewhere: [],
});
const plainServer = (): ManagedDevServer => ({
  id: 'api',
  name: 'API',
  command: 'node server.mjs',
  workdir: '.',
  approved: false,
  allowOnce: true,
  secretBindings: [],
  instance: null,
  elsewhere: [],
});
const answers = () =>
  ['Deny', 'Allow once', 'Allow for this session'].map((name) =>
    screen.getByRole('button', { name }),
  );

beforeEach(() => {
  jest.clearAllMocks();
  readiness.mockResolvedValue({ state: 'ready' });
  sign.mockResolvedValue(signature);
});

async function ask(server: ManagedDevServer) {
  const approveManagedDevServer = jest.fn(async () => []);
  await render(<DevServerApprovalHost />);
  let result!: Promise<unknown>;
  await act(async () => {
    result = confirmAndApproveManagedServer(
      { approveManagedDevServer },
      'session-1',
      server,
      managedServerApproval(server),
      { title: 'Allow API locally?', action: 'Allow', warning: 'Network warning' },
      { local: true },
    );
  });
  return { approveManagedDevServer, result };
}

it.each([
  ['Allow once', 'once'],
  ['Allow for this session', 'session'],
] as const)('sends %s from the card without a protected secret', async (label, scope) => {
  const { approveManagedDevServer } = await ask(plainServer());
  expect(answers()).toHaveLength(3);
  expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
  // What the answer allows stays readable on the card.
  expect(screen.getByText('Runs “node server.mjs” in the session folder')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: label }));
  await act(async () => undefined);
  expect(approveManagedDevServer).toHaveBeenCalledWith(
    'session-1',
    'api',
    managedServerApproval(plainServer()),
    { local: true, scope },
  );
});

it('closes the card on Deny without approving', async () => {
  const { approveManagedDevServer, result } = await ask(plainServer());
  await fireEvent.press(screen.getByRole('button', { name: 'Deny' }));
  await expect(result).resolves.toBeNull();
  expect(approveManagedDevServer).not.toHaveBeenCalled();
});

it('keeps Cancel and Allow against a Server without these answers', async () => {
  const { allowOnce: _older, ...older } = plainServer();
  await ask(older);
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
});

// Allow once is signed for its five minutes, the session for the usual 12 hours.
it.each([
  ['Allow once', 'once', true],
  ['Allow for this session', 'session', false],
] as const)('signs %s with Face ID on the protected card', async (label, scope, once) => {
  const { approveManagedDevServer } = await ask(signedServer());
  await act(async () => undefined);
  expect(answers()).toHaveLength(3);
  expect(screen.getByText('Both answers to allow ask for Face ID.')).toBeTruthy();
  expect(
    screen.getByText('Then STRIPE_SECRET_KEY stops working in the running server'),
  ).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: label }));
  await act(async () => undefined);
  expect(sign).toHaveBeenCalledWith(
    { client: true },
    'shop',
    protectedCard,
    expect.objectContaining({ kind: 'dev-server', ...(once ? { once: true } : {}) }),
  );
  if (!once) expect(sign.mock.calls[0]![3]).not.toHaveProperty('once');
  expect(approveManagedDevServer).toHaveBeenCalledWith(
    'session-1',
    'shop-preview',
    managedServerApproval(signedServer()),
    { local: true, deviceApproval: signature, scope },
  );
});
