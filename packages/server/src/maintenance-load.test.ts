import { describe, expect, it } from 'vitest';
import { MaintenanceLoad, beginSessionStart, type LoadReason } from './maintenance-load.js';

type Deps = Partial<ConstructorParameters<typeof MaintenanceLoad>[0]>;

function delay(count = 100, ms = 20) {
  return {
    enable: () => true,
    disable: () => true,
    reset: () => undefined,
    count,
    percentile: () => ms * 1e6,
  };
}

function load(overrides: Deps = {}) {
  let busy = 0;
  let idle = 0;
  return new MaintenanceLoad({
    builds: () => false,
    now: () => 1_000_000,
    loadavg: () => [0.2, 0.2, 0.2],
    cpus: () => 4,
    delayMonitor: () => delay(),
    // Each call advances: 10 ms busy per 1 s.
    eventLoop: (previous) => {
      busy += 10;
      idle += 990;
      const total = { active: busy, idle, utilization: busy / (busy + idle) };
      if (!previous) return total;
      const active = total.active - previous.active;
      const quiet = total.idle - previous.idle;
      return { active, idle: quiet, utilization: active / (active + quiet) };
    },
    inFlight: () => [],
    ...overrides,
  });
}

describe('maintenance load', () => {
  it('is quiet only after an event loop interval with all signals low', () => {
    const quiet = load();
    expect(quiet.check()).toEqual({ quiet: false, reason: 'unknown' });
    quiet.settle();
    expect(quiet.check()).toEqual({ quiet: true });
  });

  const cases: [string, Deps, LoadReason][] = [
    ['no build queue', { builds: () => undefined }, 'unknown'],
    [
      'a failing build queue',
      {
        builds: (): undefined => {
          throw new Error('x');
        },
      },
      'unknown',
    ],
    ['an active build', { builds: () => true }, 'build'],
    ['high delay', { delayMonitor: () => delay(100, 100) }, 'event-loop'],
    ['too few samples', { delayMonitor: () => delay(9) }, 'unknown'],
    ['invalid delay', { delayMonitor: () => delay(100, NaN) }, 'unknown'],
    [
      'failed monitor',
      {
        delayMonitor: () => {
          throw new Error('failed');
        },
      },
      'unknown',
    ],
    [
      'invalid utilization',
      { eventLoop: () => ({ active: 1, idle: 0, utilization: 1.1 }) },
      'unknown',
    ],
    ['no CPUs', { cpus: () => 0 }, 'unknown'],
    ['invalid CPU count', { cpus: () => Infinity }, 'unknown'],
    ['invalid load', { loadavg: () => [Infinity] }, 'unknown'],
    ['no load average', { loadavg: () => [0, 0, 0] }, 'unknown'],
    ['high load', { loadavg: () => [6, 2, 2] }, 'cpu'],
    [
      'a busy event loop',
      { eventLoop: () => ({ active: 1, idle: 1, utilization: 0.6 }) },
      'event-loop',
    ],
  ];
  it.each(cases)('is not quiet with %s', (_, overrides, reason) => {
    const busy = load(overrides);
    busy.settle();
    expect(busy.check()).toEqual({ quiet: false, reason });
  });

  it('judges only the interval after settle, leaving earlier work out', () => {
    let total = { active: 0, idle: 0, utilization: 0 };
    const quiet = load({
      eventLoop: (previous) => {
        if (!previous) return total;
        const active = total.active - previous.active;
        const idle = total.idle - previous.idle;
        return { active, idle, utilization: active / (active + idle) };
      },
    });
    // A scan keeps the loop busy, then a quiet pause follows.
    total = { active: 20_000, idle: 0, utilization: 1 };
    quiet.settle();
    total = { active: 149_000, idle: 171_000, utilization: 0 };
    expect(quiet.check()).toEqual({ quiet: true });
  });

  it('reports an unavailable delay separately from zero utilization', () => {
    const probe = load({
      delayMonitor: () => delay(0),
      eventLoop: () => ({ active: 0, idle: 1, utilization: 0 }),
    });
    probe.settle();
    expect(probe.check()).toEqual({ quiet: false, reason: 'unknown' });
    expect(probe.diagnostics().lastPause).toMatchObject({ utilization: 0, p95Ms: null });
  });

  it('counts a start in flight for longer than five minutes until it ends', () => {
    const now = 1_000_000;
    const probe = load({ inFlight: undefined });
    const end = beginSessionStart(now - 10 * 60_000);
    try {
      expect(probe.busy()).toBe('start');
      expect(probe.check()).toEqual({ quiet: false, reason: 'start' });
    } finally {
      end();
    }
    expect(probe.busy()).toBeUndefined();
    // A start that never reported back stops counting after 30 minutes.
    const lost = beginSessionStart(now - 31 * 60_000);
    expect(probe.busy()).toBeUndefined();
    lost();
  });

  it.each([3.78, 5.69])('allows load %s on four CPUs immediately after a start ends', (average) => {
    const probe = load({ inFlight: undefined, loadavg: () => [average] });
    probe.settle();
    const end = beginSessionStart(1_000_000);
    end();
    expect(probe.check()).toEqual({ quiet: true });
  });

  describe('pressure during a quiet run', () => {
    type Options = {
      /** Share of what the scan leaves that others take, for each window in turn. */
      foreign?: number[];
      /** The scan's own share of all CPU time per window. */
      own?: number;
      cpus?: number;
      /** Share of wall-clock CPU time the platform reports; the rest is iowait or steal. */
      reported?: number;
      p95Ms?: number;
      samples?: number;
      hostCpu?: Deps['hostCpu'];
      delayMonitor?: Deps['delayMonitor'];
    };
    function watched(options: Options = {}) {
      let clock = 0;
      let window = 0;
      const capacity = (options.cpus ?? 4) * 1_000;
      const own = options.own ?? 0.3;
      const monitor = {
        enabled: false,
        resets: 0,
        enable: () => (monitor.enabled = true),
        disable: () => (monitor.enabled = false),
        reset: () => void monitor.resets++,
        percentile: () => (options.p95Ms ?? 21) * 1e6,
        count: options.samples ?? 50,
      };
      const share = (i: number) => options.foreign?.[Math.min(i, options.foreign.length - 1)] ?? 0;
      const probe = load({
        now: () => clock,
        hostCpu:
          options.hostCpu ??
          (() => {
            let busy = 0;
            for (let i = 0; i < window; i++) busy += (own + share(i) * (1 - own)) * capacity;
            return {
              busy,
              total: window * capacity * (options.reported ?? 1),
              count: options.cpus ?? 4,
            };
          }),
        ownCpu: () => own * capacity * window,
        delayMonitor: options.delayMonitor ?? (() => monitor),
      });
      const watch = probe.watch();
      return {
        monitor,
        // One window passes, then pressure is judged.
        pressure: () => {
          clock += 1_000;
          window++;
          return watch.pressure();
        },
        early: () => watch.pressure(),
        stop: () => watch.stop(),
      };
    }

    it.each([1, 2, 4])('leaves the scan’s own load out on %i CPUs', (cpus) => {
      // The scan uses most of the host, others a fifth of the rest, delay as when idle.
      const run = watched({ cpus, own: 0.85, foreign: [0.21], p95Ms: 24 });
      expect(run.monitor.enabled).toBe(true);
      for (let i = 0; i < 20; i++) expect(run.pressure()).toBeUndefined();
      expect(run.monitor.resets).toBe(20);
      run.stop();
      expect(run.monitor.enabled).toBe(false);
    });

    it('counts time missing from the reported total as left to others', () => {
      // The scan waits on storage: 62% of each window is iowait and not reported.
      // Judged against the reported total alone, others would hold 0.875.
      const run = watched({ own: 0.3, foreign: [0.1], reported: 0.38 });
      for (let i = 0; i < 5; i++) expect(run.pressure()).toBeUndefined();
    });

    it('takes a scan using every CPU of a small host as its own load', () => {
      const run = watched({ cpus: 1, own: 1, foreign: [0] });
      for (let i = 0; i < 5; i++) expect(run.pressure()).toBeUndefined();
    });

    it('ignores background work in the little a scan leaves on a small host', () => {
      // 95% the scan's, 80% of the remaining 5% others': 4% of all CPU time.
      const run = watched({ cpus: 1, own: 0.95, foreign: [0.8] });
      for (let i = 0; i < 5; i++) expect(run.pressure()).toBeUndefined();
    });

    it('pauses on real competition for a single CPU', () => {
      // Others take nearly everything the scan leaves, half of the CPU.
      const run = watched({ cpus: 1, own: 0.45, foreign: [0.9] });
      expect(run.pressure()).toBeUndefined();
      expect(run.pressure()).toBe('cpu');
    });

    it('pauses on foreign CPU load only once it holds for two windows', () => {
      // Four CPU-bound processes next to the scan, as measured.
      const run = watched({ own: 0.3, foreign: [0.85, 0.5, 0.83, 0.93] });
      expect(run.pressure()).toBeUndefined();
      expect(run.pressure()).toBeUndefined();
      expect(run.pressure()).toBeUndefined();
      expect(run.pressure()).toBe('cpu');
    });

    it('judges at most once per window', () => {
      const run = watched({ p95Ms: 150 });
      expect(run.early()).toBeUndefined();
      expect(run.pressure()).toBe('event-loop');
    });

    it.each([
      ['exceptional event loop delay', { p95Ms: 150 }, 'event-loop'],
      ['a loop too blocked to sample', { samples: 3 }, 'event-loop'],
      ['no CPU time reported', { hostCpu: () => ({ busy: 0, total: 0, count: 0 }) }, 'unknown'],
      [
        'CPU times that do not advance',
        { hostCpu: () => ({ busy: 0, total: 0, count: 4 }) },
        'unknown',
      ],
      [
        'failing CPU times',
        {
          hostCpu: () => {
            throw new Error('x');
          },
        },
        'unknown',
      ],
      [
        'no delay monitor',
        {
          delayMonitor: () => {
            throw new Error('x');
          },
        },
        'unknown',
      ],
    ] as [string, Options, LoadReason][])('reports %s', (_, options, reason) => {
      expect(watched(options).pressure()).toBe(reason);
    });
  });
});
