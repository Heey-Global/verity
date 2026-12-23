/** Where a running sandbox replacement or provision is. */
export type SandboxUpdatePhase = 'queued' | 'building' | 'applying';

export interface SandboxUpdateProgress {
  attemptId?: string;
  queue?: { position: number; total: number };
  eta?: number;
  phase: SandboxUpdatePhase;
  /** Builds ahead in this Server's build queue, the running one included.
   *  Only for `queued`; `null` when the queue did not say. */
  ahead: number | null;
  /** When this phase began, ms since the epoch. */
  since: number;
}

/** How often a mutation that has not settled is reported again. */
const SANDBOX_MUTATION_REPORT_INTERVAL_MS = 10 * 60_000;

/**
 * The phase of each project's in-flight sandbox mutation, for the update status
 * and for the watchdog that names a mutation which does not settle.
 *
 * In memory on purpose: it describes work this process is doing right now, and
 * after a restart there is none. The watchdog only reports — it never releases a
 * barrier, because an operation that is still running can still change Docker
 * state, and unlocking under it is how two replacements overlap.
 */
export class SandboxUpdateProgressTracker {
  private readonly phases = new Map<string, SandboxUpdateProgress>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly warn: (message: string) => void = console.warn,
  ) {}

  set(projectId: string, phase: SandboxUpdatePhase, ahead?: number): void {
    const previous = this.phases.get(projectId);
    // A build leaving the queue moves every build behind it one place up.
    if (previous?.phase === 'queued' && phase !== 'queued')
      for (const entry of this.phases.values())
        if (entry.phase === 'queued' && entry.ahead !== null && entry.ahead > 1) entry.ahead -= 1;
    this.phases.set(projectId, {
      phase,
      ahead: phase === 'queued' ? (ahead ?? null) : null,
      since: previous?.phase === phase ? previous.since : this.now(),
    });
  }

  clear(projectId: string): void {
    const previous = this.phases.get(projectId);
    if (previous?.phase === 'queued') this.set(projectId, 'building');
    this.phases.delete(projectId);
  }

  get(projectId: string): SandboxUpdateProgress | undefined {
    return this.phases.get(projectId);
  }

  snapshot(): ReadonlyMap<string, SandboxUpdateProgress> {
    return new Map([...this.phases].map(([id, entry]) => [id, { ...entry }]));
  }

  /**
   * Report `operation` every {@link SANDBOX_MUTATION_REPORT_INTERVAL_MS} until it
   * settles, naming the project, the phase and how long it has run, then forget
   * its phase. Returns `operation` unchanged.
   */
  watch<T>(
    projectId: string,
    label: string,
    operation: Promise<T>,
    intervalMs = SANDBOX_MUTATION_REPORT_INTERVAL_MS,
  ): Promise<T> {
    const started = this.now();
    const timer = setInterval(() => {
      const entry = this.phases.get(projectId);
      const minutes = Math.round((this.now() - started) / 60_000);
      const phase =
        entry === undefined
          ? 'phase unknown'
          : entry.phase === 'queued' && entry.ahead !== null
            ? `queued, ${String(entry.ahead)} build(s) ahead`
            : entry.phase;
      this.warn(
        `Sandbox ${label} for project ${projectId} has not finished after ${String(minutes)} min (${phase}); its lifecycle barrier stays held until it settles.`,
      );
    }, intervalMs);
    timer.unref?.();
    return operation.finally(() => {
      clearInterval(timer);
      this.clear(projectId);
    });
  }
}
