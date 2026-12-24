import { cpus as cpuInfo, loadavg } from 'node:os';
import { monitorEventLoopDelay, performance, type EventLoopUtilization } from 'node:perf_hooks';

/** Why maintenance may not run sooner than its regular schedule. */
export const LOAD_REASONS = ['build', 'start', 'cpu', 'event-loop', 'unknown'] as const;
export type LoadReason = (typeof LOAD_REASONS)[number];
export type LoadCheck = { quiet: true } | { quiet: false; reason: LoadReason };

// Linux load includes tasks waiting for I/O. Allow the observed 5.69 on four
// CPUs, but defer at 6. Use the host CPU inventory alongside host load, since
// availableParallelism can be limited by process affinity or container quotas.
const CPU_QUIET = 1.5;
/** Share of time the event loop may be busy between checks. */
// Leave 40% headroom while allowing ordinary background work. Delay
// independently vetoes a busy pause even below this provisional limit.
const EVENT_LOOP_QUIET = 0.6;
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

/** Starts begun and not yet ended, by begin time. */
const startsInFlight = new Map<symbol, number>();
/** A start this old is treated as ended: one that never reported back must not hold maintenance forever. */
const START_STALE_MS = 30 * 60_000;
/** Process-wide across runner wiring and storage maintenance. Release as soon as setup ends. */
export function beginSessionStart(at = Date.now()): () => void {
  const key = Symbol('start');
  startsInFlight.set(key, at);
  return () => {
    startsInFlight.delete(key);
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
      const now = (this.deps.now ?? Date.now)();
      if ((this.deps.inFlight ?? liveStarts)(now).length > 0) return 'start';
    } catch {
      return 'unknown';
    }
    return undefined;
  }

  private pauseMonitor: DelayMonitor | undefined;
  private lastPause: {
    measuredAt: string;
    utilization: number | null;
    p95Ms: number | null;
  } | null = null;

  diagnostics() {
    return {
      utilizationLimit: EVENT_LOOP_QUIET,
      p95LimitMs: EVENT_LOOP_PRESSURE_MS,
      lastPause: this.lastPause,
    };
  }

  cancelPause(): void {
    this.utilization = undefined;
    try {
      this.pauseMonitor?.disable();
    } catch {
      // The interval is discarded even if the monitor cannot be stopped.
    }
    this.pauseMonitor = undefined;
  }

  /** Start both measurements after the scan has finished. */
  settle(): void {
    this.cancelPause();
    try {
      this.pauseMonitor = this.deps.delayMonitor
        ? this.deps.delayMonitor()
        : monitorEventLoopDelay({ resolution: 20 });
      if (this.pauseMonitor.enable() === false) this.cancelPause();
    } catch {
      this.cancelPause();
    }
    try {
      this.utilization = (this.deps.eventLoop ?? ((p) => performance.eventLoopUtilization(p)))();
    } catch {
      this.utilization = undefined;
    }
  }

  private finishPause() {
    let utilization: number | null = null;
    let p95Ms: number | null = null;
    try {
      if (this.utilization) {
        const sample = this.deps.eventLoop
          ? this.deps.eventLoop(this.utilization)
          : performance.eventLoopUtilization(this.utilization);
        if (
          sample.active >= 0 &&
          sample.idle >= 0 &&
          Number.isFinite(sample.active + sample.idle) &&
          sample.active + sample.idle > 0 &&
          sample.utilization >= 0 &&
          sample.utilization <= 1
        )
          utilization = sample.utilization;
      }
    } catch {
      /* Keep the independent delay reading. */
    }
    try {
      const monitor = this.pauseMonitor;
      if (monitor && Number.isSafeInteger(monitor.count) && monitor.count >= PRESSURE_MIN_SAMPLES) {
        const delay = monitor.percentile(95) / 1e6;
        if (Number.isFinite(delay) && delay > 0) p95Ms = delay;
      }
    } catch {
      /* Missing delay vetoes acceleration. */
    } finally {
      this.cancelPause();
    }
    this.lastPause = {
      measuredAt: new Date((this.deps.now ?? Date.now)()).toISOString(),
      utilization,
      p95Ms,
    };
    return this.lastPause;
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

  /** Consume the pause once, even when another signal vetoes the start. */
  check(): LoadCheck {
    try {
      const { utilization, p95Ms } = this.finishPause();
      const busy = this.busy();
      if (busy) return { quiet: false, reason: busy };
      const average = (this.deps.loadavg ?? loadavg)()[0];
      const cpus = this.deps.cpus ? this.deps.cpus() : cpuInfo().length;
      // A platform without load averages reports zeros: no signal, not idle.
      if (
        average === undefined ||
        !Number.isFinite(average) ||
        average <= 0 ||
        !Number.isInteger(cpus) ||
        cpus <= 0
      )
        return { quiet: false, reason: 'unknown' };
      if (average / cpus >= CPU_QUIET) return { quiet: false, reason: 'cpu' };
      if (utilization === null || p95Ms === null) return { quiet: false, reason: 'unknown' };
      if (utilization >= EVENT_LOOP_QUIET || p95Ms >= EVENT_LOOP_PRESSURE_MS)
        return { quiet: false, reason: 'event-loop' };
    } catch {
      return { quiet: false, reason: 'unknown' };
    }
    return { quiet: true };
  }
}
