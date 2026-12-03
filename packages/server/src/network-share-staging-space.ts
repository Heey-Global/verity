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
  const active = volumes.get(dev) ?? new Set<Reservation>();
  const reservation = { bytes: 0n, freeSpaceFloor };
  volumes.set(dev, active);
  active.add(reservation);
  const release = () => {
    active.delete(reservation);
    if (active.size === 0 && volumes.get(dev) === active) volumes.delete(dev);
  };
  const resize = async (size: bigint) => {
    const previous = reservation.bytes;
    reservation.bytes = size;
    try {
      const capacity = await statfs(directory, { bigint: true });
      let total = 0n;
      let floor = 0n;
      for (const entry of active) {
        total += entry.bytes;
        if (entry.freeSpaceFloor > floor) floor = entry.freeSpaceFloor;
      }
      if (capacity.bavail * capacity.bsize < total + floor)
        throw new ControlPlaneSessionToolError(
          'Insufficient server disk space to stage the NAS operation.',
        );
    } catch (error) {
      reservation.bytes = previous;
      throw error;
    }
  };
  try {
    await resize(initialBytes);
  } catch (error) {
    release();
    throw error;
  }
  return { resize, release };
}
