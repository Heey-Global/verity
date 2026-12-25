import { stat } from 'node:fs/promises';
import { BACKUP_RESERVE, type BackupDestination } from './destination.js';
import type { BackupOperationalAlerts } from './operational-alerts.js';

export async function manualCapacity(
  destination: BackupDestination,
  root: string,
  alerts: BackupOperationalAlerts,
) {
  const capacity = await destination.capacity().catch(() => null);
  // Different filesystems can still share a physical disk.
  const sameDisk = capacity
    ? await Promise.all([stat(root), stat(destination.pinnedPath() + '/.')])
        .then(([source, target]) => (source.dev === target.dev ? true : null))
        .catch(() => null)
    : null;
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
