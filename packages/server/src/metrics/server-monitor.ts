import { updaterMaintenanceReport } from '../self-update/server-update-controller.js';
import type { FastifyInstance } from 'fastify';
import type { WebSocket } from 'ws';
import { z } from 'zod';
import { buildDiagnosticReport, type DiagnosticReport } from './diagnostic-report.js';
import { ExternalCallObserver } from './external-calls.js';
import { observeHttp } from './http-observer.js';
import { observeLiveSocket } from './live-observer.js';
import {
  DETAIL_MODE_MINUTES,
  MonitoringControl,
  type MonitoringSettingsStore,
  type MonitoringState,
} from './monitoring-control.js';
import { ProcessSampler } from './process-sampler.js';
import { ServerMetrics } from './server-metrics.js';

export interface ServerMonitor {
  readonly metrics: ServerMetrics;
  readonly control: MonitoringControl;
  observeLiveSocket(
    socket: WebSocket,
    headers: Record<string, string | string[] | undefined>,
  ): void;
  report(sessionIds: 'hashed' | 'raw'): DiagnosticReport;
  /** Records the startup count of sessions outside a project other than Verity Control. */
  noteSessionsWithoutProject(count: number): void;
  /** Records how many sessions without a project startup gave to Verity Control. */
  noteSessionsAdoptedIntoControl(count: number): void;
  /** Stops the window timer, the event-loop sampler and outbound observation; the server is shutting down. */
  close(): void;
}

export function createServerMonitor(options: {
  store: MonitoringSettingsStore | undefined;
  version: string;
  now?: () => Date;
}): ServerMonitor {
  const now = options.now ?? (() => new Date());
  const startedAt = now();
  const metrics = new ServerMetrics(now);
  const sampler = new ProcessSampler();
  const outbound = new ExternalCallObserver((call) => metrics.recordExternal(call));
  // The span the counters cover; null until something was measured.
  let period: { since: Date; until: Date | null } | null = null;
  // A new measuring span starts from zero. A recording window that ends keeps
  // what it counted for the next report; the legacy switch turned off drops it.
  const control = new MonitoringControl(
    options.store,
    () => now().getTime(),
    (measuring, cause) => {
      if (measuring || cause === 'switch') metrics.reset();
      if (measuring) period = { since: metrics.since, until: null };
      else period = cause === 'switch' || period === null ? null : { ...period, until: now() };
      sampler.setActive(measuring, cause !== 'switch');
      outbound.setActive(measuring);
    },
    // Each detail period reports only its own slow requests, whoever starts it.
    () => {
      metrics.slowRequests = [];
    },
  );
  let sessionsWithoutProject: number | null = null;
  let sessionsAdoptedIntoControl: number | null = null;
  return {
    metrics,
    control,
    observeLiveSocket: (socket, headers) => observeLiveSocket(socket, headers, metrics, control),
    close: () => {
      control.close();
      sampler.setActive(false);
      outbound.setActive(false);
    },
    noteSessionsWithoutProject: (count) => {
      sessionsWithoutProject = count;
    },
    noteSessionsAdoptedIntoControl: (count) => {
      sessionsAdoptedIntoControl = count;
    },
    report: (sessionIds) =>
      buildDiagnosticReport({
        metrics,
        monitoring: control.state(),
        measuring: control.measuring,
        period,
        resources: sampler.sample(),
        server: { version: options.version, startedAt },
        dataQuality: { sessionsWithoutProject, sessionsAdoptedIntoControl },
        now: now(),
        sessionIds,
      }),
  };
}

const monitoringPatch = z.union([
  z.object({ measurementEnabled: z.boolean() }).strict(),
  z
    .object({
      detailMode: z.union([
        z.null(),
        z.object({ minutes: z.literal(DETAIL_MODE_MINUTES) }).strict(),
      ]),
    })
    .strict(),
]);

/**
 * Hooks the counters into every request and registers the administrator
 * routes the app uses: read and change the monitoring settings, and fetch the
 * diagnostic report. None of these routes is in the paired-route allowlist,
 * so the default administrator policy applies.
 */
export function installServerMonitoring(
  app: FastifyInstance,
  monitor: ServerMonitor,
  maintenance = () => updaterMaintenanceReport(),
): void {
  observeHttp(app, monitor.metrics, monitor.control);
  app.addHook('onClose', (_instance, done) => {
    monitor.close();
    done();
  });
  app.addHook('onReady', async () => {
    try {
      await monitor.control.load();
    } catch (error) {
      // The defaults (nothing measured, no recording window) stay in effect.
      app.log.warn({ err: error }, 'monitoring: settings could not be loaded; using defaults');
    }
  });

  app.get('/diagnostics/monitoring', async (_request, reply): Promise<MonitoringState> => {
    void reply.header('cache-control', 'no-store');
    return monitor.control.state();
  });

  app.patch('/diagnostics/monitoring', async (request, reply) => {
    void reply.header('cache-control', 'no-store');
    const parsed = monitoringPatch.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid request' });
    const patch = parsed.data;
    if ('measurementEnabled' in patch)
      return monitor.control.setMeasurementEnabled(patch.measurementEnabled);
    if (patch.detailMode === null) return monitor.control.stopDetailMode();
    return monitor.control.startDetailMode(patch.detailMode.minutes, 'app');
  });

  app.get('/diagnostics/report', async (_request, reply) => {
    void reply.header('cache-control', 'no-store');
    const report = monitor.report('hashed');
    const evidence = await maintenance().catch(() => undefined);
    return evidence ? { ...report, maintenance: evidence } : report;
  });
}
