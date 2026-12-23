import { availableParallelism, cpus as cpuInfo, loadavg } from 'node:os';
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
 * During a quiet run, the share of the CPU time the scan leaves that other work
 * takes, and that pauses the run once it holds for FOREIGN_CPU_WINDOWS windows in
 * a row. Host CPU time minus this process's own, so the scan's own load never
 * counts however few CPUs the host has; the one-minute load average is too slow
 * to react within a 20-second run. The threshold sits just below what four
 * CPU-bound processes took next to a scan on four CPUs (0.83-0.93 of what the
 * scan left, per one-second window). The scan's own reading could not be
 * calibrated here: in a gVisor sandbox the sandbox kernel's work for the scan is
 * not charged to the process, and a scan alone read anywhere from 0.21 to above
 * the threshold. There the load average reads zero, so no quiet run starts; on a
 * host whose kernel charges that work to the process it must be confirmed in
 * operation. A wrong pause only falls back to the regular spacing, which
 * `lastRun.cause` shows. The times are the host's, not the container's: other
 * containers on the same CPUs count as foreign, as they compete for them.
 */
const FOREIGN_CPU_PRESSURE = 0.8;
/**
 * Foreign work must also take this share of all CPU time: where the scan leaves
 * little, a little background work is a large share of the rest. Four
 * CPU-bound processes next to the scan took 0.66-0.78 of all CPU time.
 */
const FOREIGN_CPU_MIN_SHARE = 0.25;
const FOREIGN_CPU_WINDOWS = 2;

/**
 * Host CPU time in milliseconds over all CPUs: busy, and total (busy plus idle).
 * The total leaves out iowait, softirq and steal, so callers also bound it by
 * wall-clock time times `count`.
 */
function hostCpuTimes(): { busy: number; total: number; count: number } {
  let busy = 0;
  let total = 0;
  const info = cpuInfo();
  for (const { times } of info) {
    const used = times.user + times.nice + times.sys + times.irq;
    busy += used;
    total += used + times.idle;
  }
  return { busy, total, count: info.length };
}
function ownCpuMs(): number {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
}
/**
 * During a quiet run, the event loop delay (95th percentile) that pauses it.
 * Delay, not utilisation: the scan keeps the loop busy but yields between
 * entries. With the 20 ms sampling resolution used here, p95 per one-second
 * window read 21 ms when idle and at most 24 ms during a 20-second scan of
 * about 100,000 entries; 100 ms is four times that and still below what a
 * person notices in a reply.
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
      hostCpu?: () => { busy: number; total: number; count: number };
      ownCpu?: () => number;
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
    const hostCpu = this.deps.hostCpu ?? hostCpuTimes;
    const ownCpu = this.deps.ownCpu ?? ownCpuMs;
    let before:
      { host: { busy: number; total: number; count: number }; own: number; at: number } | undefined;
    let foreignWindows = 0;
    try {
      before = { host: hostCpu(), own: ownCpu(), at: now() };
    } catch {
      before = undefined;
    }
    return {
      pressure: () => {
        if (now() - judged < PRESSURE_WINDOW_MS) return undefined;
        judged = now();
        try {
          if (!before) return 'unknown';
          const after = { host: hostCpu(), own: ownCpu(), at: now() };
          const own = after.own - before.own;
          const reported = after.host.total - before.host.total;
          // Time spent waiting on storage or stolen by a hypervisor is missing from
          // the reported total; it was not taken by others either.
          const capacity = Math.max(reported, (after.at - before.at) * after.host.count);
          // What the scan left to others, and how much of it others took.
          const left = capacity - own;
          const foreign = after.host.busy - before.host.busy - own;
          before = after;
          // A platform that reports no CPU time gives no signal.
          if (!(reported > 0) || !Number.isFinite(foreign)) return 'unknown';
          // Nothing left means the scan itself used every CPU: its own load is no pressure.
          foreignWindows =
            left > 0 &&
            foreign / left >= FOREIGN_CPU_PRESSURE &&
            foreign / capacity >= FOREIGN_CPU_MIN_SHARE
              ? foreignWindows + 1
              : 0;
          if (foreignWindows >= FOREIGN_CPU_WINDOWS) return 'cpu';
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
