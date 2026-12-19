import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());
import DiagnosticsScreen from '../app/settings/diagnostics';
import { resetConnectionCheck } from '../lib/connectionCheck';
import { gestureDiagnosticsEnabled } from '../lib/gestureDiagnostics';
import { connectWatching, resetWatching } from '../lib/watching';
import {
  makeClient,
  mockCreateVerityClient,
  mockPush,
  resetSettingsHarness,
} from './support/settingsHarness';

afterEach(() => {
  resetWatching();
  resetConnectionCheck();
  resetSettingsHarness();
  jest.clearAllMocks();
});

it('checks the connection when the page opens and again on request', async () => {
  const client = makeClient('unlocked');
  mockCreateVerityClient.mockReturnValue(client);
  await render(<DiagnosticsScreen />);
  expect(await screen.findByText('Verity is reachable')).toBeOnTheScreen();
  expect(client.getHealth).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByLabelText(/^Check again/));
  await waitFor(() => expect(client.getHealth).toHaveBeenCalledTimes(2));
  // Nothing else on the page asks the server: statuses live on their own screens.
  expect(client.listIntegrations).not.toHaveBeenCalled();
  expect(client.monitoring.state).not.toHaveBeenCalled();
});

it('says where the way breaks when the server does not answer', async () => {
  mockCreateVerityClient.mockReturnValue(
    makeClient('unlocked', { getHealth: jest.fn().mockRejectedValue(new Error('offline')) }),
  );
  await render(<DiagnosticsScreen />);
  expect(await screen.findByText("Can't reach your server")).toBeOnTheScreen();
  expect(screen.getByText('Your server')).toBeOnTheScreen();
  expect(screen.getByText('No answer')).toBeOnTheScreen();
  // Reporting the problem must stay possible exactly when the server is away.
  expect(screen.getByLabelText(/^Something isn't working/)).toBeOnTheScreen();
});

it('creates a report straight away for a problem happening right now', async () => {
  mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
  await render(<DiagnosticsScreen />);
  await fireEvent.press(await screen.findByLabelText(/^Something isn't working/));
  expect(screen.getByText('Is it happening right now?')).toBeOnTheScreen();
  await fireEvent.press(screen.getByLabelText(/^Yes/));
  expect(mockPush).toHaveBeenCalledWith('/settings/support-report');
});

it('watches for a problem that comes and goes, and cancels without keeping anything', async () => {
  const startDetailMode = jest.fn().mockResolvedValue({});
  const stopDetailMode = jest.fn().mockResolvedValue({});
  const watched = makeClient('unlocked', { monitoring: { startDetailMode, stopDetailMode } });
  mockCreateVerityClient.mockReturnValue(watched);
  connectWatching({ url: () => 'https://verity.example', client: () => watched });
  await render(<DiagnosticsScreen />);
  await fireEvent.press(await screen.findByLabelText(/^Something isn't working/));
  await fireEvent.press(screen.getByLabelText(/^No, only now and then/));
  expect(await screen.findByText('Verity is watching')).toBeOnTheScreen();
  // The server records only inside the window the app asked for.
  expect(startDetailMode).toHaveBeenCalledWith(60);
  expect(gestureDiagnosticsEnabled()).toBe(true);
  expect(screen.queryByLabelText(/^Something isn't working/)).toBeNull();
  await fireEvent.press(screen.getByLabelText(/^Cancel/));
  await waitFor(() => expect(screen.queryByText('Verity is watching')).toBeNull());
  expect(stopDetailMode).toHaveBeenCalled();
  expect(gestureDiagnosticsEnabled()).toBe(false);
});

it('opens the report from the watching card', async () => {
  mockCreateVerityClient.mockReturnValue(
    makeClient('unlocked', {
      monitoring: { startDetailMode: jest.fn().mockResolvedValue({}) },
    }),
  );
  await render(<DiagnosticsScreen />);
  await fireEvent.press(await screen.findByLabelText(/^Something isn't working/));
  await fireEvent.press(screen.getByLabelText(/^No, only now and then/));
  await fireEvent.press(await screen.findByLabelText(/^It happened – create report/));
  expect(mockPush).toHaveBeenCalledWith('/settings/support-report');
});
