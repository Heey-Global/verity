import compressPlugin from '@fastify/compress';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { conditionalJsonRoute } from '../conditional-json.js';
import { pairedRoutePolicy } from '../paired-route-policy.js';
import { hashIdentifier } from './diagnostic-report.js';
import { withExternalCause } from './external-calls.js';
import type { MonitoringSettingsStore } from './monitoring-control.js';
import {
  createServerMonitor,
  installServerMonitoring,
  type ServerMonitor,
} from './server-monitor.js';

const BODY = 'x'.repeat(20_000);
let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

/**
 * A server with the monitoring hooks. Without a store, counting is switched on
 * through the legacy switch unless `measuring: false`, so the counting tests
 * need no window; the window tests opt out.
 */
async function serve(
  options: { store?: MonitoringSettingsStore; now?: () => Date; measuring?: boolean } = {},
) {
  const instance = Fastify();
  const monitor = createServerMonitor({
    store: options.store,
    version: '9.9.9',
    ...(options.now ? { now: options.now } : {}),
  });
  installServerMonitoring(instance, monitor);
  await instance.register(compressPlugin, { global: false, encodings: ['gzip'] });
  instance.get('/sessions/:id/events', async (request, reply) =>
    (request.params as { id: string }).id.startsWith('unknown')
      ? reply.code(404).send({ error: 'not found' })
      : BODY,
  );
  instance.get('/sessions/:id/history/v1', { compress: {} }, async (_request, reply) =>
    reply.type('text/plain').compress(BODY),
  );
  instance.get('/sessions', conditionalJsonRoute, async () => ({ sessions: BODY }));
  await instance.ready();
  app = instance;
  if (options.store === undefined && options.measuring !== false)
    await monitor.control.setMeasurementEnabled(true);
  return { app: instance, monitor };
}

function report(monitor: ServerMonitor) {
  return monitor.report('hashed');
}

describe('server monitoring', () => {
  it('counts response bytes per route and client and returns the request ID', async () => {
    const { app, monitor } = await serve();
    const response = await app.inject({
      url: '/sessions/s-1/events',
      headers: { 'x-verity-client': 'ios/1.95.4' },
    });
    expect(response.headers['x-request-id']).toBe(String(response.headers['x-request-id']));
    const { traffic, availability } = report(monitor);
    expect(availability.requests).toBe(1);
    expect(traffic.topRoutes[0]).toMatchObject({
      method: 'GET',
      route: '/sessions/:id/events',
      client: 'ios/1.95.4',
      requests: 1,
      bytesOut: BODY.length,
    });
    expect(traffic.byClient).toEqual([
      { client: 'ios/1.95.4', requests: 1, bytesOut: BODY.length, bytesIn: 0 },
    ]);
  });

  // `inject` replaces Node's response object; the counting must hold on a real
  // socket too, where `end` and `write` are Node's own.
  it('counts the same bytes over a real connection', async () => {
    const { app, monitor } = await serve();
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const plain = await fetch(`${address}/sessions/s-1/events`);
    expect((await plain.text()).length).toBe(BODY.length);
    const compressed = await fetch(`${address}/sessions/s-1/history/v1`, {
      headers: { 'accept-encoding': 'gzip' },
    });
    await compressed.arrayBuffer();
    const routes = report(monitor).traffic.topRoutes;
    expect(routes.find((route) => route.route === '/sessions/:id/events')?.bytesOut).toBe(
      BODY.length,
    );
    const gzip = routes.find((route) => route.route === '/sessions/:id/history/v1')?.bytesOut;
    expect(gzip).toBeGreaterThan(0);
    expect(gzip).toBeLessThan(BODY.length / 10);
  });

  // The question the counters exist for is "what crossed the network", so a
  // compressed response must count its compressed size, not the body before it.
  it('counts compressed responses as sent', async () => {
    const { app, monitor } = await serve();
    const response = await app.inject({
      url: '/sessions/s-1/history/v1',
      headers: { 'accept-encoding': 'gzip' },
    });
    expect(response.headers['content-encoding']).toBe('gzip');
    const sent = report(monitor).traffic.topRoutes[0]!.bytesOut;
    expect(sent).toBe(response.rawPayload.byteLength);
    expect(sent).toBeLessThan(BODY.length / 10);
  });

  // An overview route's average size alone cannot say whether its bodies went
  // out uncompressed or were diluted by bodiless revalidations; the report has
  // to name both, or a broken conditional read stays invisible.
  it('counts revalidated and compressed answers per route and client', async () => {
    const { app, monitor } = await serve();
    const headers = { 'x-verity-client': 'ios/1.95.7', 'accept-encoding': 'gzip' };
    const first = await app.inject({ url: '/sessions', headers });
    expect(first.headers['content-encoding']).toBe('gzip');
    const again = await app.inject({
      url: '/sessions',
      headers: { ...headers, 'if-none-match': String(first.headers.etag) },
    });
    expect(again.statusCode).toBe(304);
    await app.inject({ url: '/sessions', headers: { 'x-verity-client': 'ios/1.95.7' } });
    expect(
      report(monitor).traffic.topRoutes.find((route) => route.route === '/sessions'),
    ).toMatchObject({ client: 'ios/1.95.7', requests: 3, notModified: 1, compressed: 1 });
  });

  // The live hub re-reads observed resources through `app.inject()`. Those reads
  // never leave the process, so they must not pass for an unknown device.
  it("labels the server's own injected reads as internal", async () => {
    const { app, monitor } = await serve();
    await app.inject({ url: '/sessions' });
    // A network caller can copy inject's user agent, but not its request object.
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    await (
      await fetch(`${address}/sessions`, { headers: { 'user-agent': 'lightMyRequest' } })
    ).text();
    expect(
      report(monitor)
        .traffic.byClient.map((entry) => entry.client)
        .sort(),
    ).toEqual(['internal', 'other']);
  });

  // A report leaves the server through the share sheet. Session IDs, query
  // strings and paths with parameters filled in must not be in it.
  it('reports route templates and hashed sessions, never IDs or query strings', async () => {
    const { app, monitor } = await serve();
    await app.inject({ url: '/sessions/private-session-42/events?token=leaked-value' });
    await app.inject({ url: '/no/such/route-with-secret' });
    const text = JSON.stringify(report(monitor));
    expect(text).not.toContain('private-session-42');
    expect(text).not.toContain('leaked-value');
    expect(text).not.toContain('route-with-secret');
    expect(text).toContain(hashIdentifier('private-session-42'));
    expect(text).toContain('(unmatched)');
    expect(JSON.stringify(monitor.report('raw'))).toContain('private-session-42');
  });

  it('stops counting and forgets what it counted when measurement is switched off', async () => {
    const { app, monitor } = await serve();
    await app.inject({ url: '/sessions/s-1/events' });
    const off = await app.inject({
      method: 'PATCH',
      url: '/diagnostics/monitoring',
      payload: { measurementEnabled: false },
    });
    expect(off.json()).toMatchObject({ measurementEnabled: false });
    await app.inject({ url: '/sessions/s-1/events' });
    // Switching off discards what was counted, the PATCH included; afterwards nothing is added.
    expect(report(monitor).availability.requests).toBe(0);
    await app.inject({
      method: 'PATCH',
      url: '/diagnostics/monitoring',
      payload: { measurementEnabled: true },
    });
    await app.inject({ url: '/sessions/s-1/events' });
    expect(
      report(monitor).traffic.topRoutes.find((route) => route.route === '/sessions/:id/events')
        ?.requests,
    ).toBe(1);
  });

  it('runs detail mode for the chosen time only, then ends it on its own', async () => {
    let clock = Date.parse('2026-11-25T14:00:00Z');
    const { app, monitor } = await serve({ now: () => new Date(clock), measuring: false });
    const started = await app.inject({
      method: 'PATCH',
      url: '/diagnostics/monitoring',
      payload: { detailMode: { minutes: 15 } },
    });
    expect(started.json()).toMatchObject({
      detailMode: { active: true, startedBy: 'app', remainingSeconds: 900 },
    });
    await app.inject({ url: '/sessions/s-1/events' });
    // Measurement was off when the PATCH that started it arrived; the read after it counts.
    expect(report(monitor).detail?.slowRequests.map((entry) => entry.route)).toContain(
      '/sessions/:id/events',
    );
    clock += 15 * 60_000 + 1;
    expect(report(monitor).monitoring.detailMode.active).toBe(false);
    // Ended, but what it recorded is still in the next report.
    expect(report(monitor).detail).toMatchObject({ active: false });
    expect(report(monitor).detail?.slowRequests.length).toBeGreaterThan(0);
    const kept = report(monitor).detail?.slowRequests.length;
    await app.inject({ url: '/sessions/s-2/events' });
    // After it ended nothing new is recorded.
    expect(report(monitor).detail?.slowRequests).toHaveLength(kept!);
    expect(report(monitor).availability.requests).toBe(1);
  });

  // A report must answer without a window: what runs, since when, and what the
  // process uses now, and say plainly that its counters are empty by design.
  it('reports version, uptime and resources without a window, and that nothing was recorded', async () => {
    let clock = Date.parse('2026-11-25T14:00:00Z');
    const { app, monitor } = await serve({ now: () => new Date(clock), measuring: false });
    await app.inject({ url: '/sessions/s-1/events' });
    clock += 90_000;
    const idle = report(monitor);
    expect(idle.server).toMatchObject({ version: '9.9.9', uptimeSeconds: 90 });
    expect(idle.monitoring).toMatchObject({
      measurementEnabled: false,
      counters: 'none',
      measuringSince: null,
      measuredUntil: null,
      coveredSeconds: 0,
      detailMode: { active: false },
    });
    expect(idle.availability.requests).toBe(0);
    expect(idle.resources.rssBytes).toBeGreaterThan(0);
    expect(idle.resources.heapLimitBytes).toBeGreaterThan(0);
    // Never sampled: unknown, not zero.
    expect(idle.resources.eventLoopDelayMs).toBeNull();
  });

  // Nobody reads the monitoring settings when a window ends; the observers must
  // still stop, and the window's counters stay for the report taken afterwards.
  it('stops measuring when the window ends without any request, keeping what it counted', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-11-25T14:00:00Z'), toFake: ['setTimeout', 'Date'] });
    const monitor = createServerMonitor({ store: undefined, version: '9.9.9' });
    try {
      await monitor.control.startDetailMode(60, 'app');
      expect(report(monitor).monitoring).toMatchObject({
        counters: 'recording',
        measuringSince: '2026-11-25T14:00:00.000Z',
        measuredUntil: null,
      });
      vi.advanceTimersByTime(60 * 60_000);
      expect(report(monitor).monitoring).toMatchObject({
        counters: 'kept',
        measuredUntil: '2026-11-25T15:00:00.000Z',
        coveredSeconds: 3600,
      });
      expect(report(monitor).resources.eventLoopDelayMs).toBeNull();
    } finally {
      monitor.close();
      vi.useRealTimers();
    }
  });

  it('resumes a window that was still running when the server restarted', async () => {
    const stored = {
      measurementEnabled: false,
      detailUntil: new Date(Date.now() + 30 * 60_000),
      detailStartedBy: 'app',
    } as const;
    const store: MonitoringSettingsStore = {
      get: async () => stored,
      setMeasurementEnabled: async () => stored,
      setDetailMode: async () => stored,
    };
    const { app, monitor } = await serve({ store });
    await app.inject({ url: '/sessions/s-1/events' });
    expect(monitor.control.measuring).toBe(true);
    expect(report(monitor).monitoring).toMatchObject({
      counters: 'recording',
      detailMode: { active: true, startedBy: 'app' },
    });
    expect(report(monitor).availability.requests).toBe(1);
  });

  // Old slow requests in a new period would point the reader at a problem that
  // happened before it; a failed start must not throw the old evidence away.
  it('starts each detail period empty, whoever starts it, once the start is stored', async () => {
    let failWrites = false;
    let stored = { measurementEnabled: false, detailUntil: null, detailStartedBy: null } as never;
    const store: MonitoringSettingsStore = {
      get: async () => stored,
      setMeasurementEnabled: async () => stored,
      setDetailMode: async (until, startedBy) => {
        if (failWrites) throw new Error('database unavailable');
        return (stored = {
          measurementEnabled: false,
          detailUntil: until,
          detailStartedBy: startedBy,
        } as never);
      },
    };
    const { app, monitor } = await serve({ store });
    await monitor.control.startDetailMode(15, 'control');
    await app.inject({ url: '/sessions/s-1/events' });
    const before = monitor.metrics.slowRequests.length;
    expect(before).toBeGreaterThan(0);
    failWrites = true;
    await expect(monitor.control.startDetailMode(60, 'control')).rejects.toThrow();
    expect(monitor.metrics.slowRequests).toHaveLength(before);
    failWrites = false;
    await monitor.control.startDetailMode(60, 'control');
    expect(monitor.metrics.slowRequests).toHaveLength(0);
  });

  // A caller can put any text in the path; only sessions the server actually
  // served belong in the list Control reads with raw IDs.
  it('lists only sessions whose requests succeeded', async () => {
    const { app, monitor } = await serve();
    await app.inject({ url: '/sessions/s-1/events' });
    for (let index = 0; index < 5; index += 1)
      await app.inject({ url: `/sessions/unknown-${index}/events` });
    expect(monitor.report('raw').traffic.topSessions.map((entry) => entry.session)).toEqual([
      's-1',
    ]);
  });

  // Otherwise one caller cycling through invented versions with rejected
  // requests fills the series cap and real traffic lands in the overflow.
  it('labels rejected requests by client kind only', async () => {
    const { app, monitor } = await serve();
    for (let index = 0; index < 20; index += 1)
      await app.inject({
        url: `/sessions/unknown-${index}/events`,
        headers: { 'x-verity-client': `ios/9.${index}` },
      });
    expect(
      [...monitor.metrics.http.values()].filter((series) => series.statusClass === '4xx'),
    ).toEqual([expect.objectContaining({ client: 'ios', requests: 20 })]);
  });

  // Without the request's own context, every outbound call would read as
  // `background` and the route that causes it could not be found.
  it('attributes outbound calls to the route whose request made them', async () => {
    const upstream = Fastify();
    upstream.get('/data', async () => 'ok');
    await upstream.listen({ port: 0, host: '127.0.0.1' });
    try {
      const { port } = upstream.server.address() as { port: number };
      const instance = Fastify();
      const monitor = createServerMonitor({ store: undefined, version: '9.9.9' });
      installServerMonitoring(instance, monitor);
      instance.get('/projects/:id/status', async () => {
        await (await fetch(`http://127.0.0.1:${port}/data`)).text();
        await (await fetch(`http://127.0.0.1:${port}/data`)).text();
        return 'done';
      });
      await instance.ready();
      app = instance;
      await monitor.control.startDetailMode(15, 'app');
      await instance.inject({ url: '/projects/p-1/status' });
      const { externalCalls, detail } = monitor.report('hashed');
      expect(externalCalls.topCauses).toEqual([
        expect.objectContaining({
          target: 'internal',
          cause: 'GET /projects/:id/status',
          calls: 2,
          duplicates: 1,
        }),
      ]);
      expect(detail?.slowRequests).toEqual([
        expect.objectContaining({ route: '/projects/:id/status', externalCalls: 2 }),
      ]);
    } finally {
      await upstream.close();
    }
  });

  // A body is read from socket events outside the request's context, and a
  // GitHub reader opens a cause of its own: both must still count for the
  // request, or detail mode shows no outbound calls for mutation routes and
  // for exactly the GitHub-heavy routes it is meant to expose.
  it('keeps the request cause for bodies and nested readers', async () => {
    const upstream = Fastify();
    upstream.get('/data', async () => 'ok');
    await upstream.listen({ port: 0, host: '127.0.0.1' });
    try {
      const { port } = upstream.server.address() as { port: number };
      const instance = Fastify();
      const monitor = createServerMonitor({ store: undefined, version: '9.9.9' });
      installServerMonitoring(instance, monitor);
      instance.post('/projects/:id/sync', async () => {
        await (await fetch(`http://127.0.0.1:${port}/data`)).text();
        await withExternalCause('github:repository-status', async () => {
          await (await fetch(`http://127.0.0.1:${port}/data?reader`)).text();
        });
        return 'done';
      });
      await instance.listen({ port: 0, host: '127.0.0.1' });
      app = instance;
      await monitor.control.startDetailMode(15, 'app');
      const own = (instance.server.address() as { port: number }).port;
      await (
        await fetch(`http://127.0.0.1:${own}/projects/p-1/sync`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ payload: 'x'.repeat(100_000) }),
        })
      ).text();
      const { externalCalls, detail } = monitor.report('hashed');
      expect(externalCalls.topCauses.map((entry) => entry.cause)).toEqual(
        expect.arrayContaining(['POST /projects/:id/sync', 'github:repository-status']),
      );
      expect(detail?.slowRequests).toEqual([
        expect.objectContaining({ route: '/projects/:id/sync', externalCalls: 2 }),
      ]);
    } finally {
      await upstream.close();
    }
  });

  // GitHub does not charge a 304 against its rate limit. Without the count a
  // cause that revalidates looks as expensive as one that reads in full, and a
  // change that turns full reads into revalidations shows no effect at all.
  it('reports per target and cause how many calls were answered not modified', () => {
    const monitor = createServerMonitor({ store: undefined, version: '9.9.9' });
    for (const [cause, status] of [
      ['github:discovery', 304],
      ['github:discovery', 304],
      ['github:discovery', 200],
      ['github:other', 301],
    ] as const)
      monitor.metrics.recordExternal({
        target: 'github',
        cause,
        method: 'GET',
        status,
        durationMs: 5,
        duplicate: false,
        rateLimit: null,
      });
    const { externalCalls } = monitor.report('hashed');
    expect(externalCalls.byTarget).toEqual([
      expect.objectContaining({ target: 'github', calls: 4, notModified: 2 }),
    ]);
    expect(externalCalls.topCauses).toEqual([
      expect.objectContaining({ cause: 'github:discovery', calls: 3, notModified: 2 }),
      expect.objectContaining({ cause: 'github:other', calls: 1, notModified: 0 }),
    ]);
  });

  // Which GitHub reads spend the quota decides which to make less often: a
  // cause's check runs and its pull request lists are not the same lever.
  it('reports GitHub calls per cause and endpoint, most charged first', () => {
    const monitor = createServerMonitor({ store: undefined, version: '9.9.9' });
    const call = (cause: string, endpoint: string, status: number) =>
      monitor.metrics.recordExternal({
        target: 'github',
        cause,
        method: 'GET',
        status,
        durationMs: 5,
        duplicate: false,
        rateLimit: null,
        endpoint,
      });
    for (const status of [304, 304, 304, 200]) call('github:overview', 'pulls', status);
    for (const status of [200, 200, 304]) call('github:overview', 'check-runs', status);
    call('github:sweep', 'pulls', 304);
    expect(monitor.report('hashed').externalCalls.githubEndpoints).toEqual([
      { cause: 'github:overview', endpoint: 'check-runs', calls: 3, notModified: 1, charged: 2 },
      { cause: 'github:overview', endpoint: 'pulls', calls: 4, notModified: 3, charged: 1 },
      { cause: 'github:sweep', endpoint: 'pulls', calls: 1, notModified: 1, charged: 0 },
    ]);
  });

  it('accepts only the offered detail durations', async () => {
    const { app } = await serve();
    const response = await app.inject({
      method: 'PATCH',
      url: '/diagnostics/monitoring',
      payload: { detailMode: { minutes: 600 } },
    });
    expect(response.statusCode).toBe(400);
  });

  it('keeps stored settings: measurement off survives a restart', async () => {
    let stored = { measurementEnabled: false, detailUntil: null, detailStartedBy: null } as const;
    const store: MonitoringSettingsStore = {
      get: async () => stored,
      setMeasurementEnabled: async (enabled) =>
        (stored = { ...stored, measurementEnabled: enabled } as never),
      setDetailMode: async () => stored,
    };
    const { app, monitor } = await serve({ store });
    await app.inject({ url: '/sessions/s-1/events' });
    expect(monitor.control.measuring).toBe(false);
    expect(report(monitor).availability.requests).toBe(0);
  });

  it('serves the monitoring routes to administrators only', () => {
    for (const [method, url] of [
      ['GET', '/diagnostics/monitoring'],
      ['PATCH', '/diagnostics/monitoring'],
      ['GET', '/diagnostics/report'],
    ] as const)
      expect(pairedRoutePolicy(method, url)).toEqual({ kind: 'administrator' });
  });
});
