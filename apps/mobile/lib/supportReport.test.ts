import type { VerityClient } from '@verity/mobile';

jest.mock('./remoteControlTransport', () => ({
  directRouteKnownReachable: jest.fn(() => true),
  testRemoteControlForUrl: jest.fn(),
}));
import {
  buildSupportReport,
  MAX_REPORT_CHARS,
  SUPPORT_REPORT_FORMAT,
  type SupportReportDeps,
} from './supportReport';
import type { CrashRecord } from './lastCrash';

const NOW = Date.parse('2026-12-19T08:30:00Z');
const serverReport = { format: 'verity.diagnostic-report/1', server: { version: '4.132.1' } };
function client(report = jest.fn()): VerityClient {
  return { monitoring: { report } } as unknown as VerityClient;
}
const deps = (overrides: Partial<SupportReportDeps> = {}): SupportReportDeps => ({
  now: () => NOW,
  appVersion: () => '1.102.4',
  os: () => 'iOS 26.1',
  appDiagnostics: async () => JSON.stringify({ schema: 8 }),
  crash: () => null,
  connection: () => null,
  ...overrides,
});

it('gives members a report without anything from the server', async () => {
  const report = jest.fn();
  const result = await buildSupportReport(
    client(report),
    { administrator: false, recording: null },
    deps(),
  );
  expect(report).not.toHaveBeenCalled();
  expect(result.lines.map((line) => line.id)).toEqual(['app', 'connection']);
  expect(JSON.parse(result.text)).toMatchObject({
    format: SUPPORT_REPORT_FORMAT,
    app: { version: '1.102.4', os: 'iOS 26.1', diagnostics: { schema: 8 } },
    server: null,
  });
});

it('adds the server snapshot, the recording and the last app error when there are any', async () => {
  const crash = {
    // Exactly a day earlier is yesterday in every time zone.
    at: new Date(NOW - 86_400_000).toISOString(),
    message: 'TypeError',
  } as unknown as CrashRecord;
  const result = await buildSupportReport(
    client(
      jest.fn().mockResolvedValue({
        report: serverReport,
        text: JSON.stringify(serverReport),
      }),
    ),
    {
      administrator: true,
      recording: {
        startedAt: NOW - 18 * 60_000,
        endedAt: NOW,
        server: true,
        appDiagnostics: JSON.stringify({ schema: 8, recorded: true }),
        cpuProfile: null,
      },
    },
    deps({
      crash: () => crash,
      connection: () => ({
        at: '2026-12-19T08:29:00Z',
        ok: false,
        route: null,
        latencyMs: null,
        hops: [
          { id: 'phone', state: 'ok' },
          { id: 'relay', state: 'ok' },
          { id: 'server', state: 'failed' },
        ],
        detail: 'offline',
      }),
    }),
  );
  expect(result.lines).toEqual([
    { id: 'app', value: '1.102.4 on iOS 26.1' },
    { id: 'connection', value: 'Server did not answer' },
    { id: 'watched', value: '18 minutes' },
    { id: 'appError', value: expect.stringMatching(/^Yesterday, /) },
    { id: 'server', value: 'Version 4.132.1' },
  ]);
  const parsed = JSON.parse(result.text);
  // The recording's own app data wins over a fresh export taken after it ended.
  expect(parsed.app.diagnostics).toEqual({ schema: 8, recorded: true });
  expect(parsed.server.report).toEqual(serverReport);
  expect(parsed.watched.server).toBe(true);
});

it('still creates a report when the server part cannot be read', async () => {
  const result = await buildSupportReport(
    client(jest.fn().mockRejectedValue(new Error('403'))),
    { administrator: true, recording: null },
    deps(),
  );
  expect(result.lines.at(-1)).toEqual({ id: 'server', value: 'Could not be read' });
  expect(JSON.parse(result.text).server).toEqual({ unavailable: true });
});

it('says when the server answered only through the relay', async () => {
  const result = await buildSupportReport(
    client(),
    { administrator: false, recording: null },
    deps({
      connection: () => ({
        at: '2026-12-19T08:29:00Z',
        ok: true,
        route: 'relay',
        latencyMs: null,
        hops: [],
        detail: 'No answer within 8000 ms',
      }),
    }),
  );
  expect(result.lines[1]).toEqual({ id: 'connection', value: 'Reachable only through the relay' });
});

it('leaves out a CPU profile that would make the report too large to attach', async () => {
  const result = await buildSupportReport(
    client(),
    {
      administrator: false,
      recording: {
        startedAt: NOW - 60_000,
        endedAt: NOW,
        server: false,
        appDiagnostics: null,
        cpuProfile: {
          capturedAt: 'now',
          durationMs: 10_000,
          profile: { samples: 'x'.repeat(MAX_REPORT_CHARS) },
        },
      },
    },
    deps(),
  );
  expect(result.text.length).toBeLessThan(MAX_REPORT_CHARS);
  expect(JSON.parse(result.text).cpuProfile).toMatchObject({ omitted: 'too large' });
});

it('goes without the server snapshot when the server does not answer', async () => {
  const result = await buildSupportReport(
    client(jest.fn(() => new Promise(() => undefined))),
    { administrator: true, recording: null },
    deps({ serverTimeoutMs: 10 }),
  );
  expect(JSON.parse(result.text).server).toEqual({ unavailable: true });
});
