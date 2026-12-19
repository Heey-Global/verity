import {
  DEFAULT_SERVER_MONITORING_SETTINGS,
  type DetailModeStarter,
  type ServerMonitoringSettings,
} from '@verity/store';

/** The durations detail mode can run for, in minutes. */
export const DETAIL_MODE_MINUTES = [15, 60, 240] as const;
export type DetailModeMinutes = (typeof DETAIL_MODE_MINUTES)[number];

export interface MonitoringSettingsStore {
  get(): Promise<ServerMonitoringSettings>;
  setMeasurementEnabled(enabled: boolean): Promise<ServerMonitoringSettings>;
  setDetailMode(
    until: Date | null,
    startedBy: DetailModeStarter | null,
  ): Promise<ServerMonitoringSettings>;
}

export interface MonitoringState {
  measurementEnabled: boolean;
  detailMode: {
    active: boolean;
    until: string | null;
    startedBy: DetailModeStarter | null;
    remainingSeconds: number;
  };
}

/** Why measurement switched: the legacy switch, or a recording window starting or ending. */
export type MeasurementChangeCause = 'switch' | 'window';

/** setTimeout's largest delay; a later window end is re-armed when it fires. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** Holds the monitoring settings in memory, so a request reads two fields
 *  instead of the database. Writes go to the store first, then to memory.
 *
 *  Nothing is measured by default. A recording window (detail mode) turns
 *  measurement on by itself and a timer turns it off at the window's end, so
 *  the observers stop without any request arriving. `measurementEnabled` stays
 *  for older apps that still send the switch. */
export class MonitoringControl {
  private settings: ServerMonitoringSettings = { ...DEFAULT_SERVER_MONITORING_SETTINGS };
  /** The value last passed to `onMeasurementChange`; the defaults do not measure. */
  private announced = false;
  private windowEnd: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly store: MonitoringSettingsStore | undefined,
    private readonly now: () => number = Date.now,
    private readonly onMeasurementChange: (
      measuring: boolean,
      cause: MeasurementChangeCause,
    ) => void = () => undefined,
    /** A new detail period starts; runs only once the setting is stored. */
    private readonly onDetailStart: () => void = () => undefined,
  ) {}

  /** Loads the stored settings; without a store the defaults apply. A window
   *  still running from before a restart resumes measuring until its end. */
  async load(): Promise<void> {
    if (this.store === undefined) return;
    this.apply(await this.store.get(), 'window');
  }

  /** Counting runs while the legacy switch is on or a recording window is open. */
  get measuring(): boolean {
    return this.settings.measurementEnabled || this.detailActive;
  }

  /** A recording window is open while its deadline lies ahead. */
  get detailActive(): boolean {
    const until = this.settings.detailUntil;
    return until !== null && until.getTime() > this.now();
  }

  /** Cancels the window-end timer; the server is shutting down. */
  close(): void {
    if (this.windowEnd !== null) clearTimeout(this.windowEnd);
    this.windowEnd = null;
  }

  state(): MonitoringState {
    const active = this.detailActive;
    const until = this.settings.detailUntil;
    return {
      measurementEnabled: this.settings.measurementEnabled,
      detailMode: {
        active,
        until: active && until !== null ? until.toISOString() : null,
        startedBy: active ? this.settings.detailStartedBy : null,
        remainingSeconds:
          active && until !== null ? Math.ceil((until.getTime() - this.now()) / 1000) : 0,
      },
    };
  }

  /** Runs changes one after another, so memory ends with the row stored last. */
  private queue: Promise<unknown> = Promise.resolve();
  private serial<T>(change: () => Promise<T>): Promise<T> {
    const result = this.queue.then(change, change);
    this.queue = result.catch(() => undefined);
    return result;
  }

  setMeasurementEnabled(enabled: boolean): Promise<MonitoringState> {
    return this.serial(() => this.writeMeasurement(enabled));
  }

  startDetailMode(
    minutes: DetailModeMinutes,
    startedBy: DetailModeStarter,
  ): Promise<MonitoringState> {
    return this.serial(() => this.writeDetailStart(minutes, startedBy));
  }

  stopDetailMode(): Promise<MonitoringState> {
    return this.serial(() => this.writeDetailStop());
  }

  private async writeMeasurement(enabled: boolean): Promise<MonitoringState> {
    const next = this.store
      ? await this.store.setMeasurementEnabled(enabled)
      : { ...this.settings, measurementEnabled: enabled };
    this.apply(next, 'switch');
    return this.state();
  }

  private async writeDetailStart(
    minutes: DetailModeMinutes,
    startedBy: DetailModeStarter,
  ): Promise<MonitoringState> {
    const until = new Date(this.now() + minutes * 60_000);
    const next = this.store
      ? await this.store.setDetailMode(until, startedBy)
      : { ...this.settings, detailUntil: until, detailStartedBy: startedBy };
    this.onDetailStart();
    this.apply(next, 'window');
    return this.state();
  }

  private async writeDetailStop(): Promise<MonitoringState> {
    const next = this.store
      ? await this.store.setDetailMode(null, null)
      : { ...this.settings, detailUntil: null, detailStartedBy: null };
    this.apply(next, 'window');
    return this.state();
  }

  private apply(next: ServerMonitoringSettings, cause: MeasurementChangeCause): void {
    this.settings = next;
    this.sync(cause);
  }

  /** Announces a change of `measuring` and arms the timer for the window's end. */
  private sync(cause: MeasurementChangeCause): void {
    const measuring = this.measuring;
    if (measuring !== this.announced) {
      this.announced = measuring;
      this.onMeasurementChange(measuring, cause);
    }
    this.close();
    const until = this.settings.detailUntil;
    if (until === null || !this.detailActive) return;
    const delay = Math.min(MAX_TIMER_MS, Math.max(1, until.getTime() - this.now()));
    this.windowEnd = setTimeout(() => {
      this.windowEnd = null;
      this.sync('window');
    }, delay);
    this.windowEnd.unref();
  }
}
