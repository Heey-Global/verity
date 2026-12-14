// ADR 0038: protection is switched with Face ID, and a protected value is replaced only
// with a signature for exactly the encrypted value the app sends.
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => ({ createVerityClient: jest.fn(() => ({ client: true })) }));
jest.mock('../lib/approvalDevices', () => ({
  secretSigningReadiness: jest.fn(),
  signWithThisDevice: jest.fn(),
  enrollFirstApprovalDevice: jest.fn(),
}));
jest.mock('../lib/serverProfile', () => ({ getServerProfile: () => ({ serverId: 'server-1' }) }));
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import type { SafeSecretProtection, VerityClient } from '@verity/mobile';

import { SecretProtection } from '../components/settings/SecretProtection';
import { useConfirm } from '../components/ui';
import { secretSigningReadiness, signWithThisDevice } from '../lib/approvalDevices';

const readiness = jest.mocked(secretSigningReadiness);
const sign = jest.mocked(signWithThisDevice);
const signature = { statement: { approvalId: 'signed' }, signature: 'sig' } as never;
const context = {
  safe: 'a'.repeat(64),
  signerKeyId: 'c'.repeat(64),
  now: Date.parse('2026-12-12T10:00:00Z'),
  random: (bytes: number) => new Uint8Array(bytes).fill(7),
};
const current = { version: 2, valueSha256: 'e'.repeat(64) };

function Page({ client }: { client: VerityClient }) {
  const [confirm, sheet] = useConfirm();
  return (
    <>
      <SecretProtection
        client={client}
        projectId="shop"
        secret={{ id: 'secret-1', name: 'ATTENDEE_API_KEY', version: 2 }}
        confirm={confirm}
        onProtection={jest.fn()}
        onError={jest.fn()}
      />
      {sheet}
    </>
  );
}

function fakeClient(state: SafeSecretProtection) {
  const set = jest.fn(async (): Promise<SafeSecretProtection> => ({
    protection: 'device',
    revision: 'AAECAwQFBgcICQoLDA0ODw',
    current,
  }));
  const client = {
    safeSecrets: { protection: { get: jest.fn(async () => state), set } },
  } as unknown as VerityClient;
  return { client, set };
}

beforeEach(() => {
  jest.clearAllMocks();
  sign.mockImplementation(async (_client, _project, build) => {
    build(context);
    return signature;
  });
});

it('protects a secret after the confirmation, signed for the value the Safe holds', async () => {
  readiness.mockResolvedValue({ state: 'ready' });
  const { client, set } = fakeClient({ protection: 'none', current });
  await render(<Page client={client} />);
  await act(async () => undefined);
  await fireEvent(screen.getByRole('switch'), 'valueChange', true);
  expect(screen.getByText('Protect ATTENDEE_API_KEY?')).toBeTruthy();
  expect(sign).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Protect' }));
  await act(async () => undefined);
  const statement = (sign.mock.calls[0]![2] as (c: typeof context) => unknown)(context);
  expect(statement).toMatchObject({
    kind: 'protection',
    projectId: 'shop',
    secretId: 'secret-1',
    protection: 'device',
    current,
  });
  expect(set).toHaveBeenCalledWith('shop', 'secret-1', signature);
  expect(await screen.findByText('On · the Safe checks the signature')).toBeTruthy();
});

it('names the activation it ends when protection is removed', async () => {
  readiness.mockResolvedValue({ state: 'ready' });
  const { client } = fakeClient({
    protection: 'device',
    revision: 'AAECAwQFBgcICQoLDA0ODw',
    current,
  });
  await render(<Page client={client} />);
  await act(async () => undefined);
  await fireEvent(screen.getByRole('switch'), 'valueChange', false);
  await fireEvent.press(screen.getByRole('button', { name: 'Remove' }));
  await act(async () => undefined);
  const statement = (sign.mock.calls[0]![2] as (c: typeof context) => unknown)(context);
  expect(statement).toMatchObject({
    protection: 'none',
    revision: 'AAECAwQFBgcICQoLDA0ODw',
  });
});

it('leaves the switch to the app where this device cannot sign', async () => {
  readiness.mockResolvedValue({ state: 'unavailable', message: 'Not in a browser.' });
  const { client } = fakeClient({ protection: 'none', current });
  await render(<Page client={client} />);
  await act(async () => undefined);
  expect(screen.getByText(/in the Verity app on a device that approves secrets/u)).toBeTruthy();
  expect(screen.getByRole('switch').props.accessibilityState).toMatchObject({ disabled: true });
});
