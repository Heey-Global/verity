import { describe, expect, it } from 'vitest';
import { MaintenanceLoad, type LoadReason } from './maintenance-load.js';

type Deps = Partial<ConstructorParameters<typeof MaintenanceLoad>[0]>;

function load(overrides: Deps = {}) {
  let busy = 0;
  let idle = 0;
  return new MaintenanceLoad({
    builds: () => ({ waiting: 0 }),
    now: () => 1_000_000,
    loadavg: () => [0.2, 0.2, 0.2],
    cpus: () => 4,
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
    lastStart: () => undefined,
    ...overrides,
  });
}

describe('maintenance load', () => {
  it('is quiet only after an event loop interval with all signals low', () => {
    const quiet = load();
    expect(quiet.check()).toEqual({ quiet: false, reason: 'unknown' });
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
    ['a running build', { builds: () => ({ holder: {}, waiting: 0 }) }, 'build'],
    ['a waiting build', { builds: () => ({ waiting: 1 }) }, 'build'],
    ['a recent start', { lastStart: () => 1_000_000 - 60_000 }, 'start'],
    ['no load average', { loadavg: () => [0, 0, 0] }, 'unknown'],
    ['high load', { loadavg: () => [2, 2, 2] }, 'cpu'],
    [
      'a busy event loop',
      { eventLoop: () => ({ active: 1, idle: 1, utilization: 0.5 }) },
      'event-loop',
    ],
  ];
  it.each(cases)('is not quiet with %s', (_, overrides, reason) => {
    const busy = load(overrides);
    busy.check();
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
    total = { active: 23_000, idle: 297_000, utilization: 0 };
    expect(quiet.check()).toEqual({ quiet: true });
  });

  it('forgets a start after five minutes', () => {
    const quiet = load({ lastStart: () => 1_000_000 - 5 * 60_000 });
    quiet.check();
    expect(quiet.check()).toEqual({ quiet: true });
    expect(quiet.busy()).toBeUndefined();
  });
});
