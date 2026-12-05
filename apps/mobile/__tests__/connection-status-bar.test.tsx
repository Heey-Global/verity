import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import { AccessibilityInfo } from 'react-native';
import { SERVER_MAINTENANCE_MESSAGE, VerityApiError, type VerityClient } from '@verity/mobile';

jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());
jest.mock('expo-clipboard', () => require('./support/settingsHarness').clipboardMock());

import { ConnectionStatusBar } from '../components/ConnectionStatusBar';
import { SettingsScaffold } from '../components/settings/SettingsChrome';
import {
  hidesConnectionError,
  RECOVERED_NOTICE_MS,
  RECOVERY_GRACE_MS,
  useHidesConnectionError,
} from '../hooks/useServerConnection';
import { serverConnection } from '../lib/serverConnection';
import {
  loadVeritySettings,
  resetVeritySettingsStore,
  saveVeritySettings,
  useVeritySettings,
} from '../lib/settingsStore';

const TLS_DUMP =
  'Uplink probe (Pinned TLS transport failed [NSURLErrorDomain:-1200:NO_AUTH_CHALLENGE]; tunnel local=2) and direct Core request failed';

/** The server answers the bar's next check, which is what ends an outage. */
async function serverAnswers() {
  serverConnection.setProbe(() => Promise.resolve());
  await act(async () => {
    serverConnection.retryNow();
    await Promise.resolve();
  });
}

beforeEach(() => jest.useFakeTimers());
afterEach(async () => {
  serverConnection.setProbe(undefined);
  await act(() => serverConnection.reset());
  jest.useRealTimers();
});

describe('ConnectionStatusBar', () => {
  it('stays out of the way while the server answers', async () => {
    await render(<ConnectionStatusBar />);
    expect(screen.root?.children ?? []).toHaveLength(0);
  });

  it('shows a server update once, as an update rather than an error', async () => {
    await render(<ConnectionStatusBar />);
    await act(() => serverConnection.reportFailure('maintenance', SERVER_MAINTENANCE_MESSAGE));
    expect(screen.getByText('Server is updating')).toBeOnTheScreen();
    expect(screen.getByText(/Reconnecting automatically · 0:00/)).toBeOnTheScreen();
    // Nothing to do during an update: no retry button, and never the raw 503 text.
    expect(screen.queryByRole('button', { name: 'Try now' })).toBeNull();
    expect(screen.queryByText(SERVER_MAINTENANCE_MESSAGE)).toBeNull();
    await act(() => jest.advanceTimersByTime(84_000));
    expect(screen.getByText(/Reconnecting automatically · 1:24/)).toBeOnTheScreen();
  });

  it('keeps the transport dump behind the details of an outage', async () => {
    await render(<ConnectionStatusBar />);
    await act(() => serverConnection.reportFailure('unreachable', TLS_DUMP));
    expect(screen.getByText('Can’t reach your server')).toBeOnTheScreen();
    expect(screen.getByText('Retrying in 2 s')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Try now' })).toBeOnTheScreen();
    expect(screen.queryByText(TLS_DUMP)).toBeNull();

    await fireEvent.press(screen.getByRole('button', { name: /Can’t reach your server/ }));
    // The failure in words first: both routes the dump names failed.
    expect(screen.getByText('Remote Control')).toBeOnTheScreen();
    expect(screen.getByText('Direct connection')).toBeOnTheScreen();
    expect(screen.queryByText(TLS_DUMP)).toBeNull();
    await fireEvent.press(screen.getByText('Technical details'));
    expect(screen.getByText(TLS_DUMP)).toBeOnTheScreen();
  });

  it('does not open the details by itself at the next disruption', async () => {
    await render(<ConnectionStatusBar />);
    await act(() => serverConnection.reportFailure('unreachable', TLS_DUMP));
    await fireEvent.press(screen.getByRole('button', { name: /Can’t reach your server/ }));
    expect(screen.getByText('Direct connection')).toBeOnTheScreen();
    await serverAnswers();
    await act(() => jest.advanceTimersByTime(RECOVERED_NOTICE_MS));
    serverConnection.setProbe(undefined); // the server is away again
    await act(() => serverConnection.reportFailure('unreachable', TLS_DUMP));
    expect(screen.getByText('Can’t reach your server')).toBeOnTheScreen();
    expect(screen.queryByText('Direct connection')).toBeNull();
  });

  // A live region around the ticking countdown would read it aloud every second.
  it('announces a change of state once, not every tick', async () => {
    const announce = jest
      .spyOn(AccessibilityInfo, 'announceForAccessibility')
      .mockImplementation(() => undefined);
    await render(<ConnectionStatusBar />);
    await act(() => serverConnection.reportFailure('maintenance', SERVER_MAINTENANCE_MESSAGE));
    expect(announce).toHaveBeenLastCalledWith('Server is updating');
    const announced = announce.mock.calls.length;
    await act(() => jest.advanceTimersByTime(5_000));
    expect(screen.getByText(/Reconnecting automatically · 0:05/)).toBeOnTheScreen();
    expect(announce).toHaveBeenCalledTimes(announced);
    announce.mockRestore();
  });

  it('says "Connected" briefly when the server is back, then disappears', async () => {
    await render(<ConnectionStatusBar />);
    await act(() => serverConnection.reportFailure('maintenance', SERVER_MAINTENANCE_MESSAGE));
    await serverAnswers();
    expect(screen.getByText('Connected')).toBeOnTheScreen();
    await act(() => jest.advanceTimersByTime(RECOVERED_NOTICE_MS));
    expect(screen.root?.children ?? []).toHaveLength(0);
  });
});

describe('hidesConnectionError', () => {
  const disrupted = () => {
    serverConnection.reportFailure('maintenance', SERVER_MAINTENANCE_MESSAGE);
    return serverConnection.getState();
  };

  it('hides a screen’s copy of the failure the bar already shows', () => {
    const state = disrupted();
    expect(hidesConnectionError(`Projects: ${SERVER_MAINTENANCE_MESSAGE}`, state)).toBe(true);
    expect(hidesConnectionError(TLS_DUMP, state)).toBe(true);
  });

  it('keeps errors that are the screen’s own', () => {
    expect(hidesConnectionError('Could not save decision.', disrupted())).toBe(false);
  });

  it('keeps a connection error the bar is not showing', () => {
    // The monitor never saw it (e.g. a stream outside the request path): if the
    // screen hid it too, the failure would be shown nowhere.
    expect(hidesConnectionError(TLS_DUMP, serverConnection.getState())).toBe(false);
  });

  it('keeps hiding the leftover error while the reload after recovery runs', async () => {
    disrupted();
    await serverAnswers();
    const state = serverConnection.getState();
    const recoveredAt = state.kind === 'connected' ? state.recoveredAt! : 0;
    expect(hidesConnectionError(SERVER_MAINTENANCE_MESSAGE, state, recoveredAt + 5_000)).toBe(true);
    expect(hidesConnectionError(SERVER_MAINTENANCE_MESSAGE, state, recoveredAt + 60_000)).toBe(
      false,
    );
  });
});

describe('useHidesConnectionError', () => {
  // Session and Home screens use this hook: they must not re-render at every
  // countdown step of an outage, only when it starts or ends.
  it('does not re-render while the countdown moves on', async () => {
    let renders = 0;
    await renderHook(() => {
      renders += 1;
      return useHidesConnectionError(SERVER_MAINTENANCE_MESSAGE);
    });
    await act(() => serverConnection.reportFailure('maintenance', SERVER_MAINTENANCE_MESSAGE));
    const afterOutage = renders;
    await act(() => serverConnection.retryNow());
    await act(() => jest.advanceTimersByTime(20_000));
    expect(renders).toBe(afterOutage);
  });

  // A connection error the reload did not clear must come back on screen when
  // the grace ends; nothing else may be needed to re-render the screen.
  it('shows a leftover error again once the grace after recovery ends', async () => {
    await act(() => serverConnection.reportFailure('maintenance', SERVER_MAINTENANCE_MESSAGE));
    const { result } = await renderHook(() => useHidesConnectionError(SERVER_MAINTENANCE_MESSAGE));
    expect(result.current).toBe(true);
    await serverAnswers();
    expect(result.current).toBe(true);
    await act(() => jest.advanceTimersByTime(RECOVERY_GRACE_MS));
    expect(result.current).toBe(false);
  });
});

describe('Settings after an outage', () => {
  afterEach(() => resetVeritySettingsStore());
  const failingClient = () =>
    ({
      getVeritySettings: jest
        .fn()
        .mockRejectedValueOnce(new VerityApiError(503, SERVER_MAINTENANCE_MESSAGE))
        .mockResolvedValue({}),
      getSecretStatus: jest.fn().mockResolvedValue({ state: 'unlocked' }),
    }) as unknown as VerityClient & { getVeritySettings: jest.Mock };

  it('leaves a failed load to the bar and reloads it once the server is back', async () => {
    const client = failingClient();
    await act(() => loadVeritySettings(client));
    await act(() => serverConnection.reportFailure('maintenance', SERVER_MAINTENANCE_MESSAGE));
    const onRetry = jest.fn();
    await render(
      <SettingsScaffold title="Settings" onRetry={onRetry}>
        {null}
      </SettingsScaffold>,
    );
    expect(screen.queryByText(SERVER_MAINTENANCE_MESSAGE)).toBeNull();
    await serverAnswers();
    expect(client.getVeritySettings).toHaveBeenCalledTimes(2);
    // `onRetry` may repeat a save: recovery never calls it.
    expect(onRetry).not.toHaveBeenCalled();
  });

  // The bar says the server is away, not that an edit was lost: while a save
  // is still pending, a later failed load must not hide the banner with it.
  it('keeps the banner while a failed save is pending', async () => {
    const client = {
      getVeritySettings: jest
        .fn()
        .mockResolvedValueOnce({})
        .mockRejectedValue(new VerityApiError(503, SERVER_MAINTENANCE_MESSAGE)),
      getSecretStatus: jest.fn().mockResolvedValue({ state: 'unlocked' }),
      updateVeritySettings: jest.fn().mockRejectedValue(new TypeError('Network request failed')),
    } as unknown as VerityClient;
    await act(() => loadVeritySettings(client));
    await act(async () => {
      await saveVeritySettings(client, { defaultModel: 'claude-opus-5-5' } as never);
    });
    await act(() => loadVeritySettings(client));
    await act(() => serverConnection.reportFailure('maintenance', SERVER_MAINTENANCE_MESSAGE));
    const { result } = await renderHook(() => useVeritySettings());
    const error = result.current.error;
    expect(error).toBeDefined();
    await render(<SettingsScaffold title="Settings">{null}</SettingsScaffold>);
    expect(screen.getByText(error!)).toBeOnTheScreen();
  });

  it('keeps an error of a screen with its own state on screen', async () => {
    await act(() => serverConnection.reportFailure('maintenance', SERVER_MAINTENANCE_MESSAGE));
    await render(
      <SettingsScaffold
        title="Settings"
        state={{ error: SERVER_MAINTENANCE_MESSAGE, saving: false }}
      >
        {null}
      </SettingsScaffold>,
    );
    expect(screen.getByText(SERVER_MAINTENANCE_MESSAGE)).toBeOnTheScreen();
  });
});
