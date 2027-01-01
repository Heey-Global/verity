import { randomUUID } from 'node:crypto';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { CompactProgress } from './compact-progress.js';
import type { CaptureStage } from './diagnostics.js';
import type { BackupKind } from './format.js';

const PROGRESS_INTERVAL_MS = 5 * 60 * 1000;
/** Stages alternate a few times per run; a fault that makes them flap must not fill the log. */
const MAX_STAGE_LINES = 50;

/**
 * What a capture is doing, for the server log. Progress lives in this process only, so
 * without these lines a run that a restart cut off leaves no trace of how far it came, and
 * an unresponsive server none of what it was busy with. Aggregates only: no path, no name.
 */
export class CaptureLog {
  private readonly run = randomUUID();
  private readonly started = performance.now();
  private readonly seconds = new Map<CaptureStage, number>();
  private readonly loop = monitorEventLoopDelay({ resolution: 20 });
  private readonly timer: NodeJS.Timeout;
  private current: CaptureStage = 'preparation';
  private since = this.started;
  private lines = 0;
  private ended = false;

  constructor(
    private readonly kind: BackupKind,
    private readonly progress: () => CompactProgress | undefined,
  ) {
    this.loop.enable();
    this.timer = setInterval(() => this.write('progress'), PROGRESS_INTERVAL_MS);
    this.timer.unref();
    this.write('started');
  }

  stage(stage: CaptureStage): void {
    if (this.ended || stage === this.current) return;
    this.settle();
    this.current = stage;
    if (++this.lines <= MAX_STAGE_LINES) this.write('stage');
  }

  end(outcome: 'complete' | 'incomplete' | 'interrupted' | 'failed'): void {
    if (this.ended) return;
    this.ended = true;
    clearInterval(this.timer);
    this.settle();
    this.write('ended', {
      outcome,
      stageSeconds: Object.fromEntries(
        Array.from(this.seconds, ([stage, seconds]) => [stage, Math.round(seconds)]),
      ),
    });
    this.loop.disable();
  }

  private settle(): void {
    const now = performance.now();
    const spent = (now - this.since) / 1000;
    this.seconds.set(this.current, (this.seconds.get(this.current) ?? 0) + spent);
    this.since = now;
  }

  private write(event: 'started' | 'stage' | 'progress' | 'ended', extra: object = {}): void {
    console.warn(
      JSON.stringify({
        event: 'backup-capture-' + event,
        run: this.run,
        kind: this.kind,
        stage: this.current,
        elapsedSeconds: Math.round((performance.now() - this.started) / 1000),
        ...this.progress()?.counters(),
        loopDelayP95Ms: Math.round(this.loop.percentile(95) / 1e6),
        loopDelayMaxMs: Math.round(this.loop.max / 1e6),
        rssBytes: process.memoryUsage.rss(),
        ...extra,
      }),
    );
    this.loop.reset();
  }
}
