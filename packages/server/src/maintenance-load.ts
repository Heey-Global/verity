import { availableParallelism, loadavg } from 'node:os';
import { performance, type EventLoopUtilization } from 'node:perf_hooks';

/** Why maintenance may not run sooner than its regular schedule. */
export const LOAD_REASONS = ['build', 'start', 'cpu', 'event-loop', 'unknown'] as const;
export type LoadReason = (typeof LOAD_REASONS)[number];
export type LoadCheck = { quiet: true } | { quiet: false; reason: LoadReason };

/** Load per CPU (one-minute average) below which the host counts as quiet. */
const CPU_QUIET = 0.5;
/** Share of time the event loop may be busy between checks. */
const EVENT_LOOP_QUIET = 0.3;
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
