import { stat } from 'node:fs/promises';
import { BACKUP_RESERVE, type BackupDestination } from './destination.js';
import type { BackupOperationalAlerts } from './operational-alerts.js';

// Keep at most one read per metric pending on a stalled mount. Share the
// timeout too, so subsequent polls do not accumulate listeners on a hung read.
function boundedRead<T>(read: (destination: BackupDestination, root: string) => Promise<T>) {
  const pending = new WeakMap<BackupDestination, Promise<T | null>>();
  return (destination: BackupDestination, root: string) => {
    const active = pending.get(destination);
    if (active) return active;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const result = read(destination, root)
      .catch(() => null)
      .finally(() => {
        clearTimeout(timer);
        pending.delete(destination);
      });
    const work = Promise.race([
      result,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 1000);
      }),
    ]);
    pending.set(destination, work);
    return work;
  };
}
const capacityOf = boundedRead((destination) => destination.capacity());
const sharesDisk = boundedRead(async (destination, root) => {
  const [source, target] = await Promise.all([stat(root), stat(destination.pinnedPath() + '/.')]);
  // Different filesystems can still share a physical disk.
  return source.dev === target.dev ? true : null;
});
export async function manualCapacity(
  destination: BackupDestination,
  root: string,
  alerts: BackupOperationalAlerts,
) {
  const [capacity, shared] = await Promise.all([
    capacityOf(destination, root),
    sharesDisk(destination, root),
  ]);
  const sameDisk = capacity ? shared : null;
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
