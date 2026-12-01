import type { ExternalObservation, ExternalTarget } from './external-calls.js';
import { LatencyHistogram } from './latency-histogram.js';

/**
 * The server's in-memory counters (ADR 0032). Nothing here is persisted or
 * sent anywhere; the diagnostic report reads it on demand.
 *
 * Labels are bounded by construction: routes are Fastify route templates (or
 * `(unmatched)`), clients come from `identifyClient`, statuses are classes.
 * Every map additionally has a hard cap, past which new keys fold into one
 * overflow entry, so a misbehaving client cannot grow memory without bound.
 */
export const MAX_HTTP_SERIES = 2_000;
export const MAX_SESSIONS = 1_000;
export const MAX_SLOW_REQUESTS = 50;
export const MAX_LIVE_CLIENTS = 50;
export const MAX_EXTERNAL_SERIES = 500;
export const OVERFLOW_ROUTE = '(other)';
/** GitHub cause and endpoint-kind rows kept; past it new causes fold. */
export const MAX_GITHUB_ENDPOINT_ROWS = 200;
/** Past a cap, every new key lands in this one series, whatever its labels. */
const OVERFLOW_CLIENT = '(other)';

export interface HttpObservation {
  method: string;
  route: string;
  client: string;
  status: number;
  durationMs: number;
  bytesIn: number;
  bytesOut: number;
  /** Whether the response body went out with a `content-encoding`. */
  compressed?: boolean | undefined;
  sessionId: string | null;
  requestId: string;
  /** Outbound calls this request made, for detail mode. */
  external?: { calls: number; durationMs: number } | undefined;
}

export interface HttpSeries {
  method: string;
  route: string;
  client: string;
  statusClass: string;
  requests: number;
  bytesIn: number;
  bytesOut: number;
  /** `304 Not Modified` answers: a conditional read the client already held. */
  notModified: number;
  /** Responses sent with a `content-encoding`. */
  compressed: number;
  latency: LatencyHistogram;
}

export interface SessionTraffic {
  requests: number;
  bytesOut: number;
}

export interface LiveSeries {
  client: string;
  opened: number;
  active: number;
  framesOut: number;
  bytesOut: number;
  framesIn: number;
  bytesIn: number;
  closedDurationMs: number;
  longestMs: number;
}

export interface SlowRequest {
  at: string;
  requestId: string;
  method: string;
  route: string;
  client: string;
  status: number;
  durationMs: number;
  bytesOut: number;
  externalCalls: number;
  externalMs: number;
}

export interface ExternalSeries {
  target: ExternalTarget;
  cause: string;
  method: string;
  statusClass: string;
  calls: number;
  failed: number;
  duplicates: number;
  /** Answered 304: a revalidation GitHub does not count against its rate limit. */
  notModified: number;
  latency: LatencyHistogram;
}

export interface GitHubEndpointRow {
  cause: string;
  endpoint: string;
  calls: number;
  /** Answered 304, which GitHub does not count against its rate limit. */
  notModified: number;
}

export interface RateLimitSeen {
  remaining: number;
  limit: number | null;
  at: string;
}

export class ServerMetrics {
  readonly http = new Map<string, HttpSeries>();
  readonly sessions = new Map<string, SessionTraffic>();
  readonly live = new Map<string, LiveSeries>();
  readonly external = new Map<string, ExternalSeries>();
  /** GitHub calls per cause and endpoint kind, kept apart from the series so
   * the endpoint fan-out cannot push other targets' causes past their cap. */
  readonly githubEndpoints = new Map<string, GitHubEndpointRow>();
  /** The last rate-limit headers each target returned. */
  readonly rateLimits = new Map<ExternalTarget, RateLimitSeen>();
  /** Detail mode only: the slowest requests, slowest first. */
  slowRequests: SlowRequest[] = [];
  droppedSessions = 0;
  since: Date;

  constructor(private readonly now: () => Date = () => new Date()) {
    this.since = now();
  }

  reset(): void {
    this.http.clear();
    this.sessions.clear();
    this.live.clear();
    this.external.clear();
    this.githubEndpoints.clear();
    this.rateLimits.clear();
    this.slowRequests = [];
    this.droppedSessions = 0;
    this.since = this.now();
  }

  recordHttp(observation: HttpObservation, detail: boolean): void {
    const statusClass = `${Math.floor(observation.status / 100)}xx`;
    let method = observation.method;
    let route = observation.route;
    let client = observation.client;
    let status = statusClass;
    let key = `${method} ${route} ${client} ${status}`;
    // Folding only the route would still let a caller mint a new series per
    // invented method, client version or status: fold every label, so the
    // overflow is one series however the labels vary.
    if (!this.http.has(key) && this.http.size >= MAX_HTTP_SERIES) {
      method = '*';
      route = OVERFLOW_ROUTE;
      client = OVERFLOW_CLIENT;
      status = '*';
      key = `${method} ${route} ${client} ${status}`;
    }
    let series = this.http.get(key);
    if (series === undefined) {
      series = {
        method,
        route,
        client,
        statusClass: status,
        requests: 0,
        bytesIn: 0,
        bytesOut: 0,
        notModified: 0,
        compressed: 0,
        latency: new LatencyHistogram(),
      };
      this.http.set(key, series);
    }
    series.requests += 1;
    series.bytesIn += observation.bytesIn;
    series.bytesOut += observation.bytesOut;
    if (observation.status === 304) series.notModified += 1;
    if (observation.compressed === true) series.compressed += 1;
    series.latency.observe(observation.durationMs);

    if (observation.sessionId !== null)
      this.recordSession(observation.sessionId, observation.bytesOut);
    if (detail) this.recordSlow(observation);
  }

  private recordSession(sessionId: string, bytesOut: number): void {
    let traffic = this.sessions.get(sessionId);
    if (traffic === undefined) {
      if (this.sessions.size >= MAX_SESSIONS) {
        this.droppedSessions += 1;
        return;
      }
      traffic = { requests: 0, bytesOut: 0 };
      this.sessions.set(sessionId, traffic);
    }
    traffic.requests += 1;
    traffic.bytesOut += bytesOut;
  }

  private recordSlow(observation: HttpObservation): void {
    const slowest = this.slowRequests;
    if (
      slowest.length >= MAX_SLOW_REQUESTS &&
      observation.durationMs <= slowest[slowest.length - 1]!.durationMs
    )
      return;
    slowest.push({
      at: this.now().toISOString(),
      requestId: observation.requestId,
      method: observation.method,
      route: observation.route,
      client: observation.client,
      status: observation.status,
      durationMs: Math.round(observation.durationMs),
      bytesOut: observation.bytesOut,
      externalCalls: observation.external?.calls ?? 0,
      externalMs: Math.round(observation.external?.durationMs ?? 0),
    });
    slowest.sort((a, b) => b.durationMs - a.durationMs);
    if (slowest.length > MAX_SLOW_REQUESTS) slowest.length = MAX_SLOW_REQUESTS;
  }

  recordExternal(observation: ExternalObservation): void {
    const statusClass =
      observation.status === 0 ? 'failed' : `${Math.floor(observation.status / 100)}xx`;
    let cause = observation.cause;
    let method = observation.method;
    let key = `${observation.target} ${cause} ${method} ${statusClass}`;
    // Targets and status classes are closed sets; past the cap the cause and
    // method fold, so the overflow stays one series per target and status.
    if (!this.external.has(key) && this.external.size >= MAX_EXTERNAL_SERIES) {
      cause = OVERFLOW_ROUTE;
      method = '*';
      key = `${observation.target} ${cause} ${method} ${statusClass}`;
    }
    let series = this.external.get(key);
    if (series === undefined) {
      series = {
        target: observation.target,
        cause,
        method,
        statusClass,
        calls: 0,
        failed: 0,
        duplicates: 0,
        notModified: 0,
        latency: new LatencyHistogram(),
      };
      this.external.set(key, series);
    }
    series.calls += 1;
    if (observation.status === 0 || observation.status >= 500 || observation.status === 429)
      series.failed += 1;
    if (observation.duplicate) series.duplicates += 1;
    if (observation.endpoint !== undefined) this.recordGitHubEndpoint(observation);
    if (observation.status === 304) series.notModified += 1;
    series.latency.observe(observation.durationMs);
    if (observation.rateLimit !== null)
      this.rateLimits.set(observation.target, {
        ...observation.rateLimit,
        at: this.now().toISOString(),
      });
  }

  private recordGitHubEndpoint(observation: ExternalObservation): void {
    const endpoint = observation.endpoint ?? 'other';
    let key = `${observation.cause} ${endpoint}`;
    let row = this.githubEndpoints.get(key);
    let cause = observation.cause;
    // Past the cap everything new folds into one row, whatever it names.
    if (row === undefined && this.githubEndpoints.size >= MAX_GITHUB_ENDPOINT_ROWS) {
      cause = OVERFLOW_ROUTE;
      key = OVERFLOW_ROUTE;
      row = this.githubEndpoints.get(key);
    }
    if (row === undefined) {
      row = {
        cause,
        endpoint: cause === OVERFLOW_ROUTE ? OVERFLOW_ROUTE : endpoint,
        calls: 0,
        notModified: 0,
      };
      this.githubEndpoints.set(key, row);
    }
    row.calls += 1;
    if (observation.status === 304) row.notModified += 1;
  }

  private liveSeries(label: string): LiveSeries {
    const client =
      this.live.has(label) || this.live.size < MAX_LIVE_CLIENTS ? label : OVERFLOW_CLIENT;
    let series = this.live.get(client);
    if (series === undefined) {
      series = {
        client,
        opened: 0,
        active: 0,
        framesOut: 0,
        bytesOut: 0,
        framesIn: 0,
        bytesIn: 0,
        closedDurationMs: 0,
        longestMs: 0,
      };
      this.live.set(client, series);
    }
    return series;
  }

  liveOpened(client: string): void {
    const series = this.liveSeries(client);
    series.opened += 1;
    series.active += 1;
  }

  liveFrame(client: string, direction: 'in' | 'out', bytes: number): void {
    const series = this.liveSeries(client);
    if (direction === 'out') {
      series.framesOut += 1;
      series.bytesOut += bytes;
    } else {
      series.framesIn += 1;
      series.bytesIn += bytes;
    }
  }

  liveClosed(client: string, durationMs: number): void {
    const series = this.liveSeries(client);
    series.active = Math.max(0, series.active - 1);
    series.closedDurationMs += durationMs;
    series.longestMs = Math.max(series.longestMs, durationMs);
  }
}
