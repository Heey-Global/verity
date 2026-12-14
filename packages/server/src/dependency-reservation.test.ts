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
    // Figures too small to be a measured installation are not trusted either,
    // whichever of the two is implausible.
    expect(
      dependencyReservation({ kind: 'dependency-prepare', bytes: 3 * GiB, inodes: 12 }, policy),
    ).toEqual({ bytes: 24 * GiB, inodes: 1_000_000 });
    expect(
      dependencyReservation({ kind: 'dependency-prepare', bytes: 4096, inodes: 90_000 }, policy),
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
