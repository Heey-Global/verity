const mockLiveRefresh = new Set<() => void>();
jest.mock('../lib/liveConnection', () => ({
  subscribeLiveRefresh: (_client: unknown, refresh: () => void) => {
    mockLiveRefresh.add(refresh);
    return () => mockLiveRefresh.delete(refresh);
  },
}));
afterEach(() => mockLiveRefresh.clear());

// Smoke tests for the onboarding wizard SHELL (#320, PR 1). Two concerns:
//   1. A step screen renders its "Step N of M" progress + placeholder note and the
//      accessible Back/Next controls navigate (via router.replace) to the right
//      route. The step ordering itself is unit-tested in packages/mobile (vitest);
//      here we only assert the screen wires it into the RN tree + controls.
//   2. The first-run gate computes the correct redirect target for an incomplete
//      status, skips the redirect when already in the wizard, and FAILS OPEN (no
//      redirect, resolves) when the status fetch throws.
//
// `expo-router` is mocked so router.replace + useSegments are observable and no
// real navigator is needed. `../lib/client` is mocked so the gate's client is an
// in-memory fake we control per test.
import { VerityApiError } from '@verity/mobile';
import type { VerityClient, OnboardingStatus } from '@verity/mobile';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('expo-application', () => ({ nativeApplicationVersion: '1.30.0' }));

const mockReplace = jest.fn<void, [string]>();
const mockPush = jest.fn<void, [string]>();
const mockBack = jest.fn<void, []>();
const mockCanGoBack = jest.fn<boolean, []>(() => false);
let mockSegments: string[] = [];
let mockPathname = '/';
let mockSearchParams: Record<string, string | string[]> = {};
let mockDemoMode = false;
const mockEnterDemoMode = jest.fn<Promise<void>, []>();
jest.mock('../lib/demoMode', () => ({
  isDemoMode: () => mockDemoMode,
  enterDemoMode: () => mockEnterDemoMode(),
}));

jest.mock('expo-router', () => ({
  router: {
    replace: (href: string) => mockReplace(href),
    push: (href: string) => mockPush(href),
    back: () => mockBack(),
    canGoBack: () => mockCanGoBack(),
  },
  useSegments: () => mockSegments,
  usePathname: () => mockPathname,
  useGlobalSearchParams: () => mockSearchParams,
  // Screens use <OnboardingStepScaffold> which imports only `router`; the layout's
  // <Stack> isn't rendered in these unit tests.
  Stack: Object.assign(() => null, { Screen: () => null }),
}));

const mockCreateVerityClient = jest.fn<VerityClient | null, []>();
const mockGetVerityBaseUrl = jest.fn<string | null, []>();
const mockHasConfiguredVerityBaseUrl = jest.fn<boolean, []>();
const mockGetAuthToken = jest.fn<string | null, []>();
const mockHasStoredAuthToken = jest.fn<Promise<boolean>, []>();
jest.mock('../lib/authToken', () => ({
  getAuthToken: () => mockGetAuthToken(),
  hasStoredAuthToken: () => mockHasStoredAuthToken(),
}));
jest.mock('../lib/client', () => ({
  createVerityClient: () => mockCreateVerityClient(),
  getVerityBaseUrl: () => mockGetVerityBaseUrl(),
  hasConfiguredVerityBaseUrl: () => mockHasConfiguredVerityBaseUrl(),
}));

import OnboardingWelcome from '../app/onboarding/welcome';
import OnboardingAiBackends from '../app/onboarding/ai-backends';
import { useOnboardingGate } from '../hooks/useOnboardingGate';
import { Text } from 'react-native';

function GateProbe() {
  const state = useOnboardingGate();
  return (
    <Text>
      gate:{state.status}
      {state.status === 'done' && state.redirectTo ? `:${state.redirectTo}` : ''}
    </Text>
  );
}

function makeStatus(overrides: Partial<OnboardingStatus> = {}): OnboardingStatus {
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

function makeClient(
  fetchOnboardingStatus: jest.Mock,
  getSecretStatus: jest.Mock = jest.fn().mockResolvedValue('unlocked'),
): VerityClient {
  return { fetchOnboardingStatus, getSecretStatus } as unknown as VerityClient;
}

beforeEach(() => {
  mockDemoMode = false;
  mockEnterDemoMode.mockReset();
  mockEnterDemoMode.mockResolvedValue(undefined);
  mockReplace.mockReset();
  mockPush.mockReset();
  mockBack.mockReset();
  mockCanGoBack.mockReset();
  mockCanGoBack.mockReturnValue(false);
  mockSegments = [];
  mockPathname = '/';
  mockSearchParams = {};
  mockCreateVerityClient.mockReset();
  mockGetVerityBaseUrl.mockReset();
  mockHasConfiguredVerityBaseUrl.mockReset();
  mockGetAuthToken.mockReset();
  mockHasStoredAuthToken.mockReset();
  mockHasStoredAuthToken.mockResolvedValue(false);
  // Default: a base URL IS configured, so the gate proceeds to the status-driven
  // flow. The server-url precondition tests override this to null.
  mockGetVerityBaseUrl.mockReturnValue('http://verity.test:8082');
  mockHasConfiguredVerityBaseUrl.mockReturnValue(true);
  mockGetAuthToken.mockReturnValue('device-token');
});

describe('onboarding wizard shell — step screen', () => {
  it('opens the demo from the welcome screen without pairing', async () => {
    await render(<OnboardingWelcome />);
    await act(async () => await fireEvent.press(screen.getByLabelText('Try demo')));
    expect(mockEnterDemoMode).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith('/');
    expect(mockCreateVerityClient).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('keeps both setup paths from racing a demo that is still starting', async () => {
    mockEnterDemoMode.mockReturnValue(new Promise<void>(() => undefined));
    await render(<OnboardingWelcome />);
    await act(async () => await fireEvent.press(screen.getByLabelText('Try demo')));
    expect(screen.getByLabelText('Set up my own server')).toBeDisabled();
    expect(screen.getByLabelText('Join a shared project')).toBeDisabled();
  });

  it('renders the welcome step without a progress indicator', async () => {
    await render(<OnboardingWelcome />);
    // Welcome is preflight before any server/secret setup, not a numbered wizard step.
    expect(screen.queryByLabelText(/Step \d+ of \d+/)).toBeNull();
    expect(screen.getByText('Build software with the AI of your choice.')).toBeOnTheScreen();
    expect(screen.getByLabelText('Version 1.30.0, bundle dev')).toBeOnTheScreen();
  });

  it('sets up an own server or joins a shared project from the welcome screen', async () => {
    await render(<OnboardingWelcome />);
    await fireEvent.press(screen.getByLabelText('Set up my own server'));
    expect(mockPush).toHaveBeenCalledWith('/onboarding/server-url');
    await fireEvent.press(screen.getByLabelText('Join a shared project'));
    expect(mockPush).toHaveBeenCalledWith('/onboarding/join');
  });

  it('offers deterministic Back navigation on a non-first step', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient(
        jest.fn().mockResolvedValue(makeStatus({ masterPasswordSet: true, sealed: false })),
      ),
    );
    mockCreateVerityClient.mockReturnValue({
      fetchOnboardingStatus: jest
        .fn()
        .mockResolvedValue(makeStatus({ masterPasswordSet: true, sealed: false })),
      getVeritySettings: jest.fn().mockResolvedValue({}),
    } as unknown as VerityClient);
    await render(<OnboardingAiBackends />);
    // GitHub is step 2 of 4 and can go back to the master-password step.
    expect(screen.getByLabelText('Step 2 of 2')).toBeOnTheScreen();
    mockCanGoBack.mockReturnValue(true);
    await fireEvent.press(screen.getByLabelText('Back'));
    expect(mockBack).not.toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith('/onboarding/master-password');
  });
});

describe('onboarding first-run gate', () => {
  it('opens demo screens without reading real authentication or contacting the saved server', async () => {
    mockDemoMode = true;
    mockHasConfiguredVerityBaseUrl.mockReturnValue(false);
    await render(<GateProbe />);
    expect(await screen.findByText('gate:done')).toBeOnTheScreen();
    expect(mockCreateVerityClient).not.toHaveBeenCalled();
    expect(mockGetAuthToken).not.toHaveBeenCalled();
    expect(mockHasStoredAuthToken).not.toHaveBeenCalled();
  });

  it.each(['onboarding', 'unlock-device'])('keeps %s routes out of the demo', async (route) => {
    mockDemoMode = true;
    mockSegments = [route];
    await render(<GateProbe />);
    expect(await screen.findByText('gate:done:/')).toBeOnTheScreen();
    expect(mockCreateVerityClient).not.toHaveBeenCalled();
  });

  it('does not refetch on ordinary navigation and uses the latest route when sealed', async () => {
    jest.useFakeTimers();
    try {
      const fetchStatus = jest.fn().mockResolvedValue(
        makeStatus({
          complete: true,
          claudeConfigured: true,
          sealed: false,
          masterPasswordSet: true,
        }),
      );
      const secretStatus = jest.fn().mockResolvedValue('unlocked');
      mockCreateVerityClient.mockReturnValue(makeClient(fetchStatus, secretStatus));
      const view = await render(<GateProbe />);
      await screen.findByText('gate:done');
      mockPathname = '/session/new';
      mockSegments = ['session', 'new'];
      mockSearchParams = { targetMessageId: '42' };
      await view.rerender(<GateProbe />);
      expect(fetchStatus).toHaveBeenCalledTimes(1);
      expect(secretStatus).toHaveBeenCalledTimes(1);
      secretStatus.mockResolvedValue('sealed');
      await act(async () => {
        for (const refresh of mockLiveRefresh) refresh();
      });
      expect(
        screen.getByText(
          'gate:done:/unlock-device?returnTo=%2Fsession%2Fnew%3FtargetMessageId%3D42&serverSecret=1',
        ),
      ).toBeOnTheScreen();
      await view.unmount();
    } finally {
      jest.useRealTimers();
    }
  });

  it('redirects to welcome when the device has no base URL (never fetches status)', async () => {
    mockGetVerityBaseUrl.mockReturnValue(null);
    mockHasConfiguredVerityBaseUrl.mockReturnValue(false);
    const fetchOnboardingStatus = jest.fn().mockResolvedValue(makeStatus());
    mockCreateVerityClient.mockReturnValue(makeClient(fetchOnboardingStatus));
    await render(<GateProbe />);

    expect(await screen.findByText('gate:done:/onboarding/welcome')).toBeOnTheScreen();
    expect(mockReplace).not.toHaveBeenCalled();
    // Precondition short-circuits before any server call.
    expect(fetchOnboardingStatus).not.toHaveBeenCalled();
  });

  it('does not redirect to server-url when already inside the wizard even with no base URL', async () => {
    mockGetVerityBaseUrl.mockReturnValue(null);
    mockSegments = ['onboarding', 'server-url'];
    await render(<GateProbe />);

    await screen.findByText('gate:done');
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('redirects a reset pristine server back to welcome even when a base URL is saved', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient(jest.fn().mockResolvedValue(makeStatus())));
    await render(<GateProbe />);

    expect(await screen.findByText('gate:done:/onboarding/welcome')).toBeOnTheScreen();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('redirects to the resume step when setup is incomplete', async () => {
    // Master password already set → resume at github.
    const status = makeStatus({ masterPasswordSet: true, sealed: false, nextStep: 'github' });
    mockCreateVerityClient.mockReturnValue(makeClient(jest.fn().mockResolvedValue(status)));
    await render(<GateProbe />);

    expect(await screen.findByText('gate:done:/onboarding/ai-backends')).toBeOnTheScreen();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('redirects existing partial setup to device unlock before later setup steps when no bearer is loaded', async () => {
    mockGetAuthToken.mockReturnValue(null);
    const status = makeStatus({ masterPasswordSet: true, sealed: false, nextStep: 'github' });
    mockCreateVerityClient.mockReturnValue(makeClient(jest.fn().mockResolvedValue(status)));
    await render(<GateProbe />);

    expect(
      await screen.findByText('gate:done:/unlock-device?returnTo=%2Fonboarding%2Fai-backends'),
    ).toBeOnTheScreen();
    expect(mockReplace).not.toHaveBeenCalledWith('/onboarding/github');
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('unlocks a stored device credential before trying an unreachable Core', async () => {
    mockGetAuthToken.mockReturnValue(null);
    mockHasStoredAuthToken.mockResolvedValue(true);
    mockPathname = '/session/offline';
    const status = jest.fn().mockRejectedValue(new Error('Core unreachable'));
    const secret = jest.fn().mockRejectedValue(new Error('Core unreachable'));
    mockCreateVerityClient.mockReturnValue(makeClient(status, secret));
    await render(<GateProbe />);

    // Remote Control needs the bearer; fetching Core first silently skips Face ID offline.
    expect(
      await screen.findByText('gate:done:/unlock-device?returnTo=%2Fsession%2Foffline'),
    ).toBeOnTheScreen();
    expect(mockCreateVerityClient).not.toHaveBeenCalled();
  });

  it('lets the local device unlock screen run without contacting Core', async () => {
    mockGetAuthToken.mockReturnValue(null);
    mockHasStoredAuthToken.mockResolvedValue(true);
    mockSegments = ['unlock-device'];
    await render(<GateProbe />);

    expect(await screen.findByText('gate:done')).toBeOnTheScreen();
    expect(mockCreateVerityClient).not.toHaveBeenCalled();
  });

  it('preserves onboarding with a stored but unloaded device credential', async () => {
    mockGetAuthToken.mockReturnValue(null);
    mockHasStoredAuthToken.mockResolvedValue(true);
    mockSegments = ['onboarding', 'github'];
    const fetchStatus = jest.fn().mockResolvedValue(makeStatus({ sealed: false }));
    mockCreateVerityClient.mockReturnValue(makeClient(fetchStatus));
    await render(<GateProbe />);

    expect(await screen.findByText('gate:done')).toBeOnTheScreen();
    expect(fetchStatus).toHaveBeenCalled();
  });

  it('returns to the app after unlocking a redacted post-setup status', async () => {
    mockGetAuthToken.mockReturnValue(null);
    mockCreateVerityClient.mockReturnValue(
      makeClient(
        jest.fn().mockResolvedValue(
          makeStatus({
            sealed: false,
            masterPasswordSet: true,
            githubAppConfigured: false,
            signingKeyConfigured: false,
            hasProject: false,
            complete: false,
            nextStep: null,
          }),
        ),
      ),
    );
    await render(<GateProbe />);

    expect(await screen.findByText('gate:done:/unlock-device?returnTo=%2F')).toBeOnTheScreen();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('does not redirect when already inside the onboarding wizard', async () => {
    mockSegments = ['onboarding', 'github'];
    mockCreateVerityClient.mockReturnValue(makeClient(jest.fn().mockResolvedValue(makeStatus())));
    await render(<GateProbe />);

    await screen.findByText('gate:done');
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('redirects complete setup to device unlock when no bearer token is loaded', async () => {
    mockGetAuthToken.mockReturnValue(null);
    mockCreateVerityClient.mockReturnValue(
      makeClient(
        jest.fn().mockResolvedValue(
          makeStatus({
            sealed: true,
            masterPasswordSet: true,
            githubAppConfigured: true,
            signingKeyConfigured: true,
            hasProject: true,
            complete: true,
            claudeConfigured: true,
            nextStep: null,
          }),
        ),
      ),
    );
    await render(<GateProbe />);

    expect(
      await screen.findByText('gate:done:/unlock-device?returnTo=%2F&serverSecret=1'),
    ).toBeOnTheScreen();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('preserves the requested deep link through device unlock', async () => {
    mockPathname = '/session/deep-link';
    mockSegments = ['session', 'deep-link'];
    mockSearchParams = { targetMessageId: 'message-42', targetSearchQuery: 'hello world' };
    mockGetAuthToken.mockReturnValue(null);
    mockCreateVerityClient.mockReturnValue(
      makeClient(
        jest.fn().mockResolvedValue(
          makeStatus({
            sealed: false,
            masterPasswordSet: true,
            complete: true,
            claudeConfigured: true,
            nextStep: null,
          }),
        ),
      ),
    );
    await render(<GateProbe />);

    expect(
      await screen.findByText(
        'gate:done:/unlock-device?returnTo=%2Fsession%2Fdeep-link%3FtargetMessageId%3Dmessage-42%26targetSearchQuery%3Dhello%2Bworld',
      ),
    ).toBeOnTheScreen();
  });

  it('does not self-redirect when already on the device unlock route', async () => {
    mockSegments = ['unlock-device'];
    mockGetAuthToken.mockReturnValue(null);
    mockCreateVerityClient.mockReturnValue(
      makeClient(
        jest.fn().mockResolvedValue(
          makeStatus({
            sealed: true,
            masterPasswordSet: true,
            githubAppConfigured: true,
            signingKeyConfigured: true,
            hasProject: true,
            complete: true,
            claudeConfigured: true,
            nextStep: null,
          }),
        ),
      ),
    );
    await render(<GateProbe />);

    expect(await screen.findByText('gate:done')).toBeOnTheScreen();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('redirects complete sealed setup to server unlock even when a bearer token is loaded', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient(
        jest.fn().mockResolvedValue(
          makeStatus({
            sealed: true,
            masterPasswordSet: true,
            complete: true,
            claudeConfigured: true,
            nextStep: null,
          }),
        ),
      ),
    );
    await render(<GateProbe />);

    expect(
      await screen.findByText('gate:done:/unlock-device?returnTo=%2F&serverSecret=1'),
    ).toBeOnTheScreen();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('does not redirect when setup is already complete, unlocked, and a bearer token is loaded', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient(
        jest.fn().mockResolvedValue(
          makeStatus({
            sealed: false,
            masterPasswordSet: true,
            complete: true,
            claudeConfigured: true,
            nextStep: null,
          }),
        ),
      ),
    );
    await render(<GateProbe />);

    await screen.findByText('gate:done');
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('fails open when the status fetch throws (no redirect, resolves to done)', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    mockCreateVerityClient.mockReturnValue(
      makeClient(jest.fn().mockRejectedValue(new VerityApiError(500, 'boom'))),
    );
    await render(<GateProbe />);

    // The gate must resolve (not hang) and must NOT trap the operator in the wizard.
    expect(await screen.findByText('gate:done')).toBeOnTheScreen();
    expect(mockReplace).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('opens server unlock when onboarding status fails but the secret store is sealed', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const getSecretStatus = jest.fn().mockResolvedValue('sealed');
    mockCreateVerityClient.mockReturnValue(
      makeClient(
        jest.fn().mockRejectedValue(new VerityApiError(503, 'unavailable')),
        getSecretStatus,
      ),
    );
    await render(<GateProbe />);

    expect(
      await screen.findByText('gate:done:/unlock-device?returnTo=%2F&serverSecret=1'),
    ).toBeOnTheScreen();
    expect(getSecretStatus).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('opens server unlock when onboarding metadata looks uninitialized but the store is sealed', async () => {
    const fetchOnboardingStatus = jest.fn().mockResolvedValue(makeStatus());
    const getSecretStatus = jest.fn().mockResolvedValue('sealed');
    mockCreateVerityClient.mockReturnValue(makeClient(fetchOnboardingStatus, getSecretStatus));
    await render(<GateProbe />);

    expect(
      await screen.findByText('gate:done:/unlock-device?returnTo=%2F&serverSecret=1'),
    ).toBeOnTheScreen();
    expect(getSecretStatus).toHaveBeenCalledTimes(1);
    expect(fetchOnboardingStatus).not.toHaveBeenCalled();
  });

  it('uses onboarding routing when the direct secret-status probe is unavailable', async () => {
    const fetchOnboardingStatus = jest.fn().mockResolvedValue(makeStatus());
    const getSecretStatus = jest.fn().mockRejectedValue(new Error('offline'));
    mockCreateVerityClient.mockReturnValue(makeClient(fetchOnboardingStatus, getSecretStatus));
    await render(<GateProbe />);

    expect(await screen.findByText('gate:done:/onboarding/welcome')).toBeOnTheScreen();
    expect(fetchOnboardingStatus).toHaveBeenCalledTimes(1);
  });

  it('lets through with no server configured (client is null)', async () => {
    mockCreateVerityClient.mockReturnValue(null);
    await render(<GateProbe />);

    expect(await screen.findByText('gate:done')).toBeOnTheScreen();
    expect(mockReplace).not.toHaveBeenCalled();
  });
});
