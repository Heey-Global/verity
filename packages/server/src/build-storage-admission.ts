import { BuildStorageCapacityError } from './build-storage-capacity-error.js';
import type { BuildStorageLease } from './build-storage.js';

const GiB = 1024 ** 3;

/** Every amount an admission decision weighed, each reservation counted once. */
export interface AdmissionFigures {
  /** Measured free space: the lowest of the local and the reported host filesystems. */
  availableBytes: number;
  freeInodes: number;
  /** Growth the admitted operation itself asks for. */
  requestedBytes: number;
  /** The estimate of the build that holds this Server's lease, when another operation asks. */
  activeBuildBytes: number;
  /** Estimates of earlier build attempts whose end is not confirmed. */
  unresolvedBytes: number;
  unresolvedAttempts: string[];
  /** Unsettled dependency operations, at their full estimates. */
  dependencyBytes: number;
  dependencyInodes: number;
  reserveBytes: number;
  requiredInodes: number;
}

export function admissionRequiredBytes(figures: AdmissionFigures): number {
  return (
    figures.requestedBytes +
    figures.activeBuildBytes +
    figures.unresolvedBytes +
    figures.dependencyBytes
  );
}

const up = (bytes: number) => String(Math.ceil(bytes / GiB));

/**
 * The refusal an operator and the app read. Its first sentence is a contract:
 * the dependency helper recognizes a capacity refusal by it, and the app reads
 * its figures. Everything after it may grow; the breakdown names each part of
 * the estimated growth so a refusal says whose reservation is in the way.
 */
export function admissionRefusal(
  figures: AdmissionFigures,
  advice = '',
): BuildStorageCapacityError {
  const growth = admissionRequiredBytes(figures);
  const parts = [
    `${up(figures.requestedBytes)} GiB for this operation`,
    ...(figures.activeBuildBytes > 0
      ? [`${up(figures.activeBuildBytes)} GiB for the image build in progress`]
      : []),
    ...(figures.unresolvedBytes > 0
      ? [`${up(figures.unresolvedBytes)} GiB for earlier build attempts`]
      : []),
    ...(figures.dependencyBytes > 0
      ? [`${up(figures.dependencyBytes)} GiB for dependency operations`]
      : []),
  ];
  return Object.assign(
    new BuildStorageCapacityError(
      `Build storage admission rejected: available ${String(Math.floor(figures.availableBytes / GiB))} GiB and ${String(figures.freeInodes)} free inodes; requires ${up(growth)} GiB estimated growth plus ${up(figures.reserveBytes)} GiB reserve and ${String(figures.requiredInodes)} free inodes.` +
        (parts.length > 1 ? ` Estimated growth: ${parts.join(', ')}.` : '') +
        (figures.dependencyBytes || figures.dependencyInodes
          ? ` Dependency operations hold ${String(figures.dependencyBytes)} bytes and ${String(figures.dependencyInodes)} inodes.`
          : '') +
        (figures.unresolvedBytes > 0
          ? ` ${up(figures.unresolvedBytes)} GiB of that is held by ${String(figures.unresolvedAttempts.length)} earlier build attempt(s) whose end is not yet confirmed (${figures.unresolvedAttempts.join(', ')}); they are released automatically once the builder confirms they ended.`
          : '') +
        ' Retry after capacity is available or configure an estimate supported by bounded build measurements.' +
        advice,
    ),
    { availableBytes: figures.availableBytes },
  );
}

/** Whether measured capacity covers every reservation and the host reserve. */
export function admissionCovered(figures: AdmissionFigures): boolean {
  return (
    figures.availableBytes >= admissionRequiredBytes(figures) + figures.reserveBytes &&
    figures.freeInodes >= figures.requiredInodes
  );
}

/**
 * Reserves a build's storage, reclaiming first where the lease can. Only a
 * build without cache names its inputs, and so only it is admitted for a
 * measured peak: it writes every layer again each time, which makes one such
 * build comparable with the next. How much a cached build writes depends on
 * what the cache still holds, which is not an input anyone records — a pruned
 * cache would turn a small recorded peak into an under-admitted full build.
 * Cached builds keep the image-size heuristic.
 */
export async function reserveBuildStorage(
  lease: Pick<BuildStorageLease, 'reserveBuild' | 'reserveBuildWithReclamation'>,
  imageBytes: number | undefined,
  imageTag: string,
  noCache: boolean,
): Promise<void> {
  const inputs = noCache ? `${imageTag} no-cache` : undefined;
  if (lease.reserveBuildWithReclamation)
    await lease.reserveBuildWithReclamation(imageBytes, inputs);
  else lease.reserveBuild(imageBytes, inputs);
}
