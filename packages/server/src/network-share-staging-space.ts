import { stat, statfs } from 'node:fs/promises';
import { ControlPlaneSessionToolError } from './session-handoff-tool.js';

type Reservation = { bytes: bigint; freeSpaceFloor: bigint };
const volumes = new Map<bigint, Set<Reservation>>();

export async function reserveNetworkShareStaging(
  directory: string,
  initialBytes: bigint,
  freeSpaceFloor: bigint,
) {
  const { dev } = await stat(directory, { bigint: true });
  const reservation = { bytes: 0n, freeSpaceFloor };
  const release = () => {
    const active = volumes.get(dev);
    if (!active) return;
    active.delete(reservation);
    if (active.size === 0) volumes.delete(dev);
  };
  const resize = async (size: bigint) => {
    const capacity = await statfs(directory, { bigint: true });
    // Check and commit together so concurrent requests count only accepted reservations.
    const active = volumes.get(dev) ?? new Set<Reservation>();
    let total = size;
    let floor = freeSpaceFloor;
    for (const entry of active) {
      if (entry !== reservation) total += entry.bytes;
      if (entry.freeSpaceFloor > floor) floor = entry.freeSpaceFloor;
    }
    if (capacity.bavail * capacity.bsize < total + floor)
      throw new ControlPlaneSessionToolError(
        'Insufficient server disk space to stage the NAS operation.',
      );
    reservation.bytes = size;
    active.add(reservation);
    volumes.set(dev, active);
  };
  await resize(initialBytes);
  return { resize, release };
}
