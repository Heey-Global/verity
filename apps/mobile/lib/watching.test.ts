import AsyncStorage from '@react-native-async-storage/async-storage';
import type { VerityClient } from '@verity/mobile';

const mockCapture = jest.fn();
jest.mock('./cpuProfiling', () => ({
  captureCPUProfile: (...args: unknown[]) => mockCapture(...args),
}));
// The export says whether the recorders were still on when it ran.
jest.mock('./updateDiagnostics', () => ({
  exportAppDiagnostics: jest.fn(async () =>
    JSON.stringify({
      recording: (
        jest.requireActual('./gestureDiagnostics') as typeof import('./gestureDiagnostics')
      ).gestureDiagnosticsEnabled(),
    }),
  ),
}));
let mockStall: ((lagMs: number) => void) | undefined;
jest.mock('./runtimeDiagnostics', () => ({
  subscribeRuntimeStall: (listener: (lagMs: number) => void) => {
    mockStall = listener;
    return () => {
      mockStall = undefined;
    };
  },
}));
import { gestureDiagnosticsEnabled } from './gestureDiagnostics';
import {
  cancelWatching,
  connectWatching,
  finishWatching,
  purgeRetiredDiagnostics,
  returnFinishedRecording,
  SERVER_START_TIMEOUT_MS,
  finishedRecording,
  getWatching,
  resetWatching,
  resumeWatching,
  startWatching,
  takeFinishedRecording,
  WATCH_MINUTES,
} from './watching';

function client() {
  return {
    monitoring: {
      startDetailMode: jest.fn().mockResolvedValue({}),
      stopDetailMode: jest.fn().mockResolvedValue({}),
    },
  } as unknown as VerityClient & {
    monitoring: { startDetailMode: jest.Mock; stopDetailMode: jest.Mock };
  };
}

beforeEach(async () => {
  jest.useFakeTimers();
  mockCapture.mockReset();
  await AsyncStorage.clear();
});
afterEach(() => {
  resetWatching();
  jest.useRealTimers();
});

it('records nothing until a person starts watching', () => {
  expect(getWatching()).toBeNull();
  expect(gestureDiagnosticsEnabled()).toBe(false);
});

it('asks the server for a window only for administrators', async () => {
  const member = client();
  const state = await startWatching(member, { administrator: false }, () => 0);
  expect(member.monitoring.startDetailMode).not.toHaveBeenCalled();
  expect(state).toEqual({
    startedAt: 0,
    until: WATCH_MINUTES * 60_000,
    server: false,
    serverUrl: null,
  });
  resetWatching();
  const admin = client();
  expect((await startWatching(admin, { administrator: true }, () => 0)).server).toBe(true);
  expect(admin.monitoring.startDetailMode).toHaveBeenCalledWith(WATCH_MINUTES);
});

it('ends by itself after the hour and keeps what it recorded for the report', async () => {
  await startWatching(client(), { administrator: false }, () => Date.now());
  expect(gestureDiagnosticsEnabled()).toBe(true);
  await jest.advanceTimersByTimeAsync(WATCH_MINUTES * 60_000);
  expect(getWatching()).toBeNull();
  // Switching the recorders off discards their data, so the export comes first.
  expect(gestureDiagnosticsEnabled()).toBe(false);
  expect(finishedRecording()?.appDiagnostics).toBe('{"recording":true}');
  expect(takeFinishedRecording()).not.toBeNull();
  expect(finishedRecording()).toBeNull();
  expect(await AsyncStorage.getItem('verity.watching.v1')).toBeNull();
});

it('throws away the recording when cancelled', async () => {
  const admin = client();
  connectWatching({ url: () => 'https://one.example', client: () => admin });
  await startWatching(admin, { administrator: true });
  await cancelWatching();
  expect(finishedRecording()).toBeNull();
  expect(admin.monitoring.stopDetailMode).toHaveBeenCalled();
  expect(gestureDiagnosticsEnabled()).toBe(false);
});

it('continues an unfinished window after an app restart, and forgets an ended one', async () => {
  const now = Date.now();
  await AsyncStorage.setItem(
    'verity.watching.v1',
    JSON.stringify({ startedAt: now - 1_000, until: now + 60_000, server: true }),
  );
  await resumeWatching(() => now);
  expect(getWatching()?.until).toBe(now + 60_000);
  expect(gestureDiagnosticsEnabled()).toBe(true);
  resetWatching();
  await AsyncStorage.setItem(
    'verity.watching.v1',
    JSON.stringify({ startedAt: now - 120_000, until: now - 1, server: true }),
  );
  await resumeWatching(() => now);
  expect(getWatching()).toBeNull();
  expect(await AsyncStorage.getItem('verity.watching.v1')).toBeNull();
});

it('takes one short CPU profile on the first hang while watching', async () => {
  mockCapture.mockResolvedValue({ capturedAt: 'now', durationMs: 10_000, profile: {} });
  // Outside a window nobody listens for hangs.
  expect(mockStall).toBeUndefined();
  await startWatching(client(), { administrator: false });
  mockStall?.(1_500);
  mockStall?.(2_000);
  await jest.advanceTimersByTimeAsync(0);
  mockStall?.(2_500);
  expect(mockCapture).toHaveBeenCalledTimes(1);
  expect(mockCapture).toHaveBeenCalledWith(10_000);
  await jest.advanceTimersByTimeAsync(WATCH_MINUTES * 60_000);
  expect(finishedRecording()?.cpuProfile).toEqual(expect.objectContaining({ durationMs: 10_000 }));
  expect(mockStall).toBeUndefined();
});

it('stops the server window only on the server it was started on', async () => {
  const first = client();
  const second = client();
  let url = 'https://one.example';
  connectWatching({ url: () => url, client: () => (url.includes('one') ? first : second) });
  await startWatching(first, { administrator: true });
  url = 'https://two.example';
  await finishWatching();
  // The other server never had a window; the first ends its own by itself.
  expect(first.monitoring.stopDetailMode).not.toHaveBeenCalled();
  expect(second.monitoring.stopDetailMode).not.toHaveBeenCalled();
});

it('ends a window once, however many ask at the same time', async () => {
  const admin = client();
  connectWatching({ url: () => 'https://one.example', client: () => admin });
  await startWatching(admin, { administrator: true });
  const [report, cancelled] = await Promise.all([finishWatching(), cancelWatching()]);
  expect(cancelled).toBeUndefined();
  // Cancel arrived while the report was taking the window: the report keeps it.
  expect(report?.appDiagnostics).toBe('{"recording":true}');
  expect(finishedRecording()).not.toBeNull();
  expect(admin.monitoring.stopDetailMode).toHaveBeenCalledTimes(1);
  expect(getWatching()).toBeNull();
});

it('starts once on a double tap', async () => {
  const admin = client();
  const [a, b] = await Promise.all([
    startWatching(admin, { administrator: true }),
    startWatching(admin, { administrator: true }),
  ]);
  expect(a).toBe(b);
  expect(admin.monitoring.startDetailMode).toHaveBeenCalledTimes(1);
});

it('does not give a late CPU profile to a newer window', async () => {
  let resolve!: (value: unknown) => void;
  mockCapture.mockReturnValue(new Promise((done) => (resolve = done)));
  await startWatching(client(), { administrator: false });
  mockStall?.(1_500);
  await cancelWatching();
  await startWatching(client(), { administrator: false });
  resolve({ capturedAt: 'old', durationMs: 10_000, profile: {} });
  await jest.advanceTimersByTimeAsync(0);
  expect((await finishWatching())?.cpuProfile).toBeNull();
});

it('removes what earlier connection recorders left behind and nothing else', async () => {
  await AsyncStorage.multiSet([
    ['verity.connectionRecording.v1.core', 'x'],
    ['verity.connectionRecording.hold.v1.core', 'x'],
    ['verity.selectedConnectionTest.v1.core', 'x'],
    ['verity.selectedConnectionTest.hold.v1.core', 'x'],
    ['verity.connectionDiagnosticReports.v1.core', 'x'],
    ['verity.watching.v1', 'kept'],
  ]);
  await purgeRetiredDiagnostics();
  expect(await AsyncStorage.getAllKeys()).toEqual(['verity.watching.v1']);
});

it('leaves a window started while the previous one was closing alone', async () => {
  const admin = client();
  connectWatching({ url: () => 'https://one.example', client: () => admin });
  await startWatching(admin, { administrator: true });
  const closing = finishWatching();
  // The export of the old window is still running.
  const next = await startWatching(admin, { administrator: true });
  await closing;
  expect(getWatching()).toBe(next);
  expect(gestureDiagnosticsEnabled()).toBe(true);
  expect(await AsyncStorage.getItem('verity.watching.v1')).not.toBeNull();
  expect(admin.monitoring.stopDetailMode).not.toHaveBeenCalled();
});

it('gives the report a window that is closing right now', async () => {
  const { takeWatchedRecording } =
    jest.requireActual<typeof import('./supportReport')>('./supportReport');
  await startWatching(client(), { administrator: false });
  // The timer, or another screen, has started closing the window.
  const ending = finishWatching();
  expect(getWatching()).toBeNull();
  const taken = takeWatchedRecording();
  await ending;
  expect((await taken)?.appDiagnostics).toBe('{"recording":true}');
});

it('takes back a lent recording only while nothing newer exists', async () => {
  const lent = { startedAt: 1, endedAt: 2, server: false, appDiagnostics: null, cpuProfile: null };
  returnFinishedRecording(lent);
  expect(finishedRecording()).toBe(lent);
  takeFinishedRecording();
  await startWatching(client(), { administrator: false });
  // A new window will produce its own recording; the old one would mislead.
  returnFinishedRecording(lent);
  expect(finishedRecording()).toBeNull();
});

it('discards the recording when Cancel comes while the window ends by itself', async () => {
  await startWatching(client(), { administrator: false }, () => Date.now());
  jest.advanceTimersByTime(WATCH_MINUTES * 60_000);
  // The timer has started closing; the person taps Cancel before it is done.
  await cancelWatching();
  await jest.advanceTimersByTimeAsync(0);
  expect(finishedRecording()).toBeNull();
});

it('starts watching in the app when the server does not answer', async () => {
  const admin = client();
  admin.monitoring.startDetailMode.mockReturnValue(new Promise(() => undefined));
  const started = startWatching(admin, { administrator: true });
  await jest.advanceTimersByTimeAsync(SERVER_START_TIMEOUT_MS);
  expect((await started).server).toBe(false);
  expect(getWatching()).not.toBeNull();
  expect(gestureDiagnosticsEnabled()).toBe(true);
});

it('hands over the recording even when the server stops answering mid-window', async () => {
  const admin = client();
  connectWatching({ url: () => 'https://one.example', client: () => admin });
  await startWatching(admin, { administrator: true });
  // Awaiting this stop would leave the report screen loading forever.
  admin.monitoring.stopDetailMode.mockReturnValue(new Promise(() => undefined));
  const recording = await finishWatching();
  expect(recording).not.toBeNull();
  expect(admin.monitoring.stopDetailMode).toHaveBeenCalled();
});
