import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());
let mockAdministrator: boolean | undefined = true;
jest.mock('../lib/useIsAdministrator', () => ({ useIsAdministrator: () => mockAdministrator }));
const mockBuild = jest.fn();
const mockTake = jest.fn();
jest.mock('../lib/supportReport', () => ({
  buildSupportReport: (...args: unknown[]) => mockBuild(...args),
  takeWatchedRecording: () => mockTake(),
}));
const mockReturn = jest.fn();
jest.mock('../lib/watching', () => ({
  returnFinishedRecording: (...args: unknown[]) => mockReturn(...args),
}));
const mockShare = jest.fn();
jest.mock('../lib/sessionFileUi', () => ({
  loadSharingModule: async () => ({ isAvailableAsync: async () => true, shareAsync: mockShare }),
}));
const mockWrite = jest.fn();
jest.mock('expo-file-system', () => ({
  Paths: { cache: 'file:///cache' },
  File: jest.fn().mockImplementation(() => ({
    exists: false,
    write: mockWrite,
    uri: 'file:///cache/verity-support-report.json',
  })),
}));
import { Alert } from 'react-native';
import SupportReportScreen, { MAX_VERITY_ATTACHMENT_CHARS } from '../app/settings/support-report';
import { ROLE_WAIT_MS } from '../lib/useIsAdministratorWithin';
import { subscribeVerityPrefill, takeVerityPrefill } from '../lib/verityPrefill';
import {
  makeClient,
  mockBack,
  mockCreateVerityClient,
  resetSettingsHarness,
} from './support/settingsHarness';

const REPORT_TEXT = '{"format":"verity.support-report/1"}';
let detachPanel: () => void;
beforeEach(() => {
  mockAdministrator = true;
  mockTake.mockResolvedValue(null);
  // Stands in for Verity's bubble, which opens the panel.
  detachPanel = subscribeVerityPrefill(() => undefined);
  mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
  mockBuild.mockResolvedValue({
    lines: [
      { id: 'app', value: '1.102.4 on iOS 26.1' },
      { id: 'connection', value: 'Server did not answer' },
    ],
    text: REPORT_TEXT,
  });
});
afterEach(() => {
  detachPanel();
  jest.useRealTimers();
  takeVerityPrefill();
  resetSettingsHarness();
  jest.clearAllMocks();
});

it('shows what the report contains before anything leaves the phone', async () => {
  await render(<SupportReportScreen />);
  expect(await screen.findByText('Report ready')).toBeOnTheScreen();
  expect(screen.getByText('Nothing is sent until you choose.')).toBeOnTheScreen();
  expect(screen.getByText('1.102.4 on iOS 26.1')).toBeOnTheScreen();
  expect(screen.getByText('Server did not answer')).toBeOnTheScreen();
  expect(mockBuild).toHaveBeenCalledWith(expect.anything(), {
    administrator: true,
    recording: null,
  });
  expect(mockShare).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByLabelText(/^Show full report/));
  expect(screen.getByText(REPORT_TEXT)).toBeOnTheScreen();
});

it('shares the report as a file through the system share menu', async () => {
  await render(<SupportReportScreen />);
  await fireEvent.press(await screen.findByLabelText(/^Share via…/));
  await waitFor(() =>
    expect(mockShare).toHaveBeenCalledWith(
      'file:///cache/verity-support-report.json',
      expect.objectContaining({ mimeType: 'application/json' }),
    ),
  );
  expect(mockWrite).toHaveBeenCalledWith(REPORT_TEXT);
});

it('hands the report to Verity without sending it', async () => {
  await render(<SupportReportScreen />);
  await fireEvent.press(await screen.findByLabelText(/^Discuss with Verity/));
  const prefill = takeVerityPrefill();
  expect(prefill?.attachments).toEqual([
    expect.objectContaining({
      kind: 'file',
      fileName: 'verity-support-report.json',
      mediaType: 'application/json',
    }),
  ]);
  const data = prefill?.attachments[0];
  expect(data?.kind === 'file' ? atob(data.data) : null).toBe(REPORT_TEXT);
  expect(mockBack).toHaveBeenCalled();
});

// An unreachable server is the main reason to be here, and then the role
// never arrives; the report must not wait for it.
it('creates the report without the server part when the role cannot be learned', async () => {
  jest.useFakeTimers();
  mockAdministrator = undefined;
  await render(<SupportReportScreen />);
  expect(mockBuild).not.toHaveBeenCalled();
  await act(async () => {
    jest.advanceTimersByTime(ROLE_WAIT_MS);
  });
  expect(mockBuild).toHaveBeenCalledWith(expect.anything(), {
    administrator: false,
    recording: null,
  });
});

it('takes the watched recording once, even when the report is built again', async () => {
  const recording = {
    startedAt: 1,
    endedAt: 2,
    server: false,
    appDiagnostics: null,
    cpuProfile: null,
  };
  mockTake.mockResolvedValueOnce(recording).mockResolvedValue(null);
  mockBuild.mockRejectedValueOnce(new Error('offline'));
  await render(<SupportReportScreen />);
  await waitFor(() => expect(mockBuild).toHaveBeenCalledTimes(1));
  await fireEvent.press(await screen.findByLabelText(/^Try again|^Retry/));
  await waitFor(() => expect(mockBuild).toHaveBeenCalledTimes(2));
  expect(mockTake).toHaveBeenCalledTimes(1);
  expect(mockBuild.mock.calls[1]![1]).toEqual({ administrator: true, recording });
});

it('gives an unused recording back when the person leaves', async () => {
  const recording = {
    startedAt: 1,
    endedAt: 2,
    server: false,
    appDiagnostics: null,
    cpuProfile: null,
  };
  mockTake.mockResolvedValueOnce(recording);
  const view = await render(<SupportReportScreen />);
  expect(await screen.findByText('Report ready')).toBeOnTheScreen();
  await view.unmount();
  await waitFor(() => expect(mockReturn).toHaveBeenCalledWith(recording));
});

it('keeps a used recording', async () => {
  mockTake.mockResolvedValueOnce({
    startedAt: 1,
    endedAt: 2,
    server: false,
    appDiagnostics: null,
    cpuProfile: null,
  });
  const view = await render(<SupportReportScreen />);
  await fireEvent.press(await screen.findByLabelText(/^Discuss with Verity/));
  await view.unmount();
  await new Promise((resolve) => setImmediate(resolve));
  expect(mockReturn).not.toHaveBeenCalled();
});

it('offers sharing instead when the report is too large for Verity', async () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  mockBuild.mockResolvedValue({
    lines: [],
    text: 'x'.repeat(Math.ceil((MAX_VERITY_ATTACHMENT_CHARS * 3) / 4) + 3),
  });
  await render(<SupportReportScreen />);
  await fireEvent.press(await screen.findByLabelText(/^Discuss with Verity/));
  expect(alert).toHaveBeenCalledWith('The report is too large for Verity', 'Share it instead.');
  expect(takeVerityPrefill()).toBeNull();
  expect(mockBack).not.toHaveBeenCalled();
});

// The share menu does not say whether anything was sent.
it('gives the recording back after sharing, too', async () => {
  const recording = {
    startedAt: 1,
    endedAt: 2,
    server: false,
    appDiagnostics: null,
    cpuProfile: null,
  };
  mockTake.mockResolvedValueOnce(recording);
  const view = await render(<SupportReportScreen />);
  await fireEvent.press(await screen.findByLabelText(/^Share via…/));
  await waitFor(() => expect(mockShare).toHaveBeenCalled());
  await view.unmount();
  await waitFor(() => expect(mockReturn).toHaveBeenCalledWith(recording));
});
