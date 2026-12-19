import type { ServerMonitoringSettings } from '@verity/store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MonitoringControl,
  type MeasurementChangeCause,
  type MonitoringSettingsStore,
} from './monitoring-control.js';

// Two quick taps in the app send two PATCHes. If a slower write's snapshot
// landed in memory last, memory would disagree with the database until restart.
it('ends with the settings the store wrote last when changes overlap', async () => {
  let row: ServerMonitoringSettings = {
    measurementEnabled: true,
    detailUntil: null,
    detailStartedBy: null,
  };
  let releaseFirst!: () => void;
  const firstHeld = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let writes = 0;
  const store: MonitoringSettingsStore = {
    get: async () => row,
    setMeasurementEnabled: async (enabled) => {
      writes += 1;
      row = { ...row, measurementEnabled: enabled };
      const snapshot = row;
      // The row is read, but the answer arrives late.
      if (writes === 1) await firstHeld;
      return snapshot;
    },
    setDetailMode: async (until, startedBy) => {
      row = { ...row, detailUntil: until, detailStartedBy: startedBy };
      return row;
    },
  };
  const control = new MonitoringControl(store, () => 0);
  // Re-confirming measurement while detail mode starts: the confirmation's
  // snapshot predates the deadline and would arrive after it.
  const confirm = control.setMeasurementEnabled(true);
  const detail = control.startDetailMode(15, 'app');
  await new Promise((resolve) => setTimeout(resolve, 0));
  releaseFirst();
  await Promise.all([confirm, detail]);
  expect(row).toMatchObject({ measurementEnabled: true, detailStartedBy: 'app' });
  expect(control.state().detailMode).toMatchObject({ active: true, startedBy: 'app' });
  control.close();
});

// Nothing runs in the background: a person starts a recording window, it
// measures, and it stops by itself without any request arriving.
describe('recording window', () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse('2026-11-25T14:00:00Z') });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function control(store?: MonitoringSettingsStore) {
    const changes: [boolean, MeasurementChangeCause][] = [];
    const instance = new MonitoringControl(store, Date.now, (measuring, cause) => {
      changes.push([measuring, cause]);
    });
    return { control: instance, changes };
  }

  it('measures nothing by default', () => {
    const { control: idle, changes } = control();
    expect(idle.measuring).toBe(false);
    expect(idle.state()).toMatchObject({
      measurementEnabled: false,
      detailMode: { active: false },
    });
    expect(changes).toEqual([]);
  });

  it('turns measurement on when a window starts and off at its end on its own', async () => {
    const { control: watched, changes } = control();
    const state = await watched.startDetailMode(60, 'app');
    expect(state).toMatchObject({
      measurementEnabled: false,
      detailMode: { active: true, startedBy: 'app', remainingSeconds: 3600 },
    });
    expect(watched.measuring).toBe(true);
    expect(changes).toEqual([[true, 'window']]);
    vi.advanceTimersByTime(60 * 60_000 - 1);
    expect(changes).toHaveLength(1);
    // No request, no read: only the timer switches the observers off.
    vi.advanceTimersByTime(1);
    expect(changes).toEqual([
      [true, 'window'],
      [false, 'window'],
    ]);
    expect(watched.measuring).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ends at the replacing window, and at once when stopped', async () => {
    const { control: watched, changes } = control();
    await watched.startDetailMode(15, 'app');
    await watched.startDetailMode(60, 'app');
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(15 * 60_000);
    expect(changes).toEqual([[true, 'window']]);
    await watched.stopDetailMode();
    expect(changes).toEqual([
      [true, 'window'],
      [false, 'window'],
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resumes a window stored before a restart and ends it on time', async () => {
    const row: ServerMonitoringSettings = {
      measurementEnabled: false,
      detailUntil: new Date(Date.now() + 10 * 60_000),
      detailStartedBy: 'app',
    };
    const { control: restarted, changes } = control({
      get: async () => row,
      setMeasurementEnabled: async () => row,
      setDetailMode: async () => row,
    });
    await restarted.load();
    expect(changes).toEqual([[true, 'window']]);
    vi.advanceTimersByTime(10 * 60_000);
    expect(changes).toEqual([
      [true, 'window'],
      [false, 'window'],
    ]);
  });

  it('does not resume a window that ended while the server was down', async () => {
    const row: ServerMonitoringSettings = {
      measurementEnabled: false,
      detailUntil: new Date(Date.now() - 1),
      detailStartedBy: 'app',
    };
    const { control: restarted, changes } = control({
      get: async () => row,
      setMeasurementEnabled: async () => row,
      setDetailMode: async () => row,
    });
    await restarted.load();
    expect(restarted.measuring).toBe(false);
    expect(changes).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps measuring past the window while an older app left the switch on', async () => {
    const { control: legacy, changes } = control();
    await legacy.setMeasurementEnabled(true);
    await legacy.startDetailMode(15, 'control');
    vi.advanceTimersByTime(15 * 60_000);
    expect(legacy.measuring).toBe(true);
    expect(legacy.detailActive).toBe(false);
    expect(changes).toEqual([[true, 'switch']]);
  });

  it('cancels the window timer on close', async () => {
    const { control: closing, changes } = control();
    await closing.startDetailMode(60, 'app');
    closing.close();
    expect(vi.getTimerCount()).toBe(0);
    expect(changes).toEqual([[true, 'window']]);
  });
});
