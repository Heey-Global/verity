import type { EventStore, PublicPreviewShareRecord, PublicPreviewShareState } from '@verity/store';
import { DockerError, type DockerClient } from './docker.js';

const COMPONENT_LABEL = 'verity.component';
const SHARE_LABEL = 'verity.public-preview-share-id';
const ACTIVE_STATES: readonly PublicPreviewShareState[] = ['creating', 'active', 'revoking'];

type Deps = {
  store: Pick<EventStore, 'listPublicPreviewShares'>;
  docker: Pick<DockerClient, 'inspectContainer' | 'removeContainer' | 'listContainers'>;
};

/** Remove a container; one that is already gone is the desired end state. */
export async function removeContainer(
  docker: Pick<DockerClient, 'removeContainer'>,
  id: string,
): Promise<void> {
  try {
    await docker.removeContainer(id);
  } catch (error) {
    if (!(error instanceof DockerError && error.kind === 'container_not_found')) throw error;
  }
}

/**
 * Shares whose connector can reach the project now: those still being created
 * or revoked, and active ones whose connector runs without the offline page.
 * An active share whose sandbox stopped or was replaced keeps its link with an
 * offline connector until it expires or the sandbox returns. Such a link reads
 * no worktree, container or cache, so it must not hold storage collection: one
 * forgotten link kept a sleeping project's every worktree, stopped sandbox and
 * cache helper for up to its 30-day lifetime. A connector whose state cannot be
 * read counts as live.
 */
export async function livePublicShares(
  deps: Deps,
  projectId: string,
): Promise<PublicPreviewShareRecord[]> {
  const live: PublicPreviewShareRecord[] = [];
  for (const share of await deps.store.listPublicPreviewShares(projectId)) {
    if (!ACTIVE_STATES.includes(share.state)) continue;
    if (share.state !== 'active') {
      live.push(share);
      continue;
    }
    const inspect = (ref: string) =>
      deps.docker
        .inspectContainer(ref)
        .catch((error: unknown) =>
          error instanceof DockerError && error.kind === 'container_not_found' ? null : undefined,
        );
    // A replacement recreates the connector under the same name before the
    // record learns its id; a missing id therefore proves nothing on its own.
    let connector = await inspect(share.connectorContainerId ?? share.connectorContainerName);
    if (connector === null && share.connectorContainerId)
      connector = await inspect(share.connectorContainerName);
    if (connector === null) continue;
    if (
      connector === undefined ||
      // A restart policy putting the connector back serves again moments later.
      ((connector.running || connector.status === 'restarting') &&
        !(connector.env ?? []).includes('VERITY_PREVIEW_OFFLINE=1'))
    )
      live.push(share);
  }
  return live;
}

/**
 * A connector whose share has ended serves nothing, yet a stop that failed after
 * the state change left it running, and nothing else ever listed connectors.
 * Only a connector whose share this store records as ended is removed: the
 * record proves the connector is this installation's, while one without any
 * record may belong to another installation on the same daemon. Containers are
 * listed before shares, since a share record precedes its connector. Returns
 * the removed container ids.
 */
export async function sweepOrphanedConnectors(deps: Deps): Promise<string[]> {
  if (deps.docker.listContainers === undefined) return [];
  const connectors = (await deps.docker.listContainers()).filter(
    (container) =>
      container.labels?.[COMPONENT_LABEL] === 'public-preview-connector' &&
      container.labels[SHARE_LABEL] !== undefined,
  );
  if (connectors.length === 0) return [];
  const shares = new Map(
    (await deps.store.listPublicPreviewShares()).map((share) => [share.id, share]),
  );
  const removed: string[] = [];
  const failures: unknown[] = [];
  for (const connector of connectors) {
    const share = shares.get(connector.labels![SHARE_LABEL]!);
    if (!share || ACTIVE_STATES.includes(share.state)) continue;
    try {
      await removeContainer(deps.docker, connector.id);
      removed.push(connector.id);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length > 0)
    throw new AggregateError(failures, 'one or more ended preview connectors remain');
  return removed;
}

/**
 * The reconcile entry point: a connector that cannot be removed is reported,
 * not a failed reconcile, since every share may well have been reconciled.
 */
export async function sweepEndedConnectors(
  deps: Deps & { log?: Pick<Console, 'warn'> | undefined },
): Promise<void> {
  await sweepOrphanedConnectors(deps).catch((error: unknown) =>
    deps.log?.warn({ err: error }, 'ended public preview connectors remain'),
  );
}
