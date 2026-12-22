import { randomUUID } from 'node:crypto';
import type { SandboxUpdateProgress } from './sandbox-update-progress.js';
import type { BuildStorage } from './build-storage.js';

/** Only the replacement owner may release the mutation barrier. A superseding
 * request cancels preparation, then waits for cleanup even after an abort. */
export class SandboxAttempts {
  private readonly running = new Map<string, { id: string; controller: AbortController }>();
  private readonly superseded = new Set<string>();
  private readonly durations = new Map<string, number>();
  begin(project: string, id: string = randomUUID()): AbortSignal {
    const controller = new AbortController();
    this.running.set(project, { id, controller });
    return controller.signal;
  }
  id(project: string) {
    return this.running.get(project)?.id;
  }
  signal(project: string): AbortSignal | undefined {
    return this.running.get(project)?.controller.signal;
  }
  finish(project: string) {
    this.running.delete(project);
    this.superseded.delete(project);
  }
  completedBuild(project: string, ms: number) {
    this.durations.set(project, ms);
  }
  async override(
    project: string,
    id: string,
    phase: SandboxUpdateProgress['phase'] | undefined,
    owner: Promise<unknown> | undefined,
  ) {
    const attempt = this.running.get(project);
    if (!attempt || !owner || attempt.id !== id || this.superseded.has(project)) return false;
    this.superseded.add(project);
    if (phase !== 'applying') attempt.controller.abort();
    await owner.catch(() => undefined);
    return true;
  }
  snapshot(progress: ReadonlyMap<string, SandboxUpdateProgress>, storage?: BuildStorage) {
    const result = new Map<string, SandboxUpdateProgress>();
    for (const [project, attempt] of this.running) {
      const current = progress.get(project);
      if (!current) continue;
      const queue = current.phase === 'queued' ? storage?.queuePosition?.(project) : undefined;
      const duration = this.durations.get(project);
      const remaining =
        duration === undefined ? 0 : Math.ceil((duration - Date.now() + current.since) / 1000);
      result.set(project, {
        ...current,
        attemptId: attempt.id,
        ...(queue ? { queue, ahead: queue.position - 1 } : {}),
        ...(current.phase === 'building' && remaining > 0 ? { eta: remaining } : {}),
      });
    }
    return result;
  }
}
