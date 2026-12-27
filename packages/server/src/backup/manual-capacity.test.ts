import { expect, it } from 'vitest';
import type { BackupDestination } from './destination.js';
import { manualCapacity } from './manual-capacity.js';
import type { BackupOperationalAlerts } from './operational-alerts.js';

const gib = 1024n ** 3n;
const check = (availableBytes: bigint, shared: boolean | null, estimate = 0n, fresh = true) =>
  manualCapacity(
    {
      capacity: async () => ({
        availableBytes,
        totalBytes: 100n * gib,
        nearlyFull: availableBytes < 10n * gib,
      }),
    } as unknown as BackupDestination,
    shared,
    {
      requiredBytes: () => estimate,
      estimateTime: () => 1,
      currentEstimate: () => fresh,
    } as unknown as BackupOperationalAlerts,
  );

it('refuses a start the capture itself would refuse on the disk of the server', async () => {
  expect(await check(5n * gib, true)).toMatchObject({ blocked: true, insufficient: true });
  expect(await check(6n * gib, true)).toMatchObject({ blocked: false, insufficient: false });
  expect(await check(6n * gib, true, 2n * gib)).toMatchObject({
    blocked: false,
    insufficient: true,
  });
  // A disk of its own may fill up.
  expect(await check(gib, null)).toMatchObject({ blocked: false, insufficient: false });
});

it('displays a stale estimate without using it for a space warning', async () => {
  expect(await check(6n * gib, true, 100n * gib, false)).toMatchObject({
    blocked: false,
    insufficient: false,
    estimate: { stale: true },
    nearlyFull: true,
  });
});
