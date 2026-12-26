import type { ProjectActivityReason } from './project-idle-sleep.js';
import type { SandboxUpdatePhase } from './sandbox-update-progress.js';
import type { ProjectRecord } from '@verity/store';
import { DockerError, type DockerClient, type ContainerInspect } from './docker.js';
import { SIGNING_BROKER_TOKEN_HASH_LABEL } from './git-signer.js';
import {
  CONTAINER_GENERATION_LABEL,
  PROJECT_ID_LABEL,
  containerGenerationOf,
} from './project-relay-migration.js';

type SandboxUpdateKind = 'normal' | 'security';
type SandboxUpdateCategory = 'software' | 'security' | 'configuration';
type SandboxUpdateState = 'current' | 'available' | 'unknown';

/**
 * Whether Verity's own automatic recreate is still expected to close the gap this
 * status names.
 *
 * Verity recreates every sandbox after a Server restart — the relays a new
 * process serves are new, so the previous generation's sandboxes are orphaned and
 * the reconciler rebuilds them onto the current image. `state: 'available'` is
 * therefore the normal, self-clearing state of the whole fleet for the first
 * minute after every Server update, and on its own says nothing an operator needs
 * to act on. This is the field that separates the two:
 *
 * - `converging` — the gap exists and the automatic repair is expected to close
 *   it: the reconciler has not reached this project yet, or is deferring around a
 *   turn in flight.
 * - `stalled` — the automatic repair has tried and failed repeatedly
 *   (`SANDBOX_SELF_REPAIR_FAILURE_LIMIT`). The sandbox keeps running on its old
 *   image; nothing will fix it without someone looking.
 *
 * Clients decide what to surface from this, not from `state` alone.
 */
type SandboxSelfRepairState = 'converging' | 'stalled';

export interface SandboxUpdateStatus {
  wakeFailure?: NonNullable<import('./sandbox-update-policy.js').SandboxUpdateState['wakeFailure']>;
  lifecycle?: import('./sandbox-lifecycle.js').UpdateLifecycle;
  state: SandboxUpdateState;
  kind: SandboxUpdateKind | null;
  category: SandboxUpdateCategory | null;
  reason: string | null;
  current: string | null;
  target: string | null;
  currentVersion: string | null;
  currentRevision: string | null;
  targetVersion: string | null;
  targetRevision: string | null;
  /** See {@link SandboxSelfRepairState}. The checker itself only ever reports
   *  `converging`: it compares images and knows nothing about the reconciler's
   *  attempts. The route that serializes a project overlays the verdict from
   *  `Provisioner.unrepairedSandboxes()`. */
  selfRepair: SandboxSelfRepairState;
  /**
   * Whether this update is waiting on a turn rather than on Verity.
   *
   * The reconciler never recreates a sandbox out from under a live turn, and for
   * an image update that deferral is unbounded — the sandbox is fully usable, so
   * nothing justifies killing working agent to swap it. A project that never goes
   * idle therefore waits forever, and `converging` alone would keep promising a
   * rebuild that cannot start for as long as it does.
   *
   * Set once the wait passes `IMAGE_UPDATE_DEFER_REPORT_AFTER_MS`, so it means "long
   * enough that someone should know", not merely "deferred this tick". Like
   * {@link selfRepair} the checker always reports `false` — it compares images
   * and knows nothing about turns — and the route overlays the answer from
   * `Provisioner.turnBlockedSandboxes()`.
   *
   * Additive rather than a third {@link SandboxSelfRepairState}: the app parses
   * that field as a closed enum, so a new member would fail the whole project
   * list on every already-installed client. An older app ignores this field and
   * still gets the `stalled` the route sets alongside it.
   */
  turnBlocked: boolean;
  /**
   * What holds a {@link turnBlocked} update off: a turn, a running dev server or
   * a shared preview — each ended differently, so a client can name the one that
   * applies instead of always asking for a turn to be cancelled. Empty when the
   * update is not blocked, or the probe could not say. Despite its name,
   * `turnBlocked` covers all three; it keeps that name for older clients.
   * A client must ignore members it does not know.
   */
  blockedBy: ProjectActivityReason[];
  scheduledTonight?: boolean;
  overdue?: boolean;
  recovery?: { state: 'checking' | 'ready' | 'failed'; at: number; detail: string };
  /**
   * The most recent failed automatic recreate of this sandbox, with its time.
   *
   * Without a time, an old failure reads as the current attempt's: a retry can
   * wait for the Server's single build slot while the earlier refusal is still
   * on screen. Cleared by a successful recreate. Like {@link selfRepair} the
   * checker always reports `null` and the route overlays the provisioner's
   * record, which the store keeps across a Server restart while the automatic
   * repair is still owed.
   */
  lastRepairFailure: { at: string; message: string } | null;
  /**
   * What Verity's own replacement of this sandbox is doing right now: waiting in
   * the Server's build queue (`ahead` builds before it, the running one
   * included), building the image, or starting the updated sandbox. Absent when
   * nothing is in flight. Like {@link selfRepair} the checker never sets it; the
   * route overlays the provisioner's answer. A client must ignore phases it does
   * not know.
   */
  progress?: { phase: SandboxUpdatePhase; ahead: number | null; since: string };
}

/**
 * The half of an update check that does not depend on the project.
 *
 * The default image, its labels, the toolkit ref and the broker token hash are
 * the same answer for every project in one request, but each of them costs a
 * Docker or registry round trip to produce. Resolving them per project
 * multiplied one answer by the project count on every overview poll, so
 * `statusAll` resolves this once and each project then only needs its own
 * container inspect.
 */
interface SandboxUpdateTarget {
  defaultProjectImage: string;
  targetVersion?: string | undefined;
  toolkitFeatureRef?: string | undefined;
  signingBrokerTokenHash?: string | undefined;
  targetLabels?: Record<string, string> | undefined;
}

export type SandboxUpdateObservation = (
  projectId: string,
  status: SandboxUpdateStatus,
  source?: Pick<ProjectRecord, 'state' | 'stateChangedAt' | 'imageRef' | 'imageOverrideRef'>,
) => void;

export interface SandboxUpdateChecker {
  status(project: ProjectRecord, options?: { fresh?: boolean }): Promise<SandboxUpdateStatus>;
  /**
   * Check many projects against one shared target, keyed by project id.
   *
   * Prefer this over a loop of `status()` wherever several projects are checked
   * to answer one request: that loop is what fanned `GET /projects` out into P
   * registry walks. `status()` remains for the single-project routes, where
   * there is no batch to share a target with and the answer must be fresh.
   */
  statusAll(projects: readonly ProjectRecord[]): Promise<Map<string, SandboxUpdateStatus>>;
  /**
   * Hear every status this checker computes, whichever read or tick asked for
   * it, so a change can be announced to live views (ADR 0033) without a
   * checker of its own. Returns the function that stops listening.
   */
  observe?(listener: SandboxUpdateObservation): () => void;
  /**
   * Reuse each project's last container inspection while `source` follows
   * Docker's event stream, until an event names the project or the stream may
   * have missed one. Reads then cost no inspect per running sandbox. Returns
   * the function that stops trusting `source`.
   */
  trustInspections?(source: InspectionTrust): () => void;
}

/** What the checker needs to know whether a held inspection is current. */
export interface InspectionTrust {
  following(): boolean;
  onContainerChange(listener: (projectId: string | undefined) => void): () => void;
}

export type SandboxRefSource = string | (() => Promise<string | undefined>);
export type SandboxVersionSource = string | ((imageRef: string) => Promise<string | undefined>);

const CURRENT: SandboxUpdateStatus = {
  state: 'current',
  kind: null,
  category: null,
  reason: null,
  current: null,
  target: null,
  currentVersion: null,
  currentRevision: null,
  targetVersion: null,
  targetRevision: null,
  selfRepair: 'converging',
  turnBlocked: false,
  blockedBy: [],
  lastRepairFailure: null,
};

/**
 * How long one resolved {@link SandboxUpdateTarget} is reused.
 *
 * The target is the same answer for every project and every client, and it costs
 * a docker image inspect plus — when the image cannot answer — a registry
 * manifest walk. `statusAll` already shares it within ONE request; without this
 * every poll from every device still repaid it, several times a minute forever,
 * to learn that the image did not change. A new image becomes visible one TTL
 * later, which is far below the time a rollout takes to reach a sandbox anyway.
 *
 * NO INVALIDATION HOOK, unlike the branch label: everything the target is built
 * from — the configured image ref, its labels, the toolkit feature ref, the
 * signing-broker token hash — is answered by a source this module only reads, so
 * there is no single edit for a hook to hang off. The TTL is therefore the whole
 * freshness contract, and it bounds every one of those inputs: a settings change
 * (or a broker token rotation) shows up in the update status within 30 s, and a
 * status that is at most one window behind is what the badge already means.
 */
const TARGET_TTL_MS = 30_000;

export function createSandboxUpdateChecker(args: {
  docker: DockerClient;
  defaultProjectImage: SandboxRefSource;
  defaultProjectImageVersion?: SandboxVersionSource | undefined;
  freshProjectImageVersion?: SandboxVersionSource | undefined;
  toolkitFeatureRef?: SandboxRefSource | undefined;
  signingBrokerTokenHash?: (() => Promise<string | null | undefined>) | undefined;
  /** Override {@link TARGET_TTL_MS} (tests). `0` disables the cache. */
  targetTtlMs?: number | undefined;
}): SandboxUpdateChecker {
  const resolveTargetUncached = async (
    pinned?: string,
    fresh = false,
  ): Promise<SandboxUpdateTarget | undefined> => {
    const defaultProjectImage = pinned ?? (await resolveSandboxRefSource(args.defaultProjectImage));
    if (defaultProjectImage === undefined) return undefined;
    const [targetLabels, toolkitFeatureRef, signingBrokerTokenHash] = await Promise.all([
      inspectImageLabels(args.docker, defaultProjectImage),
      resolveSandboxRefSource(args.toolkitFeatureRef),
      resolveSigningBrokerTokenHash(args.signingBrokerTokenHash),
    ]);
    const pinnedRegistry = pinned?.split('/')[0];
    const canResolveVersion =
      !pinned || (pinned.includes('/') && /[.:]/u.test(pinnedRegistry ?? ''));
    const versionSource = fresh ? args.freshProjectImageVersion : args.defaultProjectImageVersion;
    return {
      defaultProjectImage,
      targetLabels,
      // Asked of the registry only when the LOCAL image cannot answer.
      // `statusForInspect` prefers the label, so on the normal path — image
      // present, labels intact — an eagerly resolved version is a three-request
      // manifest walk whose result is then discarded.
      targetVersion:
        canResolveVersion && imageVersion(targetLabels) === null
          ? await resolveSandboxVersion(
              pinned && typeof versionSource === 'string' ? undefined : versionSource,
              defaultProjectImage,
            )
          : undefined,
      toolkitFeatureRef,
      signingBrokerTokenHash,
    };
  };

  const targetWaiters: Array<() => void> = [];
  let activeTargets = 0;
  const resolveBoundedTarget = async (ref?: string, fresh = false) => {
    if (activeTargets >= 8) await new Promise<void>((resume) => targetWaiters.push(resume));
    else activeTargets++;
    try {
      return await resolveTargetUncached(ref, fresh);
    } finally {
      const next = targetWaiters.shift();
      if (next) next();
      else activeTargets--;
    }
  };

  // Stale-while-revalidate around that resolution, plus single-flight so a burst
  // of polls against a cold cache produces ONE registry walk rather than one per
  // request. Both failure shapes are paced by the TTL like any other answer — a
  // resolution that returns `undefined` because it could not tell, and one that
  // throws (see the catch below): retrying a broken registry on every poll is
  // what the cache exists to stop.
  const ttl = args.targetTtlMs ?? TARGET_TTL_MS;
  const targets = new Map<
    string | undefined,
    {
      cached?: { target: SandboxUpdateTarget | undefined; at: number };
      inFlight?: Promise<SandboxUpdateTarget | undefined> | undefined;
    }
  >();
  const targetLookups = new Map<string | undefined, Promise<SandboxUpdateTarget | undefined>>();
  const resolveTarget = async (pinned?: string): Promise<SandboxUpdateTarget | undefined> => {
    let entry = targets.get(pinned);
    if (!entry) {
      entry = {};
      if (targets.size >= 128) {
        for (const [ref, target] of targets) {
          if (target.cached && !target.inFlight && Date.now() - target.cached.at >= ttl) {
            targets.delete(ref);
            break;
          }
        }
      }
      if (targets.size < 128) targets.set(pinned, entry);
    }
    const current = entry;
    const refresh = () => {
      const existing = targetLookups.get(pinned);
      if (existing) return existing;
      current.inFlight = resolveBoundedTarget(pinned)
        .then((target) => {
          current.cached = { target, at: Date.now() };
          return target;
        })
        .catch(() => {
          const retained = current.cached?.target;
          current.cached = { target: retained, at: Date.now() };
          return retained;
        })
        .finally(() => {
          current.inFlight = undefined;
          targetLookups.delete(pinned);
        });
      targetLookups.set(pinned, current.inFlight);
      return current.inFlight;
    };
    if (ttl <= 0 || !current.cached) return refresh();
    if (Date.now() - current.cached.at >= ttl) void refresh();
    return current.cached.target;
  };

  // Inspections held while the event stream vouches for them. `generation`
  // moves with every change the stream reports, so an inspection that was on
  // its way when the container changed is not kept.
  let trust: InspectionTrust | undefined;
  let generation = 0;
  const generations = new Map<string, number>();
  const held = new Map<string, { key: string; inspection: Inspection }>();
  // Which container an inspection describes, as far as the store knows: a
  // recreate or rebuild moves the state or the image before its Docker event
  // may have arrived, and a recreated container usually keeps its name.
  const heldKey = (project: ProjectRecord): string =>
    JSON.stringify([
      project.containerName,
      project.state,
      project.stateChangedAt?.getTime() ?? null,
      project.imageRef ?? null,
    ]);
  const inspectProject = async (project: ProjectRecord, fresh = false): Promise<Inspection> => {
    if (project.state !== 'active' && project.state !== 'sleeping')
      return { ok: false, status: unknown('project is not active') };
    if (fresh) return inspectContainerOf(project);
    const trusted = trust?.following() === true;
    const kept = trusted ? held.get(project.id) : undefined;
    if (kept !== undefined && kept.key === heldKey(project)) return kept.inspection;
    const asked = { all: generation, project: generations.get(project.id) ?? 0 };
    const inspection = await inspectContainerOf(project);
    const unchanged =
      asked.all === generation && asked.project === (generations.get(project.id) ?? 0);
    // A failed inspect says nothing the next read should repeat.
    const failed = !inspection.ok && inspection.transient === true;
    if (trusted && unchanged && !failed && trust?.following() === true) {
      held.delete(project.id);
      held.set(project.id, { key: heldKey(project), inspection });
      if (held.size > 4_096) held.delete(held.keys().next().value!);
    }
    return inspection;
  };
  const inspectContainerOf = async (project: ProjectRecord): Promise<Inspection> => {
    let inspected: ContainerInspect;
    try {
      inspected = await args.docker.inspectContainer(project.containerName);
    } catch (error) {
      if (error instanceof DockerError && error.kind === 'container_not_found') {
        return { ok: false, status: unknown('container is not running') };
      }
      return { ok: false, status: unknown('container inspect failed'), transient: true };
    }
    if (project.state === 'sleeping') {
      if (
        inspected.running ||
        inspected.labels?.[PROJECT_ID_LABEL] !== project.id ||
        containerGenerationOf(inspected) === undefined
      ) {
        return { ok: false, status: unknown('sleeping sandbox could not be verified') };
      }
    } else if (!inspected.running) {
      return { ok: false, status: unknown('container is not running') };
    }
    return { ok: true, inspected };
  };

  const statusFrom = async (
    project: ProjectRecord,
    inspection: Inspection,
    lookup = resolveTarget,
  ): Promise<SandboxUpdateStatus> => {
    if (!inspection.ok) return inspection.status;
    const target = await lookup(project.imageOverrideRef || undefined);
    return target === undefined
      ? unknown(
          project.imageOverrideRef
            ? 'pinned project image is unavailable'
            : 'default project image is unavailable',
        )
      : statusForInspect(inspection.inspected, {
          ...target,
          ...(project.imageOverrideRef === inspection.inspected.image && project.imageOverrideRef
            ? { toolkitFeatureRef: undefined }
            : {}),
          requireComparableBase: project.state === 'sleeping' || Boolean(project.imageOverrideRef),
        });
  };

  const listeners = new Set<SandboxUpdateObservation>();
  const report = (project: ProjectRecord, status: SandboxUpdateStatus): SandboxUpdateStatus => {
    for (const listener of [...listeners]) {
      try {
        listener(project.id, status, project);
      } catch {
        // A listener must not fail the read that computed the status.
      }
    }
    return status;
  };

  return {
    async status(project, options) {
      const inspection = await inspectProject(project, options?.fresh);
      return report(
        project,
        await statusFrom(
          project,
          inspection,
          options?.fresh ? (ref) => resolveBoundedTarget(ref, true) : resolveTarget,
        ),
      );
    },
    async statusAll(projects) {
      const requested = new Map<string | undefined, ReturnType<typeof resolveTarget>>();
      const lookup = (ref?: string) => {
        const existing = requested.get(ref);
        if (existing) return existing;
        const resolution = resolveTarget(ref);
        requested.set(ref, resolution);
        return resolution;
      };
      const results = new Array<[string, SandboxUpdateStatus]>(projects.length);
      let cursor = 0;
      const checkNext = async () => {
        for (;;) {
          const index = cursor++;
          const project = projects[index];
          if (!project) return;
          const inspection = await inspectProject(project);
          results[index] = [
            project.id,
            report(project, await statusFrom(project, inspection, lookup)),
          ];
        }
      };
      await Promise.all(Array.from({ length: Math.min(8, projects.length) }, checkNext));
      return new Map(results);
    },
    observe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    trustInspections(source) {
      trust = source;
      held.clear();
      const stopListening = source.onContainerChange((projectId) => {
        if (projectId === undefined) {
          generation += 1;
          held.clear();
          generations.clear();
          return;
        }
        generations.set(projectId, (generations.get(projectId) ?? 0) + 1);
        if (generations.size > 4_096) {
          // A forgotten project restarts at 0; moving every generation keeps
          // an answer under way for it from passing as current.
          generations.delete(generations.keys().next().value!);
          generation += 1;
        }
        held.delete(projectId);
      });
      return () => {
        stopListening();
        if (trust === source) trust = undefined;
        generation += 1;
        held.clear();
      };
    },
  };
}

/** What a container showed: only facts about the container, never the
 * comparison with the target, which every read makes afresh. `transient`
 * marks a failure that says nothing the next read should repeat. */
type Inspection =
  | { ok: true; inspected: ContainerInspect }
  | { ok: false; status: SandboxUpdateStatus; transient?: true };

async function resolveSigningBrokerTokenHash(
  source: (() => Promise<string | null | undefined>) | undefined,
): Promise<string | undefined> {
  try {
    return (await source?.()) ?? undefined;
  } catch {
    return undefined;
  }
}

async function resolveSandboxVersion(
  source: SandboxVersionSource | undefined,
  imageRef: string,
): Promise<string | undefined> {
  try {
    const version = typeof source === 'function' ? await source(imageRef) : source;
    return versionFromRef(version) ?? version;
  } catch (error) {
    // Swallowing this left an unbounded registry call with no trace at all —
    // the target version simply went missing and the row rendered as if the
    // registry had answered "no version".
    warnVersionResolutionFailed(imageRef, error);
    return undefined;
  }
}

const versionWarnings = new Map<string, number>();

/** Forget which refs have been reported. Exported for tests, which share refs. */
export function clearSandboxVersionWarnings(): void {
  versionWarnings.clear();
}

/** How long one failing ref stays quiet after it has been reported once. */
const VERSION_WARNING_COOLDOWN_MS = 60_000;

/**
 * Report a failed version resolution at most once a minute per ref.
 *
 * The caller behind this is a poll, and the resolver caches its failures — so
 * an outage would otherwise reprint the same line for every client on every
 * refresh, several times a minute, for as long as it lasts.
 */
function warnVersionResolutionFailed(imageRef: string, error: unknown): void {
  const now = Date.now();
  const lastWarned = versionWarnings.get(imageRef);
  if (lastWarned !== undefined && now - lastWarned < VERSION_WARNING_COOLDOWN_MS) return;
  versionWarnings.set(imageRef, now);
  console.warn(
    `verity: could not resolve the sandbox image version for ${imageRef}: ${String(error)}`,
  );
}

async function resolveSandboxRefSource(
  source: SandboxRefSource | undefined,
): Promise<string | undefined> {
  return typeof source === 'function' ? await source() : source;
}

async function inspectImageLabels(
  docker: DockerClient,
  imageRef: string,
): Promise<Record<string, string> | undefined> {
  try {
    return await docker.inspectImageLabels?.(imageRef);
  } catch {
    return undefined;
  }
}

export function statusForInspect(
  inspected: Pick<ContainerInspect, 'image' | 'labels'>,
  args: {
    defaultProjectImage: string;
    targetVersion?: string | undefined;
    toolkitFeatureRef?: string | undefined;
    signingBrokerTokenHash?: string | undefined;
    targetLabels?: Record<string, string> | undefined;
    requireComparableBase?: boolean;
  },
): SandboxUpdateStatus {
  const image = inspected.image ?? null;
  const labels = inspected.labels ?? {};
  const targetVersion = imageVersion(args.targetLabels) ?? args.targetVersion ?? null;
  const targetRevision = imageRevision(args.targetLabels);
  const toolkit = devcontainerToolkitRef(labels);
  if (
    toolkit !== null &&
    args.toolkitFeatureRef !== undefined &&
    toolkit !== args.toolkitFeatureRef
  ) {
    return available({
      reason: 'Sandbox toolkit update available',
      current: toolkit,
      target: args.toolkitFeatureRef,
      // The target here is a Feature ref, whose labels nothing in this module
      // resolves — so this is the base image's class, not the toolkit's. Still the
      // closer of the two available answers: the base image and the toolkit ship
      // from the same release, while the CONTAINER's labels describe the build
      // being replaced. Reads `normal` until a Feature-side class exists to ask.
      kind: updateKind(args.targetLabels),
      category: updateCategory(args.targetLabels),
      currentVersion: imageVersion(labels),
      currentRevision: imageRevision(labels),
      targetVersion,
      targetRevision,
    });
  }

  if (
    args.signingBrokerTokenHash !== undefined &&
    labels[CONTAINER_GENERATION_LABEL] === undefined &&
    labels[SIGNING_BROKER_TOKEN_HASH_LABEL] !== args.signingBrokerTokenHash
  ) {
    return available({
      reason:
        labels[SIGNING_BROKER_TOKEN_HASH_LABEL] === undefined
          ? 'signing broker token metadata missing'
          : 'signing broker token update available',
      current:
        labels[SIGNING_BROKER_TOKEN_HASH_LABEL] === undefined
          ? 'missing signing broker token metadata'
          : 'stale signing broker token',
      target: 'current signing broker token',
      // Not read from any labels, unlike every other branch here. What this one
      // offers is a re-issued token, not an image, so the target image's class
      // says nothing about it — inheriting it would let an ordinary token refresh
      // announce itself as a security update because some unrelated release
      // happened to be one. The container's own labels, which this used to read,
      // were no better: they describe the build being replaced.
      kind: 'normal',
      category: 'configuration',
    });
  }

  if (image === args.defaultProjectImage) {
    return {
      ...CURRENT,
      current: image ?? labels['org.opencontainers.image.revision'] ?? null,
      target: args.defaultProjectImage,
      currentVersion: imageVersion(labels),
      currentRevision: imageRevision(labels),
      targetVersion: targetVersion ?? imageVersion(labels),
      targetRevision: targetRevision ?? imageRevision(labels),
    };
  }

  // A devcontainer build produces a derived image, so its image id can never
  // equal the configured base image. Docker carries the base image's OCI labels
  // into that derived image, though, which lets us distinguish a genuinely old
  // base from the expected derived-image id mismatch. Toolkit and broker drift
  // were handled above; matching base metadata plus a matching toolkit is the
  // authoritative current identity for this image.
  if (toolkit !== null) {
    const managedBase = labels['org.opencontainers.image.title'] === 'heey-global/verity-sandbox';
    const baseDrift =
      managedBase &&
      sandboxBaseMetadataDiffers(
        labels,
        args.targetLabels,
        args.targetVersion,
        args.requireComparableBase,
      );
    if (baseDrift === undefined) return unknown('sandbox base image metadata is unavailable');
    if (baseDrift) {
      return available({
        reason: 'sandbox image update available',
        current: image,
        target: args.defaultProjectImage,
        kind: updateKind(args.targetLabels),
        category: updateCategory(args.targetLabels),
        currentVersion: imageVersion(labels),
        currentRevision: imageRevision(labels),
        targetVersion,
        targetRevision,
      });
    }
    return {
      ...CURRENT,
      current: toolkit,
      target: args.toolkitFeatureRef ?? toolkit,
    };
  }

  if (labels['org.opencontainers.image.title'] === 'heey-global/verity-sandbox') {
    if (image !== null) {
      return available({
        reason: 'sandbox image update available',
        current: image,
        target: args.defaultProjectImage,
        kind: updateKind(args.targetLabels),
        category: updateCategory(args.targetLabels),
        currentVersion: imageVersion(labels),
        currentRevision: imageRevision(labels),
        targetVersion,
        targetRevision,
      });
    }
    return {
      ...CURRENT,
      current: labels['org.opencontainers.image.revision'] ?? null,
      target: args.defaultProjectImage,
      currentVersion: imageVersion(labels),
      currentRevision: imageRevision(labels),
      targetVersion: targetVersion ?? imageVersion(labels),
      targetRevision: targetRevision ?? imageRevision(labels),
    };
  }

  return unknown('project uses a custom image');
}

function devcontainerToolkitRef(labels: Record<string, string>): string | null {
  const raw = labels['devcontainer.metadata'];
  if (raw === undefined) return null;
  try {
    const metadata = JSON.parse(raw) as unknown;
    if (!Array.isArray(metadata)) return null;
    for (const item of metadata) {
      if (typeof item !== 'object' || item === null || !('id' in item)) continue;
      const id = (item as { id?: unknown }).id;
      if (
        typeof id === 'string' &&
        id.startsWith('ghcr.io/heey-global/verity/verity-sandbox-toolkit')
      ) {
        return id;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * The security class of the update being OFFERED, read off the target image.
 *
 * The labels to ask are the target's, never the running container's. The label is
 * stamped at build time onto the artifact it describes (ADR 0004), so a container
 * carrying it is one that already HAS the security fix — reading it there answers
 * the opposite question and answers it backwards: every sandbox that had been
 * updated would report a security update pending, and the one still running the
 * vulnerable image would report a normal one, which is the single case the
 * distinction exists for.
 *
 * Nothing in this repository stamps the label yet (no LABEL in
 * `deploy/verity-sandbox.Dockerfile` or its workflow), so today every answer here
 * is `normal`/`software`. That is the honest answer for a fleet whose publisher
 * does not classify its releases — and it is `undefined`-safe for the same
 * reason the target itself is optional: a registry that could not be reached
 * yields no labels, and an unreachable registry is not evidence of a security
 * release.
 */
function updateKind(labels: Record<string, string> | undefined): SandboxUpdateKind {
  return labels?.['dev.heey.verity.update.kind'] === 'security' ? 'security' : 'normal';
}

function updateCategory(labels: Record<string, string> | undefined): SandboxUpdateCategory {
  return updateKind(labels) === 'security' ? 'security' : 'software';
}

function imageVersion(labels: Record<string, string> | undefined): string | null {
  const version = labels?.['org.opencontainers.image.version'];
  return version && version.trim().length > 0 ? version.trim() : null;
}

function sandboxBaseMetadataDiffers(
  currentLabels: Record<string, string>,
  targetLabels: Record<string, string> | undefined,
  fallbackTargetVersion: string | undefined,
  requireComparable = false,
): boolean | undefined {
  const currentVersion = imageVersion(currentLabels);
  const targetVersion = imageVersion(targetLabels) ?? fallbackTargetVersion ?? null;
  const currentRevision = imageRevision(currentLabels);
  const targetRevision = imageRevision(targetLabels);
  if (requireComparable) {
    const versions = currentVersion !== null && targetVersion !== null;
    const revisions = currentRevision !== null && targetRevision !== null;
    if (!versions && !revisions) return undefined;
    return (
      (versions && currentVersion !== targetVersion) ||
      (revisions && currentRevision !== targetRevision)
    );
  }
  // A derived image id cannot be compared with its base image id. Without one
  // complete comparable metadata dimension we cannot prove that the inherited
  // base is current, so keep the update visible rather than suppressing a real
  // rebuild after label loss or a failed target-image inspection.
  if (currentVersion === null && currentRevision === null) return true;
  if (targetVersion === null && targetRevision === null) return true;
  return (
    (targetVersion !== null && currentVersion !== targetVersion) ||
    (targetRevision !== null && currentRevision !== targetRevision)
  );
}

function imageRevision(labels: Record<string, string> | undefined): string | null {
  const revision = labels?.['org.opencontainers.image.revision'];
  return revision && revision.trim().length > 0 ? revision.trim() : null;
}

function versionFromRef(ref: string | undefined): string | undefined {
  if (ref === undefined) return undefined;
  const tag = ref.match(/:v?([0-9]+(?:\.[0-9]+){2}(?:[-.][A-Za-z0-9]+)*)$/)?.[1];
  return tag === undefined ? undefined : `v${tag}`;
}

function available(args: {
  reason: string;
  current: string | null;
  target: string;
  kind: SandboxUpdateKind;
  category: SandboxUpdateCategory;
  currentVersion?: string | null;
  currentRevision?: string | null;
  targetVersion?: string | null;
  targetRevision?: string | null;
}): SandboxUpdateStatus {
  return {
    state: 'available',
    kind: args.kind,
    category: args.category,
    reason: args.reason,
    current: args.current,
    target: args.target,
    currentVersion: args.currentVersion ?? null,
    currentRevision: args.currentRevision ?? null,
    targetVersion: args.targetVersion ?? null,
    targetRevision: args.targetRevision ?? null,
    selfRepair: 'converging',
    turnBlocked: false,
    blockedBy: [],
    lastRepairFailure: null,
  };
}

function unknown(reason: string): SandboxUpdateStatus {
  return {
    state: 'unknown',
    kind: null,
    category: null,
    reason,
    current: null,
    target: null,
    currentVersion: null,
    currentRevision: null,
    targetVersion: null,
    targetRevision: null,
    selfRepair: 'converging',
    turnBlocked: false,
    blockedBy: [],
    lastRepairFailure: null,
  };
}
