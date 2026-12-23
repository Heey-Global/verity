import { availableParallelism, loadavg } from 'node:os';
import { monitorEventLoopDelay, performance, type EventLoopUtilization } from 'node:perf_hooks';

/** Why maintenance may not run sooner than its regular schedule. */
export const LOAD_REASONS = ['build', 'start', 'cpu', 'event-loop', 'unknown'] as const;
export type LoadReason = (typeof LOAD_REASONS)[number];
export type LoadCheck = { quiet: true } | { quiet: false; reason: LoadReason };

/** Load per CPU (one-minute average) below which the host counts as quiet. */
const CPU_QUIET = 0.5;
/** Share of time the event loop may be busy between checks. */
const EVENT_LOOP_QUIET = 0.3;
/**
 * During a quiet run, CPU pressure needs both: a one-minute load of at least
 * CPU_PRESSURE per CPU, and a rise since the run began that the run itself
 * cannot explain. Within 20 seconds the one-minute average moves at most
 * 1 - e^(-20/60) ≈ 0.2835 of the way to the run's own runnable count (every
 * libuv thread plus the main thread), so the run's own share is bounded by
 * OWN_RISE × that count; FOREIGN_MARGIN per CPU on top keeps a small host from
 * pausing on its own scan.
 */
const CPU_PRESSURE = 1.0;
const OWN_RISE = 1 - Math.exp(-20 / 60);
const FOREIGN_MARGIN = 0.5;
/**
 * During a quiet run, the event loop delay (95th percentile) that pauses it.
 * Delay, not utilisation: the scan keeps the loop busy but yields between
 * entries. Measured with a scan of 95,574 entries in 20 s, p95 stayed at
 * 11-12 ms and p99 at 18 ms, as when idle; 100 ms is five times that and still
 * below what a person notices in a reply.
 */
const EVENT_LOOP_PRESSURE_MS = 100;
/** Pressure is judged at most this often, over the delay sampled since the last judgement. */
const PRESSURE_WINDOW_MS = 1_000;
/** Delay samples a judgement needs; the monitor samples every 20 ms. */
const PRESSURE_MIN_SAMPLES = 10;

/** Event loop delay since the last reset, in nanoseconds; see `monitorEventLoopDelay`. */
export type DelayMonitor = {
  enable(): unknown;
  disable(): unknown;
  reset(): void;
  percentile(percentile: number): number;
  readonly count: number;
};

/** How long a session start keeps the host from counting as quiet. */
const START_QUIET_MS = 5 * 60_000;

let lastSessionStart: number | undefined;
/**
 * A session start began or ended. Process-wide: the Runner wiring that sees
 * starts is composed apart from storage maintenance, and a start seen by any
 * Server in the process only delays maintenance.
 */
export function noteSessionStart(at = Date.now()): void {
  lastSessionStart = at;
}
/** Starts begun and not yet ended, by begin time. */
const startsInFlight = new Map<symbol, number>();
/** A start this old is treated as ended: one that never reported back must not hold maintenance forever. */
const START_STALE_MS = 30 * 60_000;
/**
 * A start that counts as load until the returned function is called, however
 * long it takes; its end counts as a start of its own.
 */
export function beginSessionStart(at = Date.now()): () => void {
  noteSessionStart(at);
  const key = Symbol('start');
  startsInFlight.set(key, at);
  return () => {
    if (startsInFlight.delete(key)) noteSessionStart();
  };
}
function liveStarts(now: number): number[] {
  for (const [key, at] of startsInFlight)
    if (now - at >= START_STALE_MS) startsInFlight.delete(key);
  return [...startsInFlight.values()];
}

/**
 * Whether the Server is demonstrably quiet. Only an explicit `quiet` result
 * may speed maintenance up; a missing or failed signal is never quiet.
 */
export class MaintenanceLoad {
  private utilization: EventLoopUtilization | undefined;

  constructor(
    private readonly deps: {
      /** Whether a build of this Server is active; undefined when it has no build storage. */
      builds: () => boolean | undefined;
      now?: () => number;
      loadavg?: () => number[];
      cpus?: () => number;
      eventLoop?: (previous?: EventLoopUtilization) => EventLoopUtilization;
      lastStart?: () => number | undefined;
      /** Begin times of starts still in flight. */
      inFlight?: ((now: number) => number[]) | undefined;
      delayMonitor?: () => DelayMonitor;
    },
  ) {}

  /** Builds and starts only: cheap, and blind to the caller's own work. */
  busy(): LoadReason | undefined {
    try {
      const active = this.deps.builds();
      if (active === undefined) return 'unknown';
      if (active) return 'build';
    } catch {
      return 'unknown';
    }
    const now = (this.deps.now ?? Date.now)();
    const start = (this.deps.lastStart ?? (() => lastSessionStart))();
    if (start !== undefined && now - start < START_QUIET_MS) return 'start';
    if ((this.deps.inFlight ?? liveStarts)(now).length > 0) return 'start';
    return undefined;
  }

  /** Starts the event loop interval the next {@link check} judges, leaving earlier work out. */
  settle(): void {
    try {
      this.utilization = (this.deps.eventLoop ?? ((p) => performance.eventLoopUtilization(p)))();
    } catch {
      this.utilization = undefined;
    }
  }

  /**
   * Pressure while a quiet run works: exceptional CPU load or event loop delay,
   * judged at most once per {@link PRESSURE_WINDOW_MS}. A signal that cannot be
   * read counts as pressure, so the run pauses rather than continues blind.
   * Call `stop` when the run ends.
   */
  watch(): { pressure(): LoadReason | undefined; stop(): void } {
    const now = this.deps.now ?? Date.now;
    let monitor: DelayMonitor | undefined;
    try {
      monitor = (this.deps.delayMonitor ?? (() => monitorEventLoopDelay({ resolution: 20 })))();
      monitor.enable();
    } catch {
      monitor = undefined;
    }
    let judged = now();
    // The load the run started from, and the most its own threads can add.
    let base: number | undefined;
    try {
      const first = (this.deps.loadavg ?? loadavg)()[0];
      if (first !== undefined && first > 0) base = first;
    } catch {
      base = undefined;
    }
    const threads = (Number(process.env.UV_THREADPOOL_SIZE) || 4) + 1;
    return {
      pressure: () => {
        if (now() - judged < PRESSURE_WINDOW_MS) return undefined;
        judged = now();
        try {
          const average = (this.deps.loadavg ?? loadavg)()[0];
          const cpus = (this.deps.cpus ?? availableParallelism)();
          if (average === undefined || !(average > 0) || !(cpus > 0)) return 'unknown';
          if (base === undefined) return 'unknown';
          if (
            average / cpus >= CPU_PRESSURE &&
            average - base >= OWN_RISE * threads + FOREIGN_MARGIN * cpus
          )
            return 'cpu';
          if (!monitor) return 'unknown';
          // Too few samples means the loop could not even run the sampling timer.
          if (monitor.count < PRESSURE_MIN_SAMPLES) return 'event-loop';
          const p95 = monitor.percentile(95) / 1e6;
          monitor.reset();
          if (!Number.isFinite(p95)) return 'unknown';
          if (p95 >= EVENT_LOOP_PRESSURE_MS) return 'event-loop';
        } catch {
          return 'unknown';
        }
        return undefined;
      },
      stop: () => {
        try {
          monitor?.disable();
        } catch {
          /* nothing left to release */
        }
      },
    };
  }

  /** All signals; call it between runs, since the event loop share covers the time since the last call. */
  check(): LoadCheck {
    const busy = this.busy();
    if (busy) return { quiet: false, reason: busy };
    try {
      const average = (this.deps.loadavg ?? loadavg)()[0];
      const cpus = (this.deps.cpus ?? availableParallelism)();
      // A platform without load averages reports zeros: no signal, not idle.
      if (average === undefined || !(average > 0) || !(cpus > 0))
        return { quiet: false, reason: 'unknown' };
      if (average / cpus >= CPU_QUIET) return { quiet: false, reason: 'cpu' };
      const measure =
        this.deps.eventLoop ??
        ((previous?: EventLoopUtilization) => performance.eventLoopUtilization(previous));
      const total = measure();
      const previous = this.utilization;
      this.utilization = total;
      // The first check has no interval behind it.
      if (!previous) return { quiet: false, reason: 'unknown' };
      const share = measure(previous).utilization;
      if (!Number.isFinite(share)) return { quiet: false, reason: 'unknown' };
      if (share >= EVENT_LOOP_QUIET) return { quiet: false, reason: 'event-loop' };
    } catch {
      return { quiet: false, reason: 'unknown' };
    }
    return { quiet: true };
  }
}
