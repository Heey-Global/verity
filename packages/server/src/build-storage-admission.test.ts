import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  admissionCovered,
  admissionRefusal,
  admissionRequiredBytes,
  reserveBuildStorage,
  type AdmissionFigures,
} from './build-storage-admission.js';
import { isBuildStorageCapacityRefusal } from './build-storage-capacity-error.js';

const GiB = 1024 ** 3;
const figures: AdmissionFigures = {
  availableBytes: 43 * GiB,
  freeInodes: 51_475_107,
  requestedBytes: 18 * GiB,
  activeBuildBytes: 0,
  unresolvedBytes: 0,
  unresolvedAttempts: [],
  dependencyBytes: 24 * GiB,
  dependencyInodes: 1_000_000,
  reserveBytes: 10 * GiB,
  requiredInodes: 2_000_000,
};

/** The pattern the shipped dependency helper recognizes a capacity refusal by. */
function helperRefusalPattern(): RegExp {
  const helper = readFileSync(
    new URL('../../../agent-seed/bin/verity-dependency-storage.mjs', import.meta.url),
    'utf8',
  );
  const source = /\/(\^Build storage admission rejected:.*?)\/u\.test\(/su.exec(helper)?.[1];
  if (source === undefined) throw new Error('The helper no longer matches the refusal text');
  return new RegExp(source, 'u');
}

describe('build storage admission figures', () => {
  it('counts every reservation once and compares against measured capacity', () => {
    expect(admissionRequiredBytes(figures)).toBe(42 * GiB);
    expect(admissionCovered(figures)).toBe(false);
    expect(admissionCovered({ ...figures, availableBytes: 52 * GiB })).toBe(true);
    expect(admissionCovered({ ...figures, availableBytes: 52 * GiB - 1 })).toBe(false);
    expect(admissionCovered({ ...figures, availableBytes: 52 * GiB, freeInodes: 1_999_999 })).toBe(
      false,
    );
  });

  it('keeps the sentence shipped helpers classify a refusal by', () => {
    // Helpers in running sandboxes are older than the Server. If this sentence
    // moves, they report a full disk as an unknown broker failure and record no
    // storage reason for waiting sessions.
    const refusal = admissionRefusal({
      ...figures,
      activeBuildBytes: 4 * GiB,
      unresolvedBytes: 8 * GiB,
      unresolvedAttempts: ['attempt-a'],
    });
    expect(refusal.message).toMatch(helperRefusalPattern());
    expect(isBuildStorageCapacityRefusal(refusal)).toBe(true);
  });

  it('names each part of the estimated growth separately', () => {
    const message = admissionRefusal(
      {
        ...figures,
        activeBuildBytes: 4 * GiB,
        unresolvedBytes: 8 * GiB,
        unresolvedAttempts: ['attempt-a'],
      },
      ' Data volume breakdown follows.',
    ).message;
    expect(message).toContain('requires 54 GiB estimated growth plus 10 GiB reserve');
    expect(message).toContain(
      'Estimated growth: 18 GiB for this operation, 4 GiB for the image build in progress, 8 GiB for earlier build attempts, 24 GiB for dependency operations.',
    );
    expect(message).toContain(`Dependency operations hold ${String(24 * GiB)} bytes`);
    expect(message).toContain('held by 1 earlier build attempt(s)');
    expect(message.endsWith(' Data volume breakdown follows.')).toBe(true);
  });

  it('omits the breakdown when the operation is the only reservation', () => {
    const message = admissionRefusal({
      ...figures,
      dependencyBytes: 0,
      dependencyInodes: 0,
    }).message;
    expect(message).toContain('requires 18 GiB estimated growth');
    expect(message).not.toContain('Estimated growth:');
    expect(message).not.toContain('Dependency operations hold');
  });
});

describe('reserving build storage', () => {
  it('names its inputs only for a build without cache', async () => {
    const lease = { reserveBuild: vi.fn(), reserveBuildWithReclamation: vi.fn(async () => {}) };
    await reserveBuildStorage(lease, 8 * GiB, 'verity-devc-site:1', true);
    await reserveBuildStorage(lease, 8 * GiB, 'verity-devc-site:1', false);
    // A cached build's growth depends on the cache, not on its tag: recording
    // it would admit a later uncached build of the same tag for a cache hit's peak.
    expect(lease.reserveBuildWithReclamation.mock.calls).toEqual([
      [8 * GiB, 'verity-devc-site:1 no-cache'],
      [8 * GiB, undefined],
    ]);
    expect(lease.reserveBuild).not.toHaveBeenCalled();
  });

  it('reserves directly on a lease that cannot reclaim', async () => {
    const lease = { reserveBuild: vi.fn() };
    await reserveBuildStorage(lease, undefined, 'tag', true);
    expect(lease.reserveBuild).toHaveBeenCalledWith(undefined, 'tag no-cache');
  });
});
