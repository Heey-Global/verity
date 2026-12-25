import { stat } from 'node:fs/promises';
import { BACKUP_RESERVE, type BackupDestination } from './destination.js';
import type { BackupOperationalAlerts } from './operational-alerts.js';

async function inspect(destination: BackupDestination, root: string) {
  const capacity = await destination.capacity().catch(() => null);
  // Different filesystems can still share a physical disk.
  const sameDisk = capacity
    ? await Promise.all([stat(root), stat(destination.pinnedPath() + '/.')])
        .then(([source, target]) => (source.dev === target.dev ? true : null))
        .catch(() => null)
    : null;
  return { capacity, sameDisk };
}

// A disconnected mount can leave statfs pending. Share that one read across
// polls rather than filling the filesystem worker pool with abandoned requests.
const pending = new WeakMap<BackupDestination, ReturnType<typeof inspect>>();

export async function manualCapacity(
  destination: BackupDestination,
  root: string,
  alerts: BackupOperationalAlerts,
) {
  let work = pending.get(destination);
  if (!work) {
    // Cache the bounded result until the filesystem actually responds. Later
    // polls share the timeout too, without attaching listeners to a hung read.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = inspect(destination, root).finally(() => {
      clearTimeout(timer);
      pending.delete(destination);
    });
    work = Promise.race([
      read,
      new Promise<Awaited<ReturnType<typeof inspect>>>((resolve) => {
        timer = setTimeout(() => resolve({ capacity: null, sameDisk: null }), 1000);
      }),
    ]);
    pending.set(destination, work);
  }
  const { capacity, sameDisk } = await work;
  const bytes = alerts.requiredBytes();
  const at = alerts.estimateTime();
  return {
    availableBytes: capacity?.availableBytes.toString() ?? null,
    estimate: at === null ? null : { bytes: bytes.toString(), at },
    insufficient: !!capacity && capacity.availableBytes < bytes + BACKUP_RESERVE,
    blocked: !!capacity && capacity.availableBytes < BACKUP_RESERVE,
    sameDisk,
  };
}
