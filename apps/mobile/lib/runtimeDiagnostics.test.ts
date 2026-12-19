import { AppState, type AppStateStatus } from 'react-native';
import { setGestureDiagnosticsEnabled } from './gestureDiagnostics';
import {
  exportRuntimeDiagnostics,
  setRuntimeDiagnosticsScreen,
  STALL_LAG_MS,
  SUSPENDED_LAG_MS,
  startRuntimeDiagnostics,
  subscribeRuntimeStall,
} from './runtimeDiagnostics';

jest.mock('@verity/mobile', () => ({
  mobileRuntimeSnapshot: jest.fn(() => ({
    activeSessionSubscriptions: 2,
    sessionEventsReceived: 42,
    inFlightApiRequests: 1,
    apiOtherRequestGroups: {
      google: { started: 2, settled: 1, failures: 0, inFlight: 1, peakInFlight: 3 },
      links: { started: 0, settled: 0, failures: 0, inFlight: 0, peakInFlight: 0 },
      models: { started: 0, settled: 0, failures: 0, inFlight: 0, peakInFlight: 0 },
      remaining: { started: 0, settled: 0, failures: 0, inFlight: 0, peakInFlight: 0 },
    },
    apiRequestGroups: {
      overview: { started: 2, settled: 1, failures: 0, inFlight: 1, peakInFlight: 3 },
      preview: { started: 0, settled: 0, failures: 0, inFlight: 0, peakInFlight: 0 },
      session: { started: 0, settled: 0, failures: 0, inFlight: 0, peakInFlight: 0 },
      other: { started: 0, settled: 0, failures: 0, inFlight: 0, peakInFlight: 0 },
    },
  })),
}));

let stop: () => void;
let appState: (state: AppStateStatus) => void;
const remove = jest.fn();
beforeEach(() => {
  jest.useFakeTimers();
  Object.defineProperty(AppState, 'currentState', { configurable: true, value: 'active' });
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
    appState = listener;
    return { remove };
  });
  setGestureDiagnosticsEnabled(false);
  stop = startRuntimeDiagnostics();
});
afterEach(() => {
  setGestureDiagnosticsEnabled(false);
  stop();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it('samples only when enabled and erases recording on disable', () => {
  expect(jest.getTimerCount()).toBe(0);
  setGestureDiagnosticsEnabled(true);
  expect(exportRuntimeDiagnostics().baseline).toMatchObject({
    activeSessionSubscriptions: 2,
    inFlightApiRequests: 1,
  });
  jest.advanceTimersByTime(5_000);
  expect(exportRuntimeDiagnostics().samples).toHaveLength(2);
  setGestureDiagnosticsEnabled(false);
  expect(exportRuntimeDiagnostics()).toMatchObject({ baseline: null, samples: [], dropped: 0 });
  expect(jest.getTimerCount()).toBe(0);
});

it('preserves the initial baseline while bounding recent samples', () => {
  setGestureDiagnosticsEnabled(true);
  const initial = exportRuntimeDiagnostics().baseline;
  jest.advanceTimersByTime(5_000 * 150);
  const report = exportRuntimeDiagnostics();
  expect(report.baseline).toEqual(initial);
  expect(report.samples).toHaveLength(report.maxSamples);
  expect(report.dropped).toBe(151 - report.maxSamples);
  expect(report.samples[0]!.recordingAgeMs).toBeGreaterThan(0);
});

it('does not attribute background time to JS lag and disposes its resources', () => {
  setGestureDiagnosticsEnabled(true);
  appState('background');
  expect(jest.getTimerCount()).toBe(0);
  jest.advanceTimersByTime(120_000);
  expect(exportRuntimeDiagnostics().samples).toHaveLength(1);
  appState('active');
  jest.advanceTimersByTime(5_000);
  expect(exportRuntimeDiagnostics().samples.at(-1)?.timerLagMs).toBe(0);
  stop();
  expect(jest.getTimerCount()).toBe(0);
  expect(remove).toHaveBeenCalled();
});

it('records delayed timer delivery and only coarse route categories', () => {
  setRuntimeDiagnosticsScreen('/settings/private-service-name');
  setGestureDiagnosticsEnabled(true);
  const monotonic = performance.now.bind(performance);
  const spy = jest.spyOn(performance, 'now').mockImplementation(() => monotonic() + 700);
  jest.advanceTimersByTime(5_000);
  spy.mockRestore();
  const report = exportRuntimeDiagnostics();
  expect(report.samples.at(-1)).toMatchObject({ screen: 'settings', timerLagMs: 700 });
  expect(JSON.stringify(report)).not.toContain('private-service-name');
  setRuntimeDiagnosticsScreen('/session/private-session-id');
  jest.advanceTimersByTime(5_000);
  expect(exportRuntimeDiagnostics().samples.at(-1)?.screen).toBe('session');
  expect(JSON.stringify(exportRuntimeDiagnostics())).not.toContain('private-session-id');
});

it('resets interval peaks at capture and exports independent group snapshots', () => {
  const snapshot = require('@verity/mobile').mobileRuntimeSnapshot;
  snapshot.mockClear();
  setGestureDiagnosticsEnabled(true);
  expect(snapshot).toHaveBeenCalledWith(true);
  const report = exportRuntimeDiagnostics();
  report.samples[0]!.apiRequestGroups.overview.started = 999;
  report.baseline!.apiRequestGroups.overview.peakInFlight = 999;
  expect(exportRuntimeDiagnostics().baseline!.apiRequestGroups.overview.peakInFlight).toBe(3);
  expect(exportRuntimeDiagnostics().samples[0]!.apiRequestGroups.overview.started).toBe(2);
});

it('detaches exported other-family counters from retained samples', () => {
  setGestureDiagnosticsEnabled(true);
  const report = exportRuntimeDiagnostics();
  report.baseline!.apiOtherRequestGroups.google.started = -1;
  report.samples[0]!.apiOtherRequestGroups.links.started = -1;
  expect(exportRuntimeDiagnostics().baseline!.apiOtherRequestGroups.google.started).toBe(2);
  expect(exportRuntimeDiagnostics().samples[0]!.apiOtherRequestGroups.links.started).toBe(0);
});

// "Verity is watching" takes its CPU profile on this signal; a lag below the
// threshold is ordinary timer jitter and must not start one.
it('reports a hang only when a recorded sample is late by the stall threshold', () => {
  const stalls: number[] = [];
  const detach = subscribeRuntimeStall((lag) => stalls.push(lag));
  setGestureDiagnosticsEnabled(true);
  const monotonic = performance.now.bind(performance);
  const late = (ms: number) => {
    const spy = jest.spyOn(performance, 'now').mockImplementation(() => monotonic() + ms);
    jest.advanceTimersByTime(5_000);
    spy.mockRestore();
  };
  late(STALL_LAG_MS - 1);
  expect(stalls).toEqual([]);
  // One on-time tick, so the next deadline is not shifted by the previous lag.
  jest.advanceTimersByTime(5_000);
  late(STALL_LAG_MS + 200);
  expect(stalls).toEqual([STALL_LAG_MS + 200]);
  // A timer frozen with the app fires on resume; that is no hang, and must
  // not use up the window's one CPU profile.
  jest.advanceTimersByTime(5_000);
  late(SUSPENDED_LAG_MS + 5_000);
  expect(stalls).toEqual([STALL_LAG_MS + 200]);
  detach();
});
