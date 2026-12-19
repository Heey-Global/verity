import { NativeModules, Platform } from 'react-native';
import { beginSessionSwitch } from '@verity/mobile';
import {
  captureCPUProfile,
  cpuProfilingStatus,
  MAX_PROFILE_CHARS,
  startCPUProfiling,
  stopCPUProfiling,
} from './cpuProfiling';
import { recordGesture, setGestureDiagnosticsEnabled } from './gestureDiagnostics';

const mockFiles = new Map<string, string>();
const mockSizes = new Map<string, number>();
jest.mock('expo-file-system', () => ({
  File: jest.fn().mockImplementation((uri: string) => ({
    text: async () => {
      const text = mockFiles.get(uri);
      if (text === undefined) throw new Error('missing');
      return text;
    },
    delete: () => mockFiles.delete(uri),
    get size() {
      return mockSizes.get(uri) ?? mockFiles.get(uri)?.length ?? 0;
    },
  })),
}));
const capture = { captureId: 'one', recording: true };
const native = {
  jsThreadId: jest.fn().mockReturnValue('9'),
  start: jest.fn().mockResolvedValue(capture),
  stop: jest.fn().mockResolvedValue({ ...capture, recording: false }),
  status: jest.fn().mockResolvedValue({ supported: true, capture }),
  exportCapture: jest.fn().mockResolvedValue('file:///cache/verity-cpu-capture.json'),
};
const noWait = () => Promise.resolve();
beforeEach(() => {
  jest.clearAllMocks();
  mockFiles.clear();
  mockSizes.clear();
  mockFiles.set('file:///cache/verity-cpu-capture.json', '{"hermesProfile":{"samples":[1]}}');
  Platform.OS = 'ios';
  NativeModules.VerityCPUProfiler = native;
});
afterEach(() => {
  delete NativeModules.VerityCPUProfiler;
  setGestureDiagnosticsEnabled(false);
});

it('stays a no-op in production builds and on Android, which have no sampler', async () => {
  Platform.OS = 'android';
  expect(await cpuProfilingStatus()).toEqual({ supported: false, capture: null });
  expect(await captureCPUProfile(10_000, noWait)).toBeNull();
  await expect(startCPUProfiling()).rejects.toThrow('staging');
  Platform.OS = 'ios';
  delete NativeModules.VerityCPUProfiler;
  expect(await captureCPUProfile(10_000, noWait)).toBeNull();
  await expect(stopCPUProfiling()).rejects.toThrow('unavailable');
  expect(native.start).not.toHaveBeenCalled();
});

it('captures a bounded profile with its interaction context and reads it back', async () => {
  setGestureDiagnosticsEnabled(true);
  recordGesture({ source: 'row', event: 'touch-down', row: 3 });
  beginSessionSwitch('cpu-test-session');
  const waits: number[] = [];
  const result = await captureCPUProfile(10_000, async (ms) => {
    waits.push(ms);
  });
  expect(waits).toEqual([10_000]);
  expect(native.start).toHaveBeenCalledWith('9');
  expect(native.stop).toHaveBeenCalledTimes(1);
  const context = JSON.parse(native.exportCapture.mock.calls[0]![0]);
  expect(context.gestures.events).toEqual(
    expect.arrayContaining([expect.objectContaining({ event: 'touch-down', row: 3 })]),
  );
  expect(context.switches.length).toBeGreaterThan(0);
  expect(result).toEqual(
    expect.objectContaining({ durationMs: 10_000, profile: { hermesProfile: { samples: [1] } } }),
  );
  // The cache copy is read once; it must not pile up with every window.
  expect(mockFiles.size).toBe(0);
});

it('does not read a profile file that is already too large', async () => {
  const uri = 'file:///cache/verity-cpu-capture.json';
  mockSizes.set(uri, MAX_PROFILE_CHARS + 1);
  mockFiles.set(uri, 'not json, and never read');
  const result = await captureCPUProfile(10_000, noWait);
  expect(result?.profile).toEqual({ omitted: 'too large', bytes: MAX_PROFILE_CHARS + 1 });
  expect(mockFiles.has(uri)).toBe(false);
});

it('keeps only the size of a profile too large to attach when its size is unknown', async () => {
  // A file that cannot report its size is read, then measured.
  mockSizes.set('file:///cache/verity-cpu-capture.json', 0);
  mockFiles.set('file:///cache/verity-cpu-capture.json', 'x'.repeat(MAX_PROFILE_CHARS + 1));
  const result = await captureCPUProfile(10_000, noWait);
  expect(result?.profile).toEqual({ omitted: 'too large', characters: MAX_PROFILE_CHARS + 1 });
});

it('always stops the sampler, even when waiting fails', async () => {
  // A failing stop must not hide why the capture failed.
  native.stop.mockRejectedValueOnce(new Error('stop failed'));
  await expect(
    captureCPUProfile(10_000, () => Promise.reject(new Error('interrupted'))),
  ).rejects.toThrow('interrupted');
  // A sampler left running would keep costing CPU after the window.
  expect(native.stop).toHaveBeenCalledTimes(1);
  expect(native.exportCapture).not.toHaveBeenCalled();
});

it('skips sampling when the native module reports it unsupported', async () => {
  native.status.mockResolvedValueOnce({ supported: false, capture });
  expect(await captureCPUProfile(10_000, noWait)).toBeNull();
  expect(native.start).not.toHaveBeenCalled();
});
