// Settings › Secret approvals: the person's devices, removing one, adding this device by
// comparing digits, and confirming another device's request.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import type { DevicePairing, RegisteredApprovalDevice, VerityClient } from '@verity/mobile';

import { mockCreateVerityClient, resetSettingsHarness } from './support/settingsHarness';

jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());
jest.mock('expo-local-authentication', () => ({
  AuthenticationType: { FINGERPRINT: 1, FACIAL_RECOGNITION: 2 },
  supportedAuthenticationTypesAsync: async () => [2],
}));
jest.mock('../lib/deviceLabel', () => ({ deviceLabel: () => 'iPhone' }));
const mockLoad = jest.fn();
const mockRemove = jest.fn();
const mockConfirm = jest.fn();
jest.mock('../lib/approvalDevices', () => ({
  loadApprovalDevices: (...args: unknown[]) => mockLoad(...args),
  removeApprovalDevice: (...args: unknown[]) => mockRemove(...args),
  confirmPairing: (...args: unknown[]) => mockConfirm(...args),
}));
jest.mock('../lib/approvalSigner', () => ({
  approvalSignerAvailability: async () => ({ available: true }),
}));
const mockAdd = jest.fn();
const mockCompare = jest.fn();
jest.mock('../lib/approvalDevicePairingFlow', () => ({
  ...jest.requireActual('../lib/approvalDevicePairingFlow'),
  addThisDevice: (...args: unknown[]) => mockAdd(...args),
  answerAndCompare: (...args: unknown[]) => mockCompare(...args),
}));

import SecretApprovalsScreen from '../app/settings/secret-approvals';

const device = (name: string, personId = 'holger'): RegisteredApprovalDevice => ({
  keyId: name.padEnd(64, '0'),
  publicKey: 'pk',
  label: name,
  personId,
  addedAt: '2026-12-11T10:00:00Z',
  addedBy: { kind: 'first-use' },
});
const iphone = device('iPhone');
const ipad = device('iPad');
const annasPhone = device('Anna iPhone', 'anna');

const request: DevicePairing = {
  id: 'p1',
  state: 'waiting',
  personId: 'holger',
  label: 'iPad',
  commitment: 'c'.repeat(64),
  expiresAt: '2026-12-12T10:05:00Z',
};

function setup(
  state: { devices: RegisteredApprovalDevice[]; thisDevice?: RegisteredApprovalDevice },
  pending: DevicePairing[] = [],
) {
  const list = jest.fn(async () => pending);
  const cancel = jest.fn(async () => undefined);
  const client = {
    listProjects: async () => [{ id: 'shop' }],
    safeSecrets: { approvalDevices: { pairings: { list, cancel } } },
  } as unknown as VerityClient;
  mockCreateVerityClient.mockReturnValue(client);
  mockLoad.mockResolvedValue({ safe: 's', personId: 'holger', ...state });
  return { client, list, cancel };
}

beforeEach(() => {
  resetSettingsHarness();
  jest.clearAllMocks();
});

describe('Secret approvals', () => {
  it("lists only the person's own devices, this one marked, the others removable", async () => {
    setup({ devices: [ipad, annasPhone, iphone], thisDevice: iphone });
    await render(<SecretApprovalsScreen />);
    expect(await screen.findByText('This device')).toBeTruthy();
    expect(screen.getByText('iPad')).toBeTruthy();
    expect(screen.queryByText('Anna iPhone')).toBeNull();
    expect(screen.getAllByText('Remove')).toHaveLength(1);
    expect(screen.getByText(/The last device cannot be removed/u)).toBeTruthy();
  });

  it('removes a device only after the confirmation, then reads the registry again', async () => {
    setup({ devices: [iphone, ipad], thisDevice: iphone });
    mockRemove.mockResolvedValue(undefined);
    await render(<SecretApprovalsScreen />);
    await fireEvent.press(await screen.findByText('Remove'));
    expect(screen.getByText('Remove iPad?')).toBeTruthy();
    expect(mockRemove).not.toHaveBeenCalled();
    const [, confirm] = screen.getAllByText('Remove');
    await act(async () => fireEvent.press(confirm!));
    expect(mockRemove).toHaveBeenCalledWith(expect.anything(), 'shop', ipad.keyId);
    await waitFor(() => expect(mockLoad).toHaveBeenCalledTimes(2));
  });

  // The Safe refuses the last one too; the screen does not offer it.
  it('offers no removal while one device approves, and suggests a second', async () => {
    setup({ devices: [iphone], thisDevice: iphone });
    await render(<SecretApprovalsScreen />);
    expect(await screen.findByText(/Only this iPhone approves/u)).toBeTruthy();
    expect(screen.queryByText('Remove')).toBeNull();
  });

  it('adds this device: digits while waiting, then set up', async () => {
    setup({ devices: [ipad] });
    let finish: (device: RegisteredApprovalDevice) => void = () => undefined;
    mockAdd.mockImplementation(
      (_client, _project, steps: { waiting(): void; digits(d: string): void }) => {
        steps.waiting();
        steps.digits('482913');
        return new Promise((resolve) => (finish = resolve));
      },
    );
    await render(<SecretApprovalsScreen />);
    expect(await screen.findByText(/You confirm it on iPad/u)).toBeTruthy();
    await fireEvent.press(screen.getByText('Add this iPhone'));
    expect(await screen.findByText('Confirm this iPhone on your iPad')).toBeTruthy();
    expect(screen.getByText('482 913')).toBeTruthy();
    await act(async () => finish(iphone));
    expect(await screen.findByText('This iPhone approves secrets')).toBeTruthy();
  });

  it('offers new numbers once the old ones expired', async () => {
    setup({ devices: [ipad] });
    mockAdd.mockResolvedValue('expired');
    await render(<SecretApprovalsScreen />);
    await fireEvent.press(await screen.findByText('Add this iPhone'));
    await fireEvent.press(await screen.findByText('Show new numbers'));
    await waitFor(() => expect(mockAdd).toHaveBeenCalledTimes(2));
  });

  it('has nothing to add with when no device approves yet', async () => {
    setup({ devices: [] });
    await render(<SecretApprovalsScreen />);
    expect(await screen.findByText(/No device approves secrets yet/u)).toBeTruthy();
    expect(screen.queryByText('Add this iPhone')).toBeNull();
  });

  it('confirms a waiting request only after the digits are shown', async () => {
    setup({ devices: [iphone], thisDevice: iphone }, [request]);
    let compare: (value: unknown) => void = () => undefined;
    mockCompare.mockReturnValue(new Promise((resolve) => (compare = resolve)));
    mockConfirm.mockResolvedValue(undefined);
    await render(<SecretApprovalsScreen />);
    expect(await screen.findByText('Let iPad approve secrets?')).toBeTruthy();
    await fireEvent.press(screen.getByText('Confirm with Face ID'));
    expect(mockConfirm).not.toHaveBeenCalled();
    const comparison = { answer: { pairingId: 'p1' }, pairing: request, digits: '482913' };
    await act(async () => compare(comparison));
    expect(screen.getByText('482 913')).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByText('Confirm with Face ID')));
    expect(mockConfirm).toHaveBeenCalledWith(
      expect.anything(),
      'shop',
      comparison.answer,
      comparison.pairing,
      expect.any(Function),
    );
  });

  it('denies a request by withdrawing it', async () => {
    const { cancel } = setup({ devices: [iphone], thisDevice: iphone }, [request]);
    mockCompare.mockImplementation((...args: unknown[]) => {
      (args[4] as () => void)();
      return new Promise(() => undefined);
    });
    await render(<SecretApprovalsScreen />);
    await fireEvent.press(await screen.findByText('Deny'));
    await waitFor(() => expect(screen.queryByText('Let iPad approve secrets?')).toBeNull());
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(cancel).toHaveBeenCalledWith('p1');
  });

  // Withdrawing it there would end the request another device is confirming.
  it('only closes when another device answered first', async () => {
    const { cancel } = setup({ devices: [iphone, ipad], thisDevice: iphone }, [request]);
    mockCompare.mockRejectedValue(new Error('Another device already answered this request.'));
    await render(<SecretApprovalsScreen />);
    expect(await screen.findByText('Another device already answered this request.')).toBeTruthy();
    expect(screen.queryByText('Deny')).toBeNull();
    await fireEvent.press(screen.getAllByText('Close').at(-1)!);
    expect(cancel).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('Let iPad approve secrets?')).toBeNull());
  });

  // Before its answer another device may still take the request up; after it, nobody
  // else can, and the new device should hear at once rather than wait five minutes.
  it('withdraws the request on dismissal only once this device answered it', async () => {
    const { cancel } = setup({ devices: [iphone], thisDevice: iphone }, [request]);
    let answered: () => void = () => undefined;
    mockCompare.mockImplementation((...args: unknown[]) => {
      answered = args[4] as () => void;
      return new Promise(() => undefined);
    });
    const view = await render(<SecretApprovalsScreen />);
    await screen.findByText('Let iPad approve secrets?');
    await fireEvent.press(screen.getAllByLabelText('Close').at(0)!);
    expect(cancel).not.toHaveBeenCalled();
    // The answer lands after the sheet closed: released then.
    await act(async () => answered());
    expect(cancel).toHaveBeenCalledWith('p1');
    await view.unmount();
  });

  it('withdraws an answered request when the screen is left', async () => {
    const { cancel } = setup({ devices: [iphone], thisDevice: iphone }, [request]);
    mockCompare.mockImplementation((...args: unknown[]) => {
      (args[4] as () => void)();
      return new Promise(() => undefined);
    });
    const view = await render(<SecretApprovalsScreen />);
    await screen.findByText('Let iPad approve secrets?');
    expect(cancel).not.toHaveBeenCalled();
    await view.unmount();
    expect(cancel).toHaveBeenCalledWith('p1');
  });

  it('keeps a confirmed request for the new device', async () => {
    const { cancel } = setup({ devices: [iphone], thisDevice: iphone }, [request]);
    const comparison = { answer: { pairingId: 'p1' }, pairing: request, digits: '482913' };
    mockCompare.mockImplementation(async (...args: unknown[]) => {
      (args[4] as () => void)();
      return comparison;
    });
    mockConfirm.mockResolvedValue(undefined);
    const view = await render(<SecretApprovalsScreen />);
    await act(async () => fireEvent.press(await screen.findByText('Confirm with Face ID')));
    await waitFor(() => expect(screen.queryByText('Let iPad approve secrets?')).toBeNull());
    await view.unmount();
    expect(cancel).not.toHaveBeenCalled();
  });

  // Answering claims a request for good; this device does not do that for another
  // account just because the screen happens to be open.
  it("takes up another account's request only on a tap", async () => {
    setup({ devices: [iphone], thisDevice: iphone }, [{ ...request, personId: 'anna' }]);
    mockCompare.mockReturnValue(new Promise(() => undefined));
    await render(<SecretApprovalsScreen />);
    expect(
      await screen.findByText(/Requested for another account on this server: anna/u),
    ).toBeTruthy();
    expect(mockCompare).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Show numbers'));
    expect(mockCompare).toHaveBeenCalledTimes(1);
  });

  // Its approval may already be with the relay for the new device to pick up.
  it('keeps a request whose confirmation is under way when the screen is left', async () => {
    const { cancel } = setup({ devices: [iphone], thisDevice: iphone }, [request]);
    const comparison = { answer: { pairingId: 'p1' }, pairing: request, digits: '482913' };
    mockCompare.mockImplementation(async (...args: unknown[]) => {
      (args[4] as () => void)();
      return comparison;
    });
    mockConfirm.mockReturnValue(new Promise(() => undefined));
    const view = await render(<SecretApprovalsScreen />);
    await act(async () => fireEvent.press(await screen.findByText('Confirm with Face ID')));
    expect(mockConfirm).toHaveBeenCalled();
    await view.unmount();
    expect(cancel).not.toHaveBeenCalled();
  });

  // Such a request reaches this device only while that account has no device; one that
  // claims otherwise is not offered for confirming here.
  it('ignores a request for another account that already has a device', async () => {
    const { list } = setup({ devices: [iphone, annasPhone], thisDevice: iphone }, [
      { ...request, personId: 'anna' },
    ]);
    await render(<SecretApprovalsScreen />);
    await waitFor(() => expect(list).toHaveBeenCalled());
    await act(async () => undefined);
    expect(screen.queryByText('Let iPad approve secrets?')).toBeNull();
  });

  // Until this device's answer is in, another device may be confirming the request.
  it('denies by closing only, until the request is this device’s', async () => {
    const { cancel } = setup({ devices: [iphone], thisDevice: iphone }, [request]);
    mockCompare.mockReturnValue(new Promise(() => undefined));
    await render(<SecretApprovalsScreen />);
    await fireEvent.press(await screen.findByText('Deny'));
    expect(cancel).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByText('Let iPad approve secrets?')).toBeNull());
  });

  // The approval may be with the relay already; a second signature is no retry.
  it('does not sign again after a confirmation whose reply was lost', async () => {
    setup({ devices: [iphone], thisDevice: iphone }, [request]);
    const comparison = { answer: { pairingId: 'p1' }, pairing: request, digits: '482913' };
    mockCompare.mockImplementation(async (...args: unknown[]) => {
      (args[4] as () => void)();
      return comparison;
    });
    mockConfirm.mockImplementation(async (...args: unknown[]) => {
      (args[4] as () => void)();
      throw new TypeError('Network request failed');
    });
    await render(<SecretApprovalsScreen />);
    await act(async () => fireEvent.press(await screen.findByText('Confirm with Face ID')));
    expect(await screen.findByText('Network request failed')).toBeTruthy();
    await fireEvent.press(screen.getByText('Confirm with Face ID'));
    expect(mockConfirm).toHaveBeenCalledTimes(1);
  });

  // Nothing was sent: the person can try again, and closing frees the request.
  it('lets a cancelled biometric check be retried and withdrawn', async () => {
    const { cancel } = setup({ devices: [iphone], thisDevice: iphone }, [request]);
    const comparison = { answer: { pairingId: 'p1' }, pairing: request, digits: '482913' };
    mockCompare.mockImplementation(async (...args: unknown[]) => {
      (args[4] as () => void)();
      return comparison;
    });
    mockConfirm.mockRejectedValueOnce(new Error('Authentication was cancelled.'));
    const view = await render(<SecretApprovalsScreen />);
    await act(async () => fireEvent.press(await screen.findByText('Confirm with Face ID')));
    expect(await screen.findByText('Authentication was cancelled.')).toBeTruthy();
    mockConfirm.mockReturnValue(new Promise(() => undefined));
    await act(async () => fireEvent.press(screen.getByText('Confirm with Face ID')));
    expect(mockConfirm).toHaveBeenCalledTimes(2);
    mockConfirm.mockClear();
    await view.unmount();
    // The second attempt is under way, so its request stays for the new device.
    expect(cancel).not.toHaveBeenCalled();
  });

  it('withdraws the request when the sheet closes after a cancelled biometric check', async () => {
    const { cancel } = setup({ devices: [iphone], thisDevice: iphone }, [request]);
    const comparison = { answer: { pairingId: 'p1' }, pairing: request, digits: '482913' };
    mockCompare.mockImplementation(async (...args: unknown[]) => {
      (args[4] as () => void)();
      return comparison;
    });
    mockConfirm.mockRejectedValue(new Error('Authentication was cancelled.'));
    await render(<SecretApprovalsScreen />);
    await act(async () => fireEvent.press(await screen.findByText('Confirm with Face ID')));
    await screen.findByText('Authentication was cancelled.');
    await fireEvent.press(screen.getByText('Deny'));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith('p1'));
  });

  it('tries the registration again without new numbers once the other device approved', async () => {
    setup({ devices: [ipad] });
    mockAdd.mockImplementation(
      async (_client, _project, steps: { retryFinish(error: unknown): Promise<boolean> }) =>
        (await steps.retryFinish(new Error('Authentication was cancelled.'))) ? iphone : 'expired',
    );
    await render(<SecretApprovalsScreen />);
    await fireEvent.press(await screen.findByText('Add this iPhone'));
    expect(await screen.findByText('Authentication was cancelled.')).toBeTruthy();
    await act(async () => fireEvent.press(screen.getByText('Try again')));
    expect(await screen.findByText('This iPhone approves secrets')).toBeTruthy();
    expect(mockAdd).toHaveBeenCalledTimes(1);
  });

  // A sent approval whose reply could not be read may well be with the relay.
  it('keeps a sent approval whatever went wrong after sending', async () => {
    const { cancel } = setup({ devices: [iphone], thisDevice: iphone }, [request]);
    const comparison = { answer: { pairingId: 'p1' }, pairing: request, digits: '482913' };
    mockCompare.mockImplementation(async (...args: unknown[]) => {
      (args[4] as () => void)();
      return comparison;
    });
    mockConfirm.mockImplementation(async (...args: unknown[]) => {
      (args[4] as () => void)();
      throw new Error('Unexpected reply.');
    });
    const view = await render(<SecretApprovalsScreen />);
    await act(async () => fireEvent.press(await screen.findByText('Confirm with Face ID')));
    expect(await screen.findByText('Unexpected reply.')).toBeTruthy();
    await fireEvent.press(screen.getByText('Confirm with Face ID'));
    expect(mockConfirm).toHaveBeenCalledTimes(1);
    await view.unmount();
    expect(cancel).not.toHaveBeenCalled();
  });
});
