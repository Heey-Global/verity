import type { ManagedDevServerInstanceRecord, ProjectRecord } from '@verity/store';
import type { ListeningProcess } from './listening-ports.js';
import type { ManagedDevServerRuntime } from './managed-dev-server-options.js';

/** How long supervision may rely on the scan that last showed a server healthy. */
export const MANAGED_LISTING_REUSE_MS = 10_000;

interface Listing {
  /** When the scan began: what it shows is never newer than that. */
  at: number;
  processes: ListeningProcess[];
}

/**
 * Scans supervision can rely on again. Each scan starts several `docker exec`
 * processes, and supervision passes every two seconds, so scanning on each pass
 * for servers that simply keep running is a permanent load per project.
 *
 * Only a healthy result is reused, and it never renews the liveness evidence
 * beyond the time of its scan. The sandbox's listener watcher reports a changed
 * socket through a new scan, which drops what is held here, so a crash is still
 * noticed on the next pass; without a watcher it is noticed when this expires.
 */
export class ManagedServerListings {
  private readonly held = new Map<string, Map<string, Listing>>();

  constructor(private readonly now: () => number) {}

  /**
   * One supervision pass over a project. Each container is scanned at most once,
   * and with `reuse` not at all while a held scan shows the instance healthy.
   */
  pass(
    project: ProjectRecord,
    runtime: Pick<ManagedDevServerRuntime, 'listListeningProcesses'>,
    reuse: boolean,
  ): (target: ProjectRecord, instance: ManagedDevServerInstanceRecord) => Promise<Listing> {
    const scans = new Map<string, Promise<Listing>>();
    return async (target, instance) => {
      const { containerName } = target;
      const held = reuse ? this.healthy(project.id, containerName, instance) : undefined;
      if (held) return held;
      let scan = scans.get(containerName);
      if (scan === undefined) {
        // Cached discovery must never renew the activity-evidence lease.
        let found = runtime.listListeningProcesses(target, { fresh: true });
        if (containerName !== project.containerName) found = found.catch(() => []);
        scan = this.hold(project.id, containerName, found);
        scans.set(containerName, scan);
      }
      return scan;
    };
  }

  private async hold(
    projectId: string,
    containerName: string,
    found: Promise<ListeningProcess[]>,
  ): Promise<Listing> {
    const at = this.now();
    const listing = { at, processes: await found };
    const project = this.held.get(projectId) ?? new Map<string, Listing>();
    this.held.set(projectId, project.set(containerName, listing));
    return listing;
  }

  private healthy(
    projectId: string,
    containerName: string,
    instance: ManagedDevServerInstanceRecord,
  ): Listing | undefined {
    const listing = this.held.get(projectId)?.get(containerName);
    // A restarted server keeps its port, so the scan may show the run before it.
    // It is 'starting' until a scan of its own finds it, which replaces this one.
    if (!listing || instance.state !== 'running') return undefined;
    const age = this.now() - listing.at;
    if (age < 0 || age >= MANAGED_LISTING_REUSE_MS) return undefined;
    return listing.processes.some(
      (process) => process.instanceId === instance.id && process.port === instance.sandboxPort,
    )
      ? listing
      : undefined;
  }

  drop(projectId: string): void {
    this.held.delete(projectId);
  }
}
