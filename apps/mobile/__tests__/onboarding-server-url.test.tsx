import type { OnboardingStatus } from '@verity/mobile';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

const mockReplace = jest.fn<void, [string]>();
const mockBack = jest.fn<void, []>();
let mockParams: Record<string, string> = {};
jest.mock('expo-router', () => ({
  router: { replace: (href: string) => mockReplace(href), back: () => mockBack() },
  useLocalSearchParams: () => mockParams,
  useSegments: () => [] as string[],
  Stack: Object.assign(() => null, { Screen: () => null }),
}));

const mockCopy = jest.fn<Promise<void>, [string]>();
const mockPaste = jest.fn<Promise<string>, []>();
jest.mock('expo-clipboard', () => ({
  setStringAsync: (value: string) => mockCopy(value),
  getStringAsync: () => mockPaste(),
}));

let scan: ((event: { data: string }) => void) | undefined;
const mockRequestPermission = jest.fn();
jest.mock('expo-camera', () => {
  const { View } = jest.requireActual('react-native');
  return {
    CameraView: (props: { onBarcodeScanned: (event: { data: string }) => void }) => {
      scan = props.onBarcodeScanned;
      return <View testID="camera" />;
    },
    useCameraPermissions: () => [{ granted: true }, mockRequestPermission],
  };
});

const mockGetAuthToken = jest.fn<string | null, [string | null]>();
jest.mock('../lib/authToken', () => ({
  getAuthToken: (baseUrl: string | null) => mockGetAuthToken(baseUrl),
}));
const mockGetVerityBaseUrl = jest.fn<string | null, []>();
jest.mock('../lib/client', () => ({ getVerityBaseUrl: () => mockGetVerityBaseUrl() }));

const mockEstablishPairing = jest.fn();
const mockVerifyEndpoint = jest.fn();
jest.mock('../lib/pairingSession', () => ({
  establishPairing: (...args: unknown[]) => mockEstablishPairing(...args),
  verifyAndSaveDirectEndpoint: (...args: unknown[]) => mockVerifyEndpoint(...args),
}));
const mockParsePairingUri = jest.fn();
jest.mock('../lib/pairing', () => ({
  parsePairingUri: (value: string) => mockParsePairingUri(value),
}));

import OnboardingServerUrl from '../app/onboarding/server-url';

function status(overrides: Partial<OnboardingStatus> = {}): OnboardingStatus {
  return {
    sealed: true,
    masterPasswordSet: false,
    githubAppConfigured: false,
    signingKeyConfigured: false,
    hasProject: false,
    dopplerConfigured: false,
    claudeConfigured: false,
    codexConfigured: false,
    complete: false,
    nextStep: 'master-password',
    ...overrides,
  };
}

beforeEach(() => {
  mockReplace.mockReset();
  mockBack.mockReset();
  mockCopy.mockReset().mockResolvedValue(undefined);
  mockPaste.mockReset().mockResolvedValue('');
  mockRequestPermission.mockReset();
  mockEstablishPairing.mockReset();
  mockVerifyEndpoint.mockReset();
  mockParsePairingUri.mockReset().mockReturnValue({
    serverId: 'server-1',
    kind: 'installer',
    suggestedUrl: 'https://verity.example.test:8082',
    identityKey: 'identity',
    tlsPin: 'pin',
    pairingCode: 'pairing-code',
    expiresAt: '2099-01-01T00:00:00.000Z',
  });
  mockGetAuthToken.mockReset().mockReturnValue(null);
  mockGetVerityBaseUrl.mockReset().mockReturnValue(null);
  mockParams = {};
  scan = undefined;
});

describe('onboarding connection entry', () => {
  it('offers scanning and pasting on recovery with an existing server address', async () => {
    mockGetVerityBaseUrl.mockReturnValue('https://verity.example.test:8082');
    await render(<OnboardingServerUrl />);
    expect(screen.getByLabelText('Scan QR code')).toBeOnTheScreen();
    expect(screen.getByLabelText('Paste pairing code')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Scan QR code'));
    expect(screen.getByTestId('camera')).toBeOnTheScreen();
  });

  it('welcomes first-run users with installer guidance and no manual address field', async () => {
    await render(<OnboardingServerUrl />);
    expect(screen.getByText('Secure pairing')).toBeOnTheScreen();
    expect(screen.getByText('Install Verity on your server')).toBeOnTheScreen();
    expect(screen.getByText('Pair this device')).toBeOnTheScreen();
    expect(screen.getAllByText(/^Step [12]$/)).toHaveLength(2);
    expect(screen.getByText(/curl -fsSL https:\/\/verity\.build\/install\.sh/)).toBeOnTheScreen();
    // The installer accepts amd64 and arm64 hosts; the screen must not turn
    // ARM users away with a stale architecture restriction.
    expect(screen.queryByText(/x86|amd64|arm64/i)).toBeNull();
    expect(screen.getByLabelText('Scan QR code')).toBeOnTheScreen();
    expect(screen.queryByLabelText('Server address')).toBeNull();
    expect(screen.queryByLabelText('Test connection')).toBeNull();
  });

  it('copies the canonical installer command', async () => {
    await render(<OnboardingServerUrl />);
    await fireEvent.press(screen.getByLabelText('Copy install command'));
    await waitFor(() =>
      expect(mockCopy).toHaveBeenCalledWith('curl -fsSL https://verity.build/install.sh | bash'),
    );
    expect(await screen.findByText('Copied')).toBeOnTheScreen();
  });

  it('opens the scanner and pairs immediately after a valid scan', async () => {
    mockEstablishPairing.mockResolvedValue(status());
    await render(<OnboardingServerUrl />);
    await fireEvent.press(screen.getByLabelText('Scan QR code'));
    expect(await screen.findByTestId('camera')).toBeOnTheScreen();
    await act(() => {
      scan?.({ data: 'verity-pair://payload' });
      scan?.({ data: 'verity-pair://payload' });
    });
    await waitFor(() =>
      expect(mockEstablishPairing).toHaveBeenCalledWith(
        expect.objectContaining({ serverId: 'server-1' }),
        'https://verity.example.test:8082',
      ),
    );
    expect(mockEstablishPairing).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith('/onboarding/master-password');
  });

  it('offers to secure a device paired into an already-configured server', async () => {
    // Device pairing mints a bearer without the master-password step, which is the
    // only other place this app offers the Face ID opt-in. Skipping the offer here
    // leaves the paired device with no biometric credential, so its next cold start
    // can only show the password form — and the server rejects that password for
    // want of a proven device.
    mockParsePairingUri.mockReturnValue({
      serverId: 'server-1',
      kind: 'device',
      suggestedUrl: 'https://verity.example.test:8082',
      identityKey: 'identity',
      tlsPin: 'pin',
      pairingCode: 'pairing-code',
      expiresAt: '2099-01-01T00:00:00.000Z',
    });
    mockEstablishPairing.mockResolvedValue(
      status({
        sealed: false,
        masterPasswordSet: true,
        githubAppConfigured: true,
        signingKeyConfigured: true,
        hasProject: true,
        complete: true,
        claudeConfigured: true,
        nextStep: null,
      }),
    );
    mockGetAuthToken.mockReturnValue('enrolled-token');
    await render(<OnboardingServerUrl />);
    await fireEvent.press(screen.getByLabelText('Scan QR code'));
    await screen.findByTestId('camera');
    await act(() => scan?.({ data: 'verity-pair://device' }));

    await waitFor(() =>
      expect(mockReplace).toHaveBeenCalledWith(
        `/secure-device?returnTo=${encodeURIComponent('/')}`,
      ),
    );
  });

  it.each([
    [
      'UnexpectedException: The request timed out. (at ExpoModulesCore/ConcurrentFunctionDefinition.swift:90)',
      /Could not reach the server address in this pairing code/,
    ],
    [
      'UnexpectedException: A TLS error caused the secure connection to fail. (at ExpoModulesCore/ConcurrentFunctionDefinition.swift:90)',
      /Could not establish a secure connection to this server/i,
    ],
  ])('turns a native pairing failure into actionable guidance', async (failure, guidance) => {
    mockEstablishPairing.mockRejectedValue(new Error(failure));
    await render(<OnboardingServerUrl />);
    await fireEvent.press(screen.getByLabelText('Scan QR code'));
    await screen.findByTestId('camera');
    await act(() => scan?.({ data: 'verity-pair://payload' }));

    expect(await screen.findByText(guidance)).toBeOnTheScreen();
    expect(screen.queryByText(/ExpoModulesCore/)).toBeNull();
    expect(screen.getByLabelText('Scan QR code')).toBeEnabled();
  });

  it('preserves the categorized native pinned TLS failure', async () => {
    mockEstablishPairing.mockRejectedValue(
      new Error(
        'GenericException: Pinned TLS verification failed [TRUST_EVALUATION_FAILED:CSSMERR_TP_INVALID_CERTIFICATE].',
      ),
    );
    await render(<OnboardingServerUrl />);
    await fireEvent.press(screen.getByLabelText('Scan QR code'));
    await screen.findByTestId('camera');
    await act(() => scan?.({ data: 'verity-pair://payload' }));

    expect(
      await screen.findByText(
        /TLS diagnostic: TRUST_EVALUATION_FAILED:CSSMERR_TP_INVALID_CERTIFICATE/,
      ),
    ).toBeOnTheScreen();
  });

  it('preserves a sanitized generic Apple TLS diagnostic', async () => {
    const failure = new Error(
      'A TLS error caused the secure connection to fail for https://verity.example/pair/identity?challenge=secret accessToken=topsecret raw pairing-code identity {"pairingCode":"pairing-secret\\\"suffix","clientSecret":"json-secret","refresh_token":"refresh-secret","Authorization":"Bearer auth-secret"}. (at ExpoModulesCore/ConcurrentFunctionDefinition.swift:90)',
    ) as Error & { code: string };
    failure.code = 'ERR_NETWORK_REQUEST_FAILED';
    Object.assign(failure, {
      nativeStackIOS: [
        'request@/Users/alice/project/Transport.swift:90 Authorization: Bearer abc123',
      ],
    });
    mockEstablishPairing.mockRejectedValue(failure);
    await render(<OnboardingServerUrl />);
    await fireEvent.press(screen.getByLabelText('Scan QR code'));
    await screen.findByTestId('camera');
    await act(() => scan?.({ data: 'verity-pair://payload' }));

    expect(await screen.findByText(/Open technical details below/)).toBeOnTheScreen();
    expect(screen.queryByText(/ERR_NETWORK_REQUEST_FAILED/)).toBeNull();
    await fireEvent.press(screen.getByLabelText('Toggle technical pairing details'));
    expect(screen.getByText(/ERR_NETWORK_REQUEST_FAILED/)).toBeOnTheScreen();
    expect(screen.getByText(/https:\/\/verity\.example\/\[path redacted\]/)).toBeOnTheScreen();
    expect(screen.getByText(/Authorization: \[redacted\]/)).toBeOnTheScreen();
    expect(screen.getByText(/\/\[path redacted\]/)).toBeOnTheScreen();
    expect(
      screen.queryByText(
        /challenge=secret|topsecret|pairing-code|identity|pairing-secret|suffix|json-secret|refresh-secret|auth-secret|abc123|Users\/alice|ExpoModulesCore/,
      ),
    ).toBeNull();
  });

  it('keeps technical details available for an empty native rejection', async () => {
    mockEstablishPairing.mockRejectedValue(undefined);
    await render(<OnboardingServerUrl />);
    await fireEvent.press(screen.getByLabelText('Scan QR code'));
    await screen.findByTestId('camera');
    await act(() => scan?.({ data: 'verity-pair://payload' }));

    expect(await screen.findByText('Could not pair with this server.')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Toggle technical pairing details'));
    expect(screen.getByText(/"errorName": "undefined"/)).toBeOnTheScreen();
  });

  it('pairs immediately from a pasted installer pairing code', async () => {
    mockPaste.mockResolvedValue('verity://pair?payload=installer');
    mockEstablishPairing.mockResolvedValue(status());
    await render(<OnboardingServerUrl />);

    await fireEvent.press(screen.getByLabelText('Paste pairing code'));

    await waitFor(() =>
      expect(mockParsePairingUri).toHaveBeenCalledWith('verity://pair?payload=installer'),
    );
    expect(mockEstablishPairing).toHaveBeenCalledWith(
      expect.objectContaining({ serverId: 'server-1' }),
      'https://verity.example.test:8082',
    );
    expect(mockReplace).toHaveBeenCalledWith('/onboarding/master-password');
  });

  it('reports an invalid pasted pairing code without connecting', async () => {
    mockPaste.mockResolvedValue('not-a-pairing-code');
    mockParsePairingUri.mockImplementationOnce(() => {
      throw new Error('This is not a Verity pairing code.');
    });
    await render(<OnboardingServerUrl />);

    await fireEvent.press(screen.getByLabelText('Paste pairing code'));

    expect(await screen.findByText('This is not a Verity pairing code.')).toBeOnTheScreen();
    expect(mockEstablishPairing).not.toHaveBeenCalled();
  });

  it('reports a clipboard read failure without connecting', async () => {
    mockPaste.mockRejectedValue(new Error('Clipboard is unavailable.'));
    await render(<OnboardingServerUrl />);

    await fireEvent.press(screen.getByLabelText('Paste pairing code'));

    expect(await screen.findByText('Clipboard is unavailable.')).toBeOnTheScreen();
    expect(mockEstablishPairing).not.toHaveBeenCalled();
  });

  it('keeps manual address recovery for an already-paired server', async () => {
    mockParams = { reconfigure: '1' };
    mockGetVerityBaseUrl.mockReturnValue('https://old.example.test:8082');
    mockVerifyEndpoint.mockResolvedValue(status({ complete: true }));
    await render(<OnboardingServerUrl />);
    await fireEvent.changeText(
      screen.getByLabelText('Server address'),
      'https://new.example.test:8082',
    );
    await fireEvent.press(screen.getByLabelText('Test connection'));
    await waitFor(() =>
      expect(mockVerifyEndpoint).toHaveBeenCalledWith('https://new.example.test:8082'),
    );
    expect(mockReplace).toHaveBeenCalledWith('/');
  });

  it('opens the app when an older server only considers the missing project incomplete', async () => {
    mockParams = { reconfigure: '1' };
    mockVerifyEndpoint.mockResolvedValue(
      status({
        masterPasswordSet: true,
        githubAppConfigured: true,
        signingKeyConfigured: true,
        hasProject: false,
        complete: false,
        nextStep: 'first-project',
      }),
    );
    await render(<OnboardingServerUrl />);
    await fireEvent.changeText(
      screen.getByLabelText('Server address'),
      'https://verity.example.test',
    );
    await fireEvent.press(screen.getByLabelText('Test connection'));

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/'));
  });
});
