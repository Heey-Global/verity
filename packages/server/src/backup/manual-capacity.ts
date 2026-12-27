import { stat } from 'node:fs/promises';
import { serverReserve } from './compact-space.js';
import { BACKUP_RESERVE, type BackupDestination } from './destination.js';
import type { BackupOperationalAlerts } from './operational-alerts.js';

// A different filesystem may still share the same physical disk.
export async function sharesServerDisk(destination: BackupDestination, root: string) {
  const source = await stat(root);
  const target = await stat(destination.pinnedPath() + '/.');
  return source.dev === target.dev ? true : null;
}

type Capacity = Awaited<ReturnType<BackupDestination['capacity']>>;
// Share both the read and its timeout until the underlying operation settles.
const pending = new WeakMap<BackupDestination, Promise<Capacity | null>>();
function capacityOf(destination: BackupDestination) {
  const active = pending.get(destination);
  if (active) return active;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = destination
    .capacity()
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
}
/** The room a capture insists on leaving free. */
export function captureReserve(capacity: Pick<Capacity, 'totalBytes'>, shared: boolean | null) {
  return BACKUP_RESERVE + (shared === true ? serverReserve(capacity.totalBytes) : 0n);
}
export async function manualCapacity(
  destination: BackupDestination,
  shared: boolean | null,
  alerts: BackupOperationalAlerts,
  startedAt = 0,
) {
  const capacity = await capacityOf(destination);
  const sameDisk = capacity ? shared : null;
  const bytes = alerts.requiredBytes();
  const at = alerts.estimateTime();
  const stale = !alerts.currentEstimate(startedAt);
  // So that a start is refused here and not after it has read everything.
  const reserve = capacity ? captureReserve(capacity, shared) : BACKUP_RESERVE;
  return {
    availableBytes: capacity?.availableBytes.toString() ?? null,
    estimate: at === null ? null : { bytes: bytes.toString(), at, stale },
    nearlyFull: capacity?.nearlyFull ?? false,
    insufficient: !!capacity && capacity.availableBytes < (stale ? 0n : bytes) + reserve,
    blocked: !!capacity && capacity.availableBytes < reserve,
    sameDisk,
  };
}
