import type { DerivedImageReferences, DerivedImageSnapshot } from './derived-image-references.js';
/**
 * Host garbage collection for the Docker resources Verity creates.
 *
 * Verity's two container-adjacent caches were both append-only, and a long-lived
 * runner filled its disk because of it:
 *
 *  1. **Devcontainer images.** `Provisioner.resolveOrBuildImage` is a
 *     content-addressed cache — it hashes `.devcontainer/` plus the resolved base
 *     image into `verity-devc-<owner>-<repo>:<hash12>`, reuses that tag when it
 *     exists, and builds it otherwise. Correct as a cache, but nothing ever
 *     retired the superseded tags: every sandbox base-image release (routinely
 *     daily) re-hashes every project, so each repo accumulated one 5–7 GB image
 *     per release, forever. `docker system prune` cannot help — the old tags are
 *     tagged, not dangling.
 *  2. **Anonymous volumes.** Fixed at the source in `docker.ts` (`removeContainer`
 *     now passes `v=true`), but that only stops NEW leakage; volumes already
 *     orphaned by past teardowns, and any minted by tooling outside Verity's
 *     container lifecycle (devcontainer CLI, buildx), still need sweeping.
 *  3. **Orphaned buildx builder state volumes.** A `docker buildx` builder on the
 *     `docker-container` driver keeps its BuildKit cache in a
 *     `buildx_buildkit_builder-<uuid>_state` volume. When the builder is removed
 *     or orphaned (daemon restart, `buildx rm`, a CI job that creates a throwaway
 *     builder), that volume is NOT cleaned up — and its cache runs to multiple GB
 *     each. Critically, this cache is INVISIBLE to the build-cache prune below:
 *     that prunes the daemon's own BuildKit, a `docker-container` builder is a
 *     separate BuildKit instance. On one runner 12 such volumes had accumulated to
 *     ~45 GB. A builder volume that appears in the daemon's `dangling=true` listing
 *     has no builder container mounting it, so it is orphaned and safe to sweep.
 *
 *  4. **Superseded project relays.** Each sandbox generation gets its own relay
 *     container (`project-relay-docker.ts`), and the only thing that ever removed
 *     one was `ProjectRelayLifecycle.stop`, which tears down what THIS process
 *     holds in memory. A control-plane restart empties that map, so relays started
 *     by the previous process become unowned: the reconciler correctly classifies
 *     their sandboxes as `orphaned` and recreates them (each minting a fresh
 *     generation and a fresh relay), while `stop` is a no-op for the old container.
 *     Net effect: one leaked relay per project per restart, running indefinitely
 *     with a project-network attachment — exactly what
 *     `deploy/bin/verity-project-relay-cutover-check.mjs` reports as
 *     "relay … has 0 matching sandboxes". Each is small (192 MiB, 0.25 CPU) but the
 *     leak is unbounded, and no other pass reclaims them.
 *  5. **Published Verity releases.** Digest-pinned Server, Sandbox, and project
 *     relay images remain after an update. The collector keeps the current and
 *     previous generation for rollback, then retires older unused releases. An
 *     untagged image is collectable only when its OCI source label still proves
 *     that it came from this repository.
 *  6. **Untagged devcontainer builds.** A rebuild under an unchanged derived tag
 *     moves the tag and leaves the previous build untagged, so (1) no longer sees
 *     it. Such an image is collectable only when the Server's build record names
 *     its image ID.
 *
 * Design notes:
 *  - The policy decisions are PURE functions ({@link planImageSweep},
 *    {@link planVolumeSweep}, {@link planBuilderVolumeSweep},
 *    {@link planRelaySweep}) taking daemon state and returning what to delete, so
 *    the "never delete the wrong thing" guarantees are unit-testable without a
 *    daemon. {@link runDockerGc} is the thin impure shell around them.
 *  - Deletion is deliberately narrow. Images must carry a
 *    {@link DEVCONTAINER_IMAGE_PREFIX} tag, belong to an official Verity release
 *    repository, carry Verity's OCI source label, or have an image ID the
 *    Server recorded as its own devcontainer build; anonymous volumes must be
 *    dangling AND carry the daemon's anonymous label AND have a daemon-generated
 *    64-hex name;
 *    builder volumes must be dangling AND match the `buildx_buildkit_builder-*
 *    _state` name; a relay container must carry Verity's own
 *    {@link RELAY_COMPONENT_LABEL} plus both identity labels AND have no sandbox
 *    left anywhere on the daemon carrying its exact project + generation. A
 *    hand-created or Verity-owned named volume (`verity-data`, `verity-db`), a
 *    foreign container, and a live generation's relay match none of these, so no
 *    reachable input makes this module touch durable state.
 *  - A failure on one resource is logged and skipped, never fatal: a half-swept
 *    pass still reclaims space, and the next pass retries.
 *
 * Scheduling follows the house pattern for daily server work (see
 * `automation-scheduler.ts`) — a single self-rescheduling unref'd timer, an
 * overlap guard, and a disposer.
 */
import { redactCheckoutOutput } from './session-repositories.js';
import { statfs } from 'node:fs/promises';
import { DockerError } from './docker.js';
import { DEVCONTAINER_IMAGE_PREFIX } from './provisioner.js';
import type {
  DockerClient,
  DockerContainerSummary,
  DockerImageSummary,
  DockerVolumeSummary,
} from './docker.js';

/** Label the daemon sets on volumes it minted itself for an image's `VOLUME`
 *  instruction. Its presence is a hard precondition for deletion — an operator's
 *  named volume never carries it. */
const ANONYMOUS_VOLUME_LABEL = 'com.docker.volume.anonymous';

/** Shape of a daemon-generated anonymous volume name (the same 64-hex id form
 *  Docker uses for content ids). Belt-and-braces alongside the label check: even
 *  if some tool mislabelled a volume, a human-meaningful name like `verity-data`
 *  cannot match this. */
const ANONYMOUS_VOLUME_NAME = /^[0-9a-f]{64}$/;

/** Name of a buildx `docker-container` driver builder's state volume. buildx
 *  creates exactly one per builder as `buildx_buildkit_builder-<uuid>_state`; a
 *  volume matching this that ALSO appears in the daemon's dangling listing has no
 *  builder container mounting it and is therefore orphaned. The active `default`
 *  builder uses the `docker` driver and has no such volume, so it is never at
 *  risk. */
const BUILDER_STATE_VOLUME_NAME = /^buildx_buildkit_[a-z0-9][a-z0-9_.-]{1,127}_state$/i;

/** `verity.component` value every project relay carries. Owned by
 *  `project-relay-docker.ts`; duplicated as a constant here rather than imported
 *  so the GC's delete predicate stays readable in one place, and asserted equal in
 *  the tests. */
const RELAY_COMPONENT_LABEL = 'project-relay';
/** Value this label carried before ADR 0013 renamed the component. Relays are
 *  found again only by label, so a relay minted by an older Verity would be
 *  invisible to the sweep below — and, worse, would fall on the sandbox side of
 *  every `!== RELAY_COMPONENT_LABEL` test and so vouch for its own generation.
 *  Recognised for collection only; nothing mints it. */
const LEGACY_RELAY_COMPONENT_LABEL = 'project-broker-relay';

/** True for a relay Verity minted under either the current or the pre-ADR-0013
 *  component label. */
function isRelayComponent(component: string | undefined): boolean {
  return component === RELAY_COMPONENT_LABEL || component === LEGACY_RELAY_COMPONENT_LABEL;
}
/** Label pairing a relay and the one sandbox generation it serves. Both are set by
 *  the relay adapter and the provisioner from the same identity. */
const PROJECT_ID_LABEL = 'verity.project-id';
const CONTAINER_GENERATION_LABEL = 'verity.container-generation';
const COMPONENT_LABEL = 'verity.component';
const VERITY_IMAGE_SOURCE = 'https://github.com/Heey-Global/verity';
/** Service images Verity pulls per release. Older generations no container
 *  references are kept only up to the release retention; the connectors were
 *  missing, so every generation of them stayed on disk. */
const VERITY_RELEASE_REPOSITORIES = new Set([
  'ghcr.io/heey-global/verity/verity-server',
  'ghcr.io/heey-global/verity/verity-sandbox',
  'ghcr.io/heey-global/verity/verity-project-relay',
  'ghcr.io/heey-global/verity/verity-preview-connector',
  'ghcr.io/heey-global/verity/preview-connector',
  'ghcr.io/heey-global/verity/verity-matrix-connector',
]);

export interface DockerGcPolicy {
  /** Devcontainer image generations to keep per `<owner>-<repo>`, newest first.
   *  Above 1 so an in-flight provision that resolved the previous hash — or a
   *  quick revert of a `.devcontainer/` edit — still hits a warm cache. */
  keepImagesPerRepo: number;
  /** Published Verity release generations to keep per image repository. */
  keepReleaseImagesPerRepo: number;
  /** Minimum age for an untagged Verity release image before removal. */
  untaggedReleaseImageMinAgeMs: number;
  /** Grace period before a dangling anonymous volume is swept. Guards the window
   *  between `containers/create` and `containers/start`, where a just-minted
   *  volume is briefly attached to nothing and would otherwise look collectable. */
  volumeMinAgeMs: number;
  /** Build-cache entries older than this are pruned. `undefined` disables the
   *  build-cache step entirely. */
  buildCacheMaxAgeMs?: number | undefined;
  /** Sweep orphaned buildx `docker-container` builder state volumes (a dangling
   *  `buildx_buildkit_builder-*_state`). Their BuildKit cache is invisible to the
   *  build-cache prune (a separate BuildKit instance) and reaches tens of GB, so
   *  this is on by default. */
  sweepOrphanedBuilderVolumes: boolean;
  /** Sweep project relays whose sandbox generation no longer exists. On by
   *  default: nothing else reclaims them after a control-plane restart. */
  sweepSupersededRelays: boolean;
  /** Grace period before a relay with no matching sandbox is swept. Guards the
   *  provisioning window: the relay is started BEFORE its sandbox container is
   *  created, and between the two the provisioner may still pull a multi-GB
   *  sandbox image. 30 minutes is far beyond that window and far below the daily
   *  pass interval, so a relay is only ever collected once it is genuinely
   *  superseded. A relay whose creation time the daemon did not report is never
   *  swept — without an age this cannot prove the window has passed. */
  relayMinAgeMs: number;
  /** Below this much free space on the data root, the pass switches to
   *  {@link lowDiskKeepImagesPerRepo} and ignores {@link volumeMinAgeMs}.
   *  `undefined` disables disk-pressure escalation. */
  lowDiskFreeBytes?: number | undefined;
  /** Generations to keep per repo while under disk pressure. */
  lowDiskKeepImagesPerRepo: number;
  /** Verity release generations to keep per repository under disk pressure.
   *  Images a container uses stay regardless; a release image no container
   *  references is a fresh pull away. */
  lowDiskKeepReleaseImagesPerRepo?: number | undefined;
}

export const DEFAULT_DOCKER_GC_POLICY: DockerGcPolicy = {
  keepImagesPerRepo: 2,
  keepReleaseImagesPerRepo: 2,
  untaggedReleaseImageMinAgeMs: 24 * 60 * 60_000,
  volumeMinAgeMs: 60 * 60_000,
  // 3 days. The original 7-day default was too conservative for a busy build
  // host: one runner churned >60 GB of build cache — all of it younger than a
  // week — so the prune reclaimed nothing. 3 days keeps a useful warm cache while
  // bounding the growth.
  buildCacheMaxAgeMs: 3 * 24 * 60 * 60_000,
  sweepOrphanedBuilderVolumes: true,
  sweepSupersededRelays: true,
  relayMinAgeMs: 30 * 60_000,
  lowDiskFreeBytes: 40 * 1024 ** 3,
  lowDiskKeepImagesPerRepo: 1,
  lowDiskKeepReleaseImagesPerRepo: 1,
};

interface DockerGcLogger {
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
}

export interface DockerGcDeps {
  docker: DockerClient;
  /** Shared provisioner reservations and durable project selections. */
  imageReferences?: DerivedImageReferences | undefined;
  /** Post-delete pass: leave containers, volumes and builder cache to scheduled GC. */
  imagesOnly?: boolean;
  /** Called after a project image is removed, for the audit trail (ADR 0028).
   *  Release images are housekeeping, not project history, and are not reported. */
  onProjectImageRemoved?: (image: { ref: string; imageId: string }) => Promise<void>;
  log: DockerGcLogger;
  policy?: Partial<DockerGcPolicy>;
  /** Path whose filesystem free space drives disk-pressure escalation — the
   *  Verity data root in production. Omit to disable the probe. */
  dataRoot?: string;
  /** Injectable free-space probe (tests). Defaults to `statfs` on `dataRoot`. */
  freeBytes?: () => Promise<number | undefined>;
  /** Injectable clock in ms (tests). Defaults to `Date.now`. */
  now?: () => number;
  /** Project + generation of every relay this process currently holds — the relay
   *  lifecycle's own view. Omitting it falls back to the listing plus elapsed
   *  time, neither of which can see a provision whose sandbox does not exist yet;
   *  wire it wherever both the GC and the lifecycle are available. */
  beforeSweep?: () => Promise<void>;
  /** Appended to the low-disk warning: what the data volume holds. */
  describeCapacity?: () => string;
  onReport?: (report: DockerGcReport) => void;
  /** `pressure`: free space is below the low-disk threshold, so superseded
   *  stopped sandboxes wait an hour instead of a day. */
  retireContainers?: (pressure?: boolean) => Promise<{
    removed: string[];
    errors: string[];
    retained?: Array<{ name: string; reason: string }>;
  }>;
  /** Bounded, non-waiting helper retention under lifecycle/storage barriers. */
  retireCacheHelpers?: DockerGcDeps['retireContainers'];
  /** Same stopped-container policy, with non-waiting storage barriers. */
  retireCapacityContainers?: DockerGcDeps['retireContainers'];
  heldRelays?: () => Iterable<{ projectId: string; containerGeneration: string }>;
}

interface KeptImageReason {
  imageId: string;
  containers: string[];
  /** Absent in reports from servers that recorded stopped-container pins only. */
  reason?: 'stopped-container' | RetainedImageReason;
  refs?: string[];
  size?: number;
}

export interface DockerGcReport {
  endedAt?: string;
  observedAt: string;
  nativeRequestedAt?: string | null;
  containersRemoved: string[];
  retainedContainers?: Array<{ name: string; reason: string }>;
  stoppedContainerPins: {
    images: number;
    containers: number;
    estimatedBytes: number;
    /** Of {@link estimatedBytes}, the images this pass would remove once their
     *  stopped containers were gone. The rest is each project's current image,
     *  which retention keeps either way, so retiring its container frees only
     *  the container's own writable layer. */
    reclaimableBytes?: number;
  };
  /** Managed images the pass kept, with the reason. `stopped-container` entries
   *  name the containers pinning them; the other reasons cover images no
   *  container references (see {@link RetainedImageReason}) and list their refs. */
  keptImageReasons: KeptImageReason[];

  imagesRemoved: string[];
  /** Sum of the removed images' apparent sizes. An UPPER BOUND on space actually
   *  reclaimed: the Engine counts shared layers once per image, so two generations
   *  sharing a base double-count it. Fine for logging, not for accounting. */
  estimatedImageBytes: number;
  /** Exclusive layers only; shared layers may free additional space. */
  exclusiveImageLayerBytes?: number;
  measuredFreeBytesDelta?: number;
  volumesRemoved: number;
  /** Orphaned buildx builder state volumes removed this pass. */
  builderVolumesRemoved: number;
  /** Names of the superseded project relays removed this pass. */
  relaysRemoved: string[];
  buildCacheBytes: number;
  /** True when the pass ran with the escalated low-disk policy. */
  lowDisk: boolean;
  /** Per-resource failures that were skipped rather than aborting the pass. */
  errors: Array<{ resource: string; message: string }>;
}

/** Split `repo:tag` into its repository part. Uses the LAST colon so a future
 *  registry-qualified tag (`host:5000/name:tag`) still splits correctly, and
 *  returns undefined for a ref with no tag (nothing to group). */
function repositoryOf(ref: string): string | undefined {
  const digest = ref.indexOf('@sha256:');
  if (digest > 0) return ref.slice(0, digest).toLowerCase();
  const colon = ref.lastIndexOf(':');
  if (colon <= 0) return undefined;
  const repo = ref.slice(0, colon);
  // A colon that belongs to a registry host+port has a `/` after it; that is a
  // repository path, not a tag separator.
  if (ref.slice(colon + 1).includes('/')) return undefined;
  return repo.toLowerCase();
}

export interface ImageSweepInput {
  images: readonly DockerImageSummary[];
  /** Image content ids referenced by any container, running or stopped. */
  inUseImageIds: ReadonlySet<string>;
  /** Image content ids referenced by running containers. When given, a stopped
   *  container still keeps its own image, but no longer makes its repository
   *  active: such a repository keeps no rollback build beside its newest. */
  runningImageIds?: ReadonlySet<string> | undefined;
  keepPerRepo: number;
  projectImages?: DerivedImageSnapshot | undefined;
  keepReleaseImagesPerRepo?: number;
  untaggedReleaseImageMinAgeMs?: number;
  /** Disk pressure: a kept generation slot no longer protects a devcontainer
   *  image that nothing selects or runs, once an hour old, when its repository
   *  already holds the image a project selects or runs. */
  dropUnselectedGenerations?: boolean;
  now?: number;
}

/** Below this age an unselected generation may still be on its way to a project. */
const UNSELECTED_GENERATION_MIN_AGE_MS = 60 * 60_000;

export interface ImageSweepPlan {
  ref: string;
  imageId: string;
  size: number;
  /** An untagged image the Server recorded as its own devcontainer build. */
  devcontainerBuild?: true;
}

/**
 * Decide which devcontainer image tags to retire.
 *
 * Only tags under {@link DEVCONTAINER_IMAGE_PREFIX} are considered, plus untagged
 * images proven to be Verity releases or Verity devcontainer builds. Within each
 * visible repository the newest `keepPerRepo` generations survive; deleted
 * repositories retain only references. Project selections and reservations are
 * protected independently of retention, as is any image a
 * container still references, however old — a long-running sandbox pinned to an
 * older generation must never have its image pulled out from under it.
 *
 * Ties on `created` (two images built in the same second) break on id so the plan
 * is deterministic; without that, a tie could retire a different image each pass.
 */
export function planImageSweep(input: ImageSweepInput): ImageSweepPlan[] {
  return planImageRetention(input).plan;
}

/** Why the sweep kept a managed image that no container references. */
type RetainedImageReason =
  | 'generation'
  | 'project-reference'
  | 'recent-untagged'
  /** Untagged, and nothing proves Verity built it: neither Verity's OCI source
   *  label nor a Server build record. Never collected. */
  | 'unproven-untagged';

export interface RetainedImage {
  imageId: string;
  reason: RetainedImageReason;
  /** Tags or digests that made the image a sweep candidate. */
  refs: string[];
  size: number;
}

/**
 * {@link planImageSweep} plus the managed images it kept although no container
 * references them. Without this, an image held as a retention generation or by a
 * project row was indistinguishable from one the sweep never considered.
 * Images a container references are omitted: stopped-container pins are reported
 * separately, and a running container's image needs no explanation.
 */
export function planImageRetention(input: ImageSweepInput): {
  plan: ImageSweepPlan[];
  retained: RetainedImage[];
} {
  const retained = new Map<string, RetainedImage>();
  const retain = (image: DockerImageSummary, reason: RetainedImageReason, refs: string[]) => {
    if (input.inUseImageIds.has(image.id)) return;
    const entry = retained.get(image.id);
    // A project reference outranks a generation slot: it holds regardless of retention.
    if (entry === undefined || (entry.reason === 'generation' && reason === 'project-reference')) {
      retained.set(image.id, {
        imageId: image.id,
        reason,
        refs: [...new Set([...(entry?.refs ?? []), ...refs])].slice(0, 10),
        size: image.size,
      });
    } else {
      entry.refs = [...new Set([...entry.refs, ...refs])].slice(0, 10);
    }
  };
  const isProjectReference = (image: DockerImageSummary): boolean =>
    [image.id, ...image.repoTags, ...image.repoDigests].some((ref) =>
      input.projectImages?.refs.has(ref),
    );
  const protectedImage = (image: DockerImageSummary): boolean =>
    input.inUseImageIds.has(image.id) ||
    [image.id, ...image.repoTags, ...image.repoDigests].some((ref) =>
      input.projectImages?.refs.has(ref),
    );
  const byRepository = new Map<string, Map<string, DockerImageSummary>>();
  for (const image of input.images) {
    for (const ref of image.repoTags) {
      const repository = repositoryOf(ref);
      if (repository === undefined) continue;
      if (!repository.startsWith(DEVCONTAINER_IMAGE_PREFIX)) continue;
      const group = byRepository.get(repository) ?? new Map<string, DockerImageSummary>();
      group.set(image.id, image);
      byRepository.set(repository, group);
    }
  }
  const plan: ImageSweepPlan[] = [];
  for (const [repository, group] of byRepository) {
    const ordered = [...group.values()].sort(
      (a, b) => b.created - a.created || a.id.localeCompare(b.id),
    );
    const keep =
      input.projectImages !== undefined && !input.projectImages.repositories.has(repository)
        ? 0
        : Math.max(0, input.keepPerRepo);
    const refsIn = (image: DockerImageSummary) =>
      image.repoTags.filter((ref) => repositoryOf(ref) === repository);
    // A stopped sandbox does not make its repository active: its project
    // resolves the newest build when it wakes. Observed: nine rollback builds,
    // 55 GB, kept beside the images of stopped containers.
    const selected = ordered.some(
      (image) =>
        (input.runningImageIds ?? input.inUseImageIds).has(image.id) || isProjectReference(image),
    );
    const youngSeconds = ((input.now ?? Date.now()) - UNSELECTED_GENERATION_MIN_AGE_MS) / 1000;
    for (const [index, image] of ordered.slice(0, keep).entries()) {
      // A rollback slot only means something next to a current image. When no
      // project selects or reserves, and no running container uses, any build of
      // this repository, only the newest is kept so a project can wake without a rebuild. Observed:
      // five idle builds, 25 GB, kept as generations without any container.
      if (
        index > 0 &&
        // Without the projects' selections, nothing proves the repository idle.
        input.projectImages !== undefined &&
        !selected &&
        // A stopped container still holds its own image.
        !protectedImage(image) &&
        image.created < youngSeconds
      ) {
        for (const ref of refsIn(image)) plan.push({ ref, imageId: image.id, size: image.size });
        continue;
      }
      // Observed: under pressure the newest build of a repository stayed as a
      // "generation" although the project ran, and kept selecting, another one.
      if (
        input.dropUnselectedGenerations === true &&
        // Without the projects' selections, a stopped sandbox's image says
        // nothing about which build its project will start next.
        input.projectImages !== undefined &&
        selected &&
        !protectedImage(image) &&
        image.created < youngSeconds
      ) {
        for (const ref of refsIn(image)) plan.push({ ref, imageId: image.id, size: image.size });
        continue;
      }
      retain(image, isProjectReference(image) ? 'project-reference' : 'generation', refsIn(image));
    }
    for (const image of ordered.slice(keep)) {
      if (protectedImage(image)) {
        retain(image, 'project-reference', refsIn(image));
        continue;
      }
      for (const ref of refsIn(image)) {
        plan.push({ ref, imageId: image.id, size: image.size });
      }
    }
  }

  const releaseGroups = new Map<string, Map<string, DockerImageSummary>>();
  for (const image of input.images) {
    for (const ref of [...image.repoTags, ...image.repoDigests]) {
      const repository = repositoryOf(ref);
      if (repository === undefined || !VERITY_RELEASE_REPOSITORIES.has(repository)) continue;
      const group = releaseGroups.get(repository) ?? new Map<string, DockerImageSummary>();
      group.set(image.id, image);
      releaseGroups.set(repository, group);
    }
  }
  for (const [repository, group] of releaseGroups) {
    const ordered = [...group.values()].sort(
      (a, b) => b.created - a.created || a.id.localeCompare(b.id),
    );
    const keep = Math.max(0, input.keepReleaseImagesPerRepo ?? 2);
    const refsIn = (image: DockerImageSummary) =>
      [...image.repoTags, ...image.repoDigests].filter((ref) => repositoryOf(ref) === repository);
    for (const image of ordered.slice(0, keep)) {
      retain(image, isProjectReference(image) ? 'project-reference' : 'generation', refsIn(image));
    }
    for (const image of ordered.slice(keep)) {
      if (protectedImage(image)) {
        retain(image, 'project-reference', refsIn(image));
        continue;
      }
      plan.push({ ref: image.id, imageId: image.id, size: image.size });
    }
  }

  const nowMs = input.now ?? Date.now();
  const releaseCutoffSeconds =
    (nowMs - (input.untaggedReleaseImageMinAgeMs ?? 24 * 60 * 60_000)) / 1000;
  // A rebuild of an unchanged devcontainer moves its tag to the new image and
  // leaves the previous build untagged, out of reach of the per-repository
  // grouping above. Observed: three such 8 GB builds of one project in six hours.
  // Only the Server's own build record proves such an image is Verity's: a tag is
  // gone by definition, and a label is something anyone with daemon access can
  // set. The hour matches the unselected-generation window.
  const devcontainerCutoffSeconds = (nowMs - UNSELECTED_GENERATION_MIN_AGE_MS) / 1000;
  for (const image of input.images) {
    if (image.repoTags.length > 0 || image.repoDigests.length > 0) continue;
    const release =
      image.labels['org.opencontainers.image.source']?.toLowerCase() ===
      VERITY_IMAGE_SOURCE.toLowerCase();
    const devcontainerBuild =
      !release && input.projectImages?.builtImageIds?.has(image.id) === true;
    if (!release && !devcontainerBuild) {
      retain(image, 'unproven-untagged', []);
      continue;
    }
    if (protectedImage(image)) {
      retain(image, 'project-reference', []);
      continue;
    }
    if (image.created > (release ? releaseCutoffSeconds : devcontainerCutoffSeconds)) {
      retain(image, 'recent-untagged', []);
      continue;
    }
    if (plan.some((entry) => entry.imageId === image.id)) continue;
    plan.push({
      ref: image.id,
      imageId: image.id,
      size: image.size,
      ...(devcontainerBuild ? { devcontainerBuild: true as const } : {}),
    });
  }
  // An image retired under one ref (e.g. its release repository) is not retained.
  const planned = new Set(plan.map((entry) => entry.imageId));
  return {
    plan,
    retained: [...retained.values()].filter((entry) => !planned.has(entry.imageId)),
  };
}

/**
 * Decide which dangling volumes to sweep.
 *
 * All three conditions must hold: the daemon's anonymous label, a
 * daemon-generated 64-hex name, and an age past `minAgeMs`. `volumes` is expected
 * to be the daemon's own `dangling=true` listing — attachment is decided daemon-
 * side, so this function never has to reason about it.
 *
 * A volume with no parseable `createdAt` is treated as OLD (the daemon has
 * reported this field for many releases; an absent one means a very old volume,
 * which is exactly what should be swept — not something to protect indefinitely).
 */
export function planVolumeSweep(input: {
  volumes: readonly DockerVolumeSummary[];
  nowMs: number;
  minAgeMs: number;
}): string[] {
  return input.volumes
    .filter((volume) => {
      if (!(ANONYMOUS_VOLUME_LABEL in volume.labels)) return false;
      if (!ANONYMOUS_VOLUME_NAME.test(volume.name)) return false;
      if (volume.createdAt === undefined) return false;
      const created = Date.parse(volume.createdAt);
      if (Number.isNaN(created)) return false;
      if (input.minAgeMs <= 0) return true;
      return input.nowMs - created >= input.minAgeMs;
    })
    .map((volume) => volume.name);
}

/**
 * Decide which orphaned buildx builder state volumes to sweep.
 *
 * Both conditions must hold: the `buildx_buildkit_builder-*_state` name and an age
 * past `minAgeMs`. As with {@link planVolumeSweep}, `volumes` is expected to be
 * the daemon's `dangling=true` listing — an ACTIVE builder mounts its state
 * volume, so it never appears there; only an orphaned one does. The name match is
 * what distinguishes a builder volume from an anonymous volume (their name shapes
 * are disjoint), so the two planners never both claim the same volume.
 *
 * An absent/unparseable `createdAt` is treated as OLD, same rationale as
 * {@link planVolumeSweep}.
 */
export function planBuilderVolumeSweep(input: {
  volumes: readonly DockerVolumeSummary[];
  nowMs: number;
  minAgeMs: number;
}): string[] {
  return input.volumes
    .filter((volume) => {
      if (!BUILDER_STATE_VOLUME_NAME.test(volume.name)) return false;
      if (volume.createdAt === undefined) return false;
      const created = Date.parse(volume.createdAt);
      if (Number.isNaN(created)) return false;
      if (input.minAgeMs <= 0) return true;
      return input.nowMs - created >= input.minAgeMs;
    })
    .map((volume) => volume.name);
}

export interface RelaySweepPlan {
  /** Container id to stop and remove. */
  id: string;
  /** Best-effort display name for the log line; the id when the daemon reported none. */
  name: string;
  projectId: string;
  generation: string;
}

/**
 * Decide which project relays are superseded and collectable.
 *
 * A relay is only ever a target when ALL of these hold:
 *  - it carries `verity.component=project-relay` — Verity minted it;
 *  - it carries a non-empty project id AND container generation — an unstamped
 *    relay cannot be proven superseded, so it is left for a human;
 *  - NO container in the listing (running or stopped) is a sandbox carrying that
 *    exact project id + generation — i.e. the generation it was built to serve is
 *    gone, so it can never be reached again; the sandbox's broker hostname is
 *    baked into a container that no longer exists;
 *  - this process is not currently HOLDING it (`held`);
 *  - the daemon reported a creation time and it is older than `minAgeMs`.
 *
 * `containers` is expected to be the daemon's `all=true` listing, so a merely
 * STOPPED sandbox still protects its relay: the reconciler can restart that
 * generation, and pulling its relay out from under it would strand it.
 *
 * `held` closes the one gap the listing cannot, because the answer is not in the
 * listing at all: a provision that started its relay but has not created its
 * sandbox yet. `minAgeMs` is elapsed time, which a stalled multi-GB image pull
 * outlasts, and re-listing before the removal only narrows the window between
 * planning and deleting — both still see a project with no sandbox and collect
 * the relay it is about to be wired to. A held relay is in use by definition, so
 * it is excluded regardless of age.
 */
export function planRelaySweep(input: {
  containers: readonly DockerContainerSummary[];
  nowMs: number;
  minAgeMs: number;
  /** Project + generation of every relay this process currently holds. */
  held?: Iterable<{ projectId: string; containerGeneration: string }> | undefined;
}): RelaySweepPlan[] {
  const heldGenerations = new Set(
    [...(input.held ?? [])].map((relay) =>
      generationKey(relay.projectId, relay.containerGeneration),
    ),
  );
  const isRelay = (container: DockerContainerSummary): boolean =>
    isRelayComponent(container.labels?.[COMPONENT_LABEL]);
  const servedGenerations = new Set(
    input.containers.flatMap((container) => {
      if (isRelay(container)) return [];
      const projectId = container.labels?.[PROJECT_ID_LABEL];
      const generation = container.labels?.[CONTAINER_GENERATION_LABEL];
      if (!projectId || !generation) return [];
      return [generationKey(projectId, generation)];
    }),
  );
  return input.containers.flatMap((container): RelaySweepPlan[] => {
    if (!isRelay(container)) return [];
    const projectId = container.labels?.[PROJECT_ID_LABEL];
    const generation = container.labels?.[CONTAINER_GENERATION_LABEL];
    if (!projectId || !generation) return [];
    if (servedGenerations.has(generationKey(projectId, generation))) return [];
    if (heldGenerations.has(generationKey(projectId, generation))) return [];
    if (container.created === undefined) return [];
    if (input.nowMs - container.created * 1000 < input.minAgeMs) return [];
    return [
      { id: container.id, name: container.names?.[0] ?? container.id, projectId, generation },
    ];
  });
}

function generationKey(projectId: string, generation: string): string {
  return `${projectId}\0${generation}`;
}

async function probeFreeBytes(dataRoot: string): Promise<number | undefined> {
  try {
    const stats = await statfs(dataRoot);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    // A missing/unreadable root must not break the sweep; it only means disk
    // pressure cannot be detected, so the pass runs the normal policy.
    return undefined;
  }
}

/** Run one GC pass. Resolves with what it did; only a failure to even list the
 *  daemon's state rejects, and {@link startDockerGcScheduler} catches that too. */
export async function runDockerGc(
  deps: DockerGcDeps,
  scope: DockerGcScope = 'full',
): Promise<DockerGcReport> {
  const capacityOnly = scope === 'build-capacity';
  const phaseMs: Record<string, number> = {};
  const startedAt = Date.now();
  let phaseStart = startedAt;
  const phaseDone = (phase: string) => {
    const at = Date.now();
    phaseMs[phase] = at - phaseStart;
    phaseStart = at;
  };
  const policy: DockerGcPolicy = { ...DEFAULT_DOCKER_GC_POLICY, ...deps.policy };
  const now = deps.now ?? Date.now;
  const { docker, log } = deps;
  const errors: DockerGcReport['errors'] = [];

  const freeBytes =
    deps.freeBytes !== undefined
      ? await deps.freeBytes()
      : deps.dataRoot !== undefined
        ? await probeFreeBytes(deps.dataRoot)
        : undefined;
  const lowDisk =
    policy.lowDiskFreeBytes !== undefined &&
    freeBytes !== undefined &&
    freeBytes < policy.lowDiskFreeBytes;
  // A refused build is pressure whatever the probe says: admission compares free
  // space with what the build needs, which can exceed the periodic threshold.
  const pressure = lowDisk || capacityOnly;
  const keepPerRepo = pressure ? policy.lowDiskKeepImagesPerRepo : policy.keepImagesPerRepo;
  // Disk pressure may reduce retained image generations, but never remove the
  // create-to-attach grace window for volumes: a fresh volume is not reclaimable
  // merely because the host is low on space.
  const volumeMinAgeMs = policy.volumeMinAgeMs;

  const report: DockerGcReport = {
    observedAt: new Date(now()).toISOString(),
    containersRemoved: [],
    stoppedContainerPins: { images: 0, containers: 0, estimatedBytes: 0 },
    keptImageReasons: [],
    imagesRemoved: [],
    estimatedImageBytes: 0,
    volumesRemoved: 0,
    builderVolumesRemoved: 0,
    relaysRemoved: [],
    buildCacheBytes: 0,
    lowDisk,
    errors,
  };

  if (!deps.imagesOnly && !capacityOnly) {
    try {
      await deps.beforeSweep?.();
    } catch (error) {
      errors.push({ resource: 'worktrees', message: errorMessage(error) });
    }
    try {
      const retired = await deps.retireContainers?.(lowDisk);
      if (retired) {
        report.containersRemoved = retired.removed;
        if (retired.retained) report.retainedContainers = retired.retained;
        errors.push(
          ...retired.errors.map((message) => ({ resource: 'stopped container', message })),
        );
      }
    } catch (error) {
      errors.push({ resource: 'stopped containers', message: errorMessage(error) });
    }
    phaseDone('maintenance');
  }

  if (capacityOnly && !deps.imagesOnly) {
    try {
      const retired = await (deps.retireCapacityContainers ?? deps.retireCacheHelpers)?.();
      if (retired) {
        report.containersRemoved.push(...retired.removed);
        if (retired.retained) report.retainedContainers = retired.retained;
        errors.push(...retired.errors.map((message) => ({ resource: 'cache helper', message })));
      }
    } catch (error) {
      errors.push({ resource: 'cache helpers', message: errorMessage(error) });
    }
  }

  // --- Devcontainer images -------------------------------------------------
  // Requires listContainers as well: without the in-use set this would happily
  // delete the image a live sandbox runs on, so skip the whole step rather than
  // sweep blind against a client that lacks either call.
  if (docker.listImages !== undefined && docker.listContainers !== undefined) {
    const listImages = docker.listImages.bind(docker);
    const listContainers = docker.listContainers.bind(docker);
    try {
      const sweep = async (projectImages?: DerivedImageSnapshot): Promise<void> => {
        const usage = await docker.imageDiskUsage?.().catch(() => undefined);
        const removedImageIds = new Set<string>();
        let exclusiveBytes = 0;
        let completeUsage = usage !== undefined;
        const [images, containers] = await Promise.all([listImages(), listContainers()]);
        const inUseImageIds = new Set(containers.map((container) => container.imageId));
        const stopped = containers.filter((c) =>
          ['exited', 'created', 'dead'].includes(c.state ?? ''),
        );
        const pinned = images.filter(
          (i) =>
            stopped.some((c) => c.imageId === i.id) &&
            (i.labels['org.opencontainers.image.source'] === VERITY_IMAGE_SOURCE ||
              projectImages?.builtImageIds?.has(i.id) === true ||
              [...i.repoTags, ...i.repoDigests].some(
                (ref) =>
                  ref.startsWith(DEVCONTAINER_IMAGE_PREFIX) ||
                  VERITY_RELEASE_REPOSITORIES.has(repositoryOf(ref) ?? ''),
              )),
        );
        report.stoppedContainerPins = {
          images: pinned.length,
          containers: stopped.filter((c) => pinned.some((i) => i.id === c.imageId)).length,
          estimatedBytes: pinned.reduce((sum, image) => sum + image.size, 0),
        };
        const pins: KeptImageReason[] = pinned.map((image) => ({
          imageId: image.id,
          containers: stopped
            .filter((c) => c.imageId === image.id)
            .map((c) => c.names?.[0] ?? c.id)
            .slice(0, 100),
          reason: 'stopped-container',
          size: image.size,
        }));
        const retentionPerReleaseRepo = pressure
          ? Math.min(
              policy.keepReleaseImagesPerRepo,
              policy.lowDiskKeepReleaseImagesPerRepo ?? policy.keepReleaseImagesPerRepo,
            )
          : policy.keepReleaseImagesPerRepo;
        const running = new Set(
          containers.filter((c) => !stopped.includes(c)).map((c) => c.imageId),
        );
        const { plan, retained } = planImageRetention({
          projectImages,
          images,
          inUseImageIds,
          runningImageIds: running,
          keepPerRepo,
          keepReleaseImagesPerRepo: retentionPerReleaseRepo,
          untaggedReleaseImageMinAgeMs: policy.untaggedReleaseImageMinAgeMs,
          dropUnselectedGenerations: pressure,
          now: now(),
        });
        if (pinned.length > 0) {
          const unpinned = planImageRetention({
            projectImages,
            images,
            inUseImageIds: running,
            runningImageIds: running,
            keepPerRepo,
            keepReleaseImagesPerRepo: retentionPerReleaseRepo,
            untaggedReleaseImageMinAgeMs: policy.untaggedReleaseImageMinAgeMs,
            dropUnselectedGenerations: pressure,
            now: now(),
          }).plan;
          report.stoppedContainerPins.reclaimableBytes = pinned
            .filter((image) => unpinned.some((entry) => entry.imageId === image.id))
            .reduce((sum, image) => sum + image.size, 0);
        }
        // Pins first: the bounded list must keep what blocks reclamation outright.
        report.keptImageReasons = [
          ...pins,
          ...retained.map((entry) => ({ ...entry, containers: [] })),
        ].slice(0, 100);
        for (const entry of plan) {
          try {
            // Recheck containers at deletion time; Docker's non-force removal is
            // the final backstop for a container created after this read.
            const current = await listContainers();
            if (current.some((container) => container.imageId === entry.imageId)) continue;
            if (docker.removeImage === undefined) continue;
            await docker.removeImage(entry.ref);
            report.imagesRemoved.push(entry.ref);
            report.estimatedImageBytes += entry.size;
            if (!removedImageIds.has(entry.imageId)) {
              const bytes = usage?.get(entry.imageId);
              if (bytes === undefined) completeUsage = false;
              else {
                // Removing a reference can merely untag an image whose other
                // references still retain every layer. Count only vanished IDs.
                const remaining = await listImages().catch(() => undefined);
                if (!remaining) completeUsage = false;
                else if (!remaining.some((image) => image.id === entry.imageId)) {
                  removedImageIds.add(entry.imageId);
                  exclusiveBytes += bytes;
                }
              }
            }
            if (completeUsage) report.exclusiveImageLayerBytes = exclusiveBytes;
            else delete report.exclusiveImageLayerBytes;
            if (entry.ref.startsWith(DEVCONTAINER_IMAGE_PREFIX) || entry.devcontainerBuild) {
              // The image is gone either way; a failed report is not a failed removal.
              try {
                await deps.onProjectImageRemoved?.({ ref: entry.ref, imageId: entry.imageId });
              } catch {
                // Reported or not, the removal itself succeeded.
              }
            }
          } catch (err) {
            // Most commonly a 409: a container grabbed the image between the
            // listing and the delete. Next pass re-evaluates.
            errors.push({ resource: `image ${entry.ref}`, message: errorMessage(err) });
          }
        }
      };
      if (deps.imageReferences) await deps.imageReferences.withSnapshot(sweep);
      else await sweep();
    } catch (err) {
      errors.push({ resource: 'images', message: errorMessage(err) });
    }
  }

  phaseDone('images');
  if (deps.imagesOnly) {
    for (const error of errors) log.warn(error, 'docker gc skipped a resource');
    report.endedAt = new Date(now()).toISOString();
    deps.onReport?.(report);
    return report;
  }

  // --- Superseded project relays -------------------------------------------
  // Deliberately its own listing rather than reusing the images step's: that step
  // is skipped whenever `listImages` is absent, and a relay leak must still be
  // reclaimed then. Unlike the disk steps this one is NOT escalated under disk
  // pressure — the grace period exists to protect an in-flight provision, and a
  // full disk is no reason to strand a sandbox that is still coming up.
  if (!capacityOnly && policy.sweepSupersededRelays && docker.listContainers !== undefined) {
    try {
      const containers = await docker.listContainers();
      const plan = planRelaySweep({
        containers,
        nowMs: now(),
        minAgeMs: policy.relayMinAgeMs,
        held: deps.heldRelays?.() ?? [],
      });
      for (const relay of plan) {
        const currentContainers = await docker.listContainers();
        const matchingSandboxExists = currentContainers.some(
          (container) =>
            !isRelayComponent(container.labels?.[COMPONENT_LABEL]) &&
            container.labels?.[PROJECT_ID_LABEL] === relay.projectId &&
            container.labels?.[CONTAINER_GENERATION_LABEL] === relay.generation,
        );
        if (matchingSandboxExists) continue;
        // Re-read the hold too, for the same reason the sandbox check is repeated
        // here: a provision that began after the plan was computed is invisible to
        // it, and its relay exists before its sandbox does.
        //
        // A snapshot is enough, and no lock shared with the provisioner is needed,
        // because a provision can never come to hold a relay that is IN this plan.
        // The plan only names containers the listing already returned, a relay is
        // addressed by `sha256(projectId + containerGeneration)`, and a generation
        // is a fresh `randomUUID()` minted per container phase (`provisioner.ts`)
        // — never re-adopted, and the relay adapter has no name-conflict adoption
        // path. So a starting provision always creates a NEW container, which by
        // construction is not in this plan. If generations ever stop being unique
        // per start, this reasoning fails and the check has to become a shared
        // reservation.
        const heldNow = new Set(
          [...(deps.heldRelays?.() ?? [])].map((held) =>
            generationKey(held.projectId, held.containerGeneration),
          ),
        );
        if (heldNow.has(generationKey(relay.projectId, relay.generation))) continue;
        let stopError: unknown;
        try {
          await docker.stopContainer(relay.id);
        } catch (err) {
          if (!(err instanceof DockerError && err.kind === 'container_not_found')) stopError = err;
        }
        try {
          await docker.removeContainer(relay.id);
          report.relaysRemoved.push(relay.name);
          log.info(
            { relay: relay.name, projectId: relay.projectId, generation: relay.generation },
            'docker gc removed a superseded project relay',
          );
        } catch (err) {
          if (err instanceof DockerError && err.kind === 'container_not_found') {
            report.relaysRemoved.push(relay.name);
            continue;
          }
          const message =
            stopError === undefined
              ? errorMessage(err)
              : `stop: ${errorMessage(stopError)}; remove: ${errorMessage(err)}`;
          errors.push({ resource: `relay ${relay.name}`, message });
        }
      }
    } catch (err) {
      errors.push({ resource: 'relays', message: errorMessage(err) });
    }
  }

  // --- Dangling volumes (anonymous + orphaned builder state) ---------------
  // One dangling listing feeds both planners: anonymous volumes (leaked by the
  // pre-v=true teardown path) and orphaned buildx builder state volumes. Their
  // name shapes are disjoint, so a volume is claimed by at most one planner.
  if (!capacityOnly && docker.listVolumes !== undefined && docker.removeVolume !== undefined) {
    try {
      const volumes = await docker.listVolumes({ danglingOnly: true });
      const nowMs = now();
      const anonymous = planVolumeSweep({ volumes, nowMs, minAgeMs: volumeMinAgeMs });
      const builder = policy.sweepOrphanedBuilderVolumes
        ? planBuilderVolumeSweep({ volumes, nowMs, minAgeMs: volumeMinAgeMs })
        : [];
      const targets = [
        ...anonymous.map((name) => ({ name, builder: false })),
        ...builder.map((name) => ({ name, builder: true })),
      ];
      for (const target of targets) {
        try {
          await docker.removeVolume(target.name);
          if (target.builder) report.builderVolumesRemoved += 1;
          else report.volumesRemoved += 1;
        } catch (err) {
          errors.push({ resource: `volume ${target.name}`, message: errorMessage(err) });
        }
      }
    } catch (err) {
      errors.push({ resource: 'volumes', message: errorMessage(err) });
    }
  }

  // --- Build cache ---------------------------------------------------------
  if (docker.pruneBuildCache !== undefined && policy.buildCacheMaxAgeMs !== undefined) {
    try {
      // Under disk pressure the age cutoff would spare exactly the cache that
      // filled the disk: a busy day of builds is all younger than three days.
      // Unused cache only costs a slower next build, so drop all of it then.
      report.buildCacheBytes = await docker.pruneBuildCache(
        pressure
          ? {}
          : { untilHours: Math.max(1, Math.round(policy.buildCacheMaxAgeMs / 3_600_000)) },
      );
    } catch (err) {
      errors.push({ resource: 'build cache', message: errorMessage(err) });
    }
  }
  phaseDone('buildCache');
  if (freeBytes !== undefined) {
    try {
      const after = await (deps.freeBytes?.() ??
        (deps.dataRoot ? probeFreeBytes(deps.dataRoot) : Promise.resolve(undefined)));
      if (after !== undefined) report.measuredFreeBytesDelta = after - freeBytes;
    } catch {
      // Measurement failure cannot erase an already completed reclamation report.
    }
  }

  log.info(
    {
      images: report.imagesRemoved.length,
      estimatedImageBytes: report.estimatedImageBytes,
      volumes: report.volumesRemoved,
      builderVolumes: report.builderVolumesRemoved,
      relays: report.relaysRemoved.length,
      buildCacheBytes: report.buildCacheBytes,
      containersRemoved: report.containersRemoved.length,
      stoppedContainerPins: report.stoppedContainerPins,
      lowDisk,
      ...(freeBytes !== undefined ? { freeBytes } : {}),
      errors: errors.length,
      scope,
      durationMs: Date.now() - startedAt,
      phaseMs,
    },
    'docker gc pass complete',
  );
  if (pressure && report.imagesRemoved.length === 0 && report.stoppedContainerPins.images > 0) {
    log.warn(
      report.stoppedContainerPins,
      'docker gc kept images pinned by stopped containers under disk pressure',
    );
  }
  for (const error of errors) {
    log.warn(error, 'docker gc skipped a resource');
  }
  report.endedAt = new Date(now()).toISOString();
  deps.onReport?.(report);
  return report;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Hour of day (local) for the daily pass. Kept in the small hours because the
 *  sweep competes with project work for disk and daemon time, and nothing it
 *  reclaims is urgent — sandbox image generations are superseded whenever the
 *  relay reconciler recreates a sandbox, which is its own trigger, not a clock. */
const DOCKER_GC_HOUR = 4;
const DAY_MS = 24 * 60 * 60_000;

/** Delay before the boot pass. A restart is the moment stale state from the
 *  previous process is most likely to be lying around, but the server should
 *  finish coming up (migrations, provisioner reconcile) before doing disk work. */
const DOCKER_GC_BOOT_DELAY_MS = 5 * 60_000;

/** How often free space is probed between the scheduled passes. */
const DOCKER_GC_PRESSURE_CHECK_MS = 10 * 60_000;

/** Minimum time between two passes started by low free space. */
const DOCKER_GC_PRESSURE_MIN_SPACING_MS = 30 * 60_000;

/** `full` is the maintenance pass. `build-capacity` serves a build waiting for
 *  storage: policy-eligible stopped containers, images and build cache. Runner
 *  caches and worktrees stay outside this bounded pass; their maintenance can
 *  outlast the waiting build's admission deadline. */
export type DockerGcScope = 'full' | 'build-capacity';

export interface DockerGcScheduler {
  stop(): void;
  /** Run one pass now (test seam; does not touch the timer). */
  runOnce(): Promise<DockerGcReport>;
  /** One build-capacity pass; callers during a pass share it. It does not wait
   *  for a running maintenance pass, whose image step it would only repeat. */
  reclaimBuildCapacity(): Promise<DockerGcReport>;
}

export function startDockerGcScheduler(deps: DockerGcDeps): DockerGcScheduler {
  const policy: DockerGcPolicy = { ...DEFAULT_DOCKER_GC_POLICY, ...deps.policy };
  const now = deps.now ?? Date.now;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pressureTimer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;
  let running = false;
  let lastPassAt: number | undefined;
  let flight: Promise<DockerGcReport> | undefined;
  const collect = (): Promise<DockerGcReport> => {
    if (flight) return flight;
    running = true;
    lastPassAt = now();
    flight = runDockerGc(deps).finally(() => {
      running = false;
      flight = undefined;
    });
    return flight;
  };

  let capacityFlight: Promise<DockerGcReport> | undefined;
  const reclaimBuildCapacity = (): Promise<DockerGcReport> => {
    capacityFlight ??= runDockerGc(deps, 'build-capacity').finally(() => {
      capacityFlight = undefined;
    });
    return capacityFlight;
  };

  const pass = async (): Promise<void> => {
    if (running || stopped) return;
    running = true;
    lastPassAt = now();
    try {
      await collect();
    } catch (err) {
      deps.log.warn({ err }, 'docker gc pass failed');
    } finally {
      running = false;
    }
  };

  const run = async (): Promise<void> => {
    await pass();
    scheduleDaily();
  };

  const scheduleDaily = (): void => {
    if (stopped) return;
    const current = new Date(now());
    const next = new Date(current);
    next.setHours(DOCKER_GC_HOUR, 0, 0, 0);
    if (next.getTime() <= current.getTime()) next.setTime(next.getTime() + DAY_MS);
    timer = setTimeout(() => void run(), next.getTime() - current.getTime());
    timer.unref?.();
  };

  // The daily pass alone let a day of builds fill the disk between two runs:
  // nothing looked at free space until 04:00. Probe it on a short interval and
  // run an extra pass once it drops below the low-disk threshold, spaced so a
  // disk the pass cannot relieve does not keep the daemon busy.
  const checkPressure = async (): Promise<void> => {
    if (running || stopped || policy.lowDiskFreeBytes === undefined) return;
    if (lastPassAt !== undefined && now() - lastPassAt < DOCKER_GC_PRESSURE_MIN_SPACING_MS) return;
    const freeBytes =
      deps.freeBytes !== undefined
        ? await deps.freeBytes()
        : deps.dataRoot !== undefined
          ? await probeFreeBytes(deps.dataRoot)
          : undefined;
    if (freeBytes === undefined || freeBytes >= policy.lowDiskFreeBytes) return;
    deps.log.warn(
      { freeBytes, capacity: deps.describeCapacity?.().trim() },
      'docker gc running early: free disk space is low',
    );
    await pass();
  };

  timer = setTimeout(() => void run(), DOCKER_GC_BOOT_DELAY_MS);
  timer.unref?.();
  pressureTimer = setInterval(() => void checkPressure(), DOCKER_GC_PRESSURE_CHECK_MS);
  pressureTimer.unref?.();

  return {
    stop: () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
      if (pressureTimer !== undefined) clearInterval(pressureTimer);
      pressureTimer = undefined;
    },
    runOnce: collect,
    reclaimBuildCapacity,
  };
}

const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GiB`;

/** The bounded projection of a pass that runtime diagnostics expose. */
export function dockerGcDiagnostics(report: DockerGcReport) {
  return {
    observedAt: report.observedAt,
    ...(report.endedAt ? { endedAt: report.endedAt } : {}),
    containersRemoved: report.containersRemoved.slice(0, 100),
    imagesRemoved: report.imagesRemoved.length,
    lowDisk: report.lowDisk,
    errors: report.errors.length,
    // The count alone left a failing step undiagnosable from outside. Pull and
    // registry failures can quote URLs, so credentials and tokens are removed.
    errorDetails: report.errors.slice(0, 20).map((error) => ({
      resource: redactCheckoutOutput(error.resource).slice(0, 200),
      message: redactCheckoutOutput(error.message).slice(0, 500),
    })),
    freed: {
      estimatedImageBytes: report.estimatedImageBytes,
      exclusiveImageLayerBytes: report.exclusiveImageLayerBytes ?? null,
      buildCacheBytes: report.buildCacheBytes,
      volumesRemoved: report.volumesRemoved,
      builderVolumesRemoved: report.builderVolumesRemoved,
      relaysRemoved: report.relaysRemoved.length,
      measuredFreeBytesDelta: report.measuredFreeBytesDelta ?? null,
    },
    stoppedContainerPins: report.stoppedContainerPins,
    keptImageReasons: report.keptImageReasons,
    retainedContainers: report.retainedContainers,
  };
}

/** One line for a build that is still refused after a build-capacity pass: what
 *  the pass freed, and what it had to keep, so a retry is not the only advice. */
export function describeBuildCapacityReclamation(report: DockerGcReport): string {
  const layers =
    report.exclusiveImageLayerBytes === undefined
      ? 'exclusive layer bytes unavailable'
      : `${gib(report.exclusiveImageLayerBytes)} exclusive layers (lower bound)`;
  const freed =
    `Reclamation removed ${String(report.containersRemoved?.length ?? 0)} container(s) and ` +
    `${String(report.imagesRemoved.length)} image(s) (${gib(report.estimatedImageBytes)} apparent upper bound; ${layers}), ` +
    `plus ${gib(report.buildCacheBytes)} of build cache.`;
  const measured =
    report.measuredFreeBytesDelta === undefined
      ? ''
      : ` Filesystem free-space change: ${gib(report.measuredFreeBytesDelta)} (includes concurrent activity).`;
  const pins = report.stoppedContainerPins;
  const protectedReasons = [
    ...new Set(report.retainedContainers?.map((entry) => entry.reason) ?? []),
  ].slice(0, 5);
  return (
    freed +
    measured +
    (pins.images > 0
      ? ` Protected: ${gib(pins.estimatedBytes)} apparent image bytes pinned by ${String(pins.containers)} stopped container(s)` +
        (pins.reclaimableBytes === undefined
          ? '.'
          : `; ${gib(pins.reclaimableBytes)} of it is superseded, the rest is current images kept either way.`)
      : '') +
    (protectedReasons.length ? ` Retained: ${protectedReasons.join('; ')}.` : '')
  );
}
