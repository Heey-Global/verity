import { describe, expect, it } from 'vitest';
import { parseStorageShortfall } from '../packages/mobile/src/ui/sandboxNotice.js';
import { admissionRefusal } from '../packages/server/src/build-storage-admission.js';
import { afterReclamation } from '../packages/server/src/build-storage-capacity-error.js';
import {
  describeBuildCapacityReclamation,
  type DockerGcReport,
} from '../packages/server/src/docker-gc.js';

const GiB = 1024 ** 3;

// The Sandbox page reads its storage figures out of the server's refusal text.
// Nothing else ties the two together: reword the refusal, and the page silently
// falls back to "tap for details" with no figures, while every other test stays
// green. So the text is produced by the server's own code here, not restated.
describe('storage refusal as the app reads it', () => {
  const report: DockerGcReport = {
    observedAt: '2026-12-14T17:10:00.000Z',
    containersRemoved: ['verity-a', 'verity-b'],
    stoppedContainerPins: { images: 3, containers: 4, estimatedBytes: 12 * GiB },
    keptImageReasons: [],
    retainedContainers: [{ name: 'verity-c', reason: 'Project is active or changing state' }],
    imagesRemoved: ['verity-devc-a:1'],
    estimatedImageBytes: 9 * GiB,
    volumesRemoved: 0,
    builderVolumesRemoved: 0,
    relaysRemoved: [],
    buildCacheBytes: 2.5 * GiB,
    measuredFreeBytesDelta: 7 * GiB,
    lowDisk: false,
    errors: [],
  };

  it('yields every figure of a refusal that outlasted reclamation', () => {
    const refusal = afterReclamation(
      admissionRefusal(
        {
          availableBytes: 43 * GiB + 5,
          freeInodes: 51_475_107,
          requestedBytes: 18 * GiB,
          activeBuildBytes: 6 * GiB,
          unresolvedBytes: 8 * GiB,
          unresolvedAttempts: ['attempt-a'],
          dependencyBytes: 3 * GiB,
          dependencyInodes: 130_000,
          reserveBytes: 10 * GiB,
          requiredInodes: 1_130_000,
        },
        ' Data volume breakdown is not yet complete.',
      ),
      describeBuildCapacityReclamation(report),
    ) as Error;
    expect(
      parseStorageShortfall(
        `Sandbox image build failed at 2026-12-14 17:10 UTC: ${refusal.message}`,
      ),
    ).toEqual({
      availableGiB: 43,
      neededGiB: 45,
      parts: [
        { label: 'This operation', gib: 18 },
        { label: 'Image build in progress', gib: 6 },
        { label: 'Earlier build attempts', gib: 8 },
        { label: 'Dependency installs', gib: 3 },
        { label: 'Kept free as reserve', gib: 10 },
      ],
      reclaimed: { containers: 2, images: 1, buildCacheGiB: 2.5 },
    });
  });

  it('yields the single figure of a refusal with no other reservation', () => {
    const { message } = admissionRefusal({
      availableBytes: 20 * GiB,
      freeInodes: 9_000_000,
      requestedBytes: 18 * GiB,
      activeBuildBytes: 0,
      unresolvedBytes: 0,
      unresolvedAttempts: [],
      dependencyBytes: 0,
      dependencyInodes: 0,
      reserveBytes: 10 * GiB,
      requiredInodes: 1_000_000,
    });
    expect(parseStorageShortfall(message)).toEqual({
      availableGiB: 20,
      neededGiB: 28,
      parts: [
        { label: 'This operation', gib: 18 },
        { label: 'Kept free as reserve', gib: 10 },
      ],
    });
  });
});
