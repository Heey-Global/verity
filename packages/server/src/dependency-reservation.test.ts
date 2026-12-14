import { describe, expect, it } from 'vitest';
import { buildStoragePolicy } from './build-storage-policy.js';
import { dependencyReservation } from './dependency-capacity.js';

const GiB = 1024 ** 3;
const policy = buildStoragePolicy({});

describe('dependency reservations', () => {
  it('holds a preparation without a measurement at the conservative fallback', () => {
    // A helper that predates measurements sends zeros.
    expect(
      dependencyReservation({ kind: 'dependency-prepare', bytes: 0, inodes: 0 }, policy),
    ).toEqual({ bytes: 24 * GiB, inodes: 1_000_000 });
    // One figure alone is not a measurement.
    expect(
      dependencyReservation({ kind: 'dependency-prepare', bytes: 3 * GiB, inodes: 0 }, policy),
    ).toEqual({ bytes: 24 * GiB, inodes: 1_000_000 });
    expect(
      dependencyReservation({ kind: 'dependency-prepare', bytes: 0, inodes: 90_000 }, policy),
    ).toEqual({ bytes: 24 * GiB, inodes: 1_000_000 });
  });

  it('reserves what a measured preparation asks for', () => {
    expect(
      dependencyReservation(
        { kind: 'dependency-prepare', bytes: 3 * GiB, inodes: 130_000 },
        policy,
      ),
    ).toEqual({ bytes: 3 * GiB, inodes: 130_000 });
    // A measurement above the fallback is believed as well.
    expect(
      dependencyReservation(
        { kind: 'dependency-prepare', bytes: 40 * GiB, inodes: 2_000_000 },
        policy,
      ),
    ).toEqual({ bytes: 40 * GiB, inodes: 2_000_000 });
  });

  it('raises a small measurement to the floor instead of back to the fallback', () => {
    // Most installations measure well under the floor. Sending them back to
    // 24 GiB would keep exactly the reservation that refused builds on hosts
    // with room to spare.
    expect(
      dependencyReservation(
        { kind: 'dependency-prepare', bytes: 300 * 1024 ** 2, inodes: 20_000 },
        policy,
      ),
    ).toEqual({ bytes: 2 * GiB, inodes: 50_000 });
    // The figures come from the sandbox: an understated one reserves the floor too.
    expect(
      dependencyReservation({ kind: 'dependency-prepare', bytes: 1, inodes: 1 }, policy),
    ).toEqual({ bytes: 2 * GiB, inodes: 50_000 });
  });

  it('never lets the floor exceed a fallback configured below it', () => {
    const small = buildStoragePolicy({ VERITY_DEPENDENCY_ESTIMATE_GIB: '1' });
    expect(
      dependencyReservation({ kind: 'dependency-prepare', bytes: 1, inodes: 1 }, small).bytes,
    ).toBe(GiB);
  });

  it('leaves measured copies exact', () => {
    for (const kind of ['dependency-copy', 'dependency-private'] as const)
      expect(dependencyReservation({ kind, bytes: 0, inodes: 0 }, policy)).toEqual({
        bytes: 0,
        inodes: 0,
      });
  });

  it('configures the preparation fallback separately from the build fallback', () => {
    expect(buildStoragePolicy({}).dependencyEstimateBytes).toBe(24 * GiB);
    expect(buildStoragePolicy({ VERITY_BUILD_ESTIMATE_GIB: '30' }).dependencyEstimateBytes).toBe(
      30 * GiB,
    );
    const configured = buildStoragePolicy({
      VERITY_BUILD_ESTIMATE_GIB: '30',
      VERITY_DEPENDENCY_ESTIMATE_GIB: '6',
    });
    expect(configured.estimateBytes).toBe(30 * GiB);
    expect(
      dependencyReservation({ kind: 'dependency-prepare', bytes: 0, inodes: 0 }, configured).bytes,
    ).toBe(6 * GiB);
    expect(() => buildStoragePolicy({ VERITY_DEPENDENCY_ESTIMATE_GIB: '0' })).toThrow(
      'Invalid VERITY_DEPENDENCY_ESTIMATE_GIB',
    );
  });
});
