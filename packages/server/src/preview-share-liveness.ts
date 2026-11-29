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
    const connector = await deps.docker
      .inspectContainer(share.connectorContainerId ?? share.connectorContainerName)
      .catch((error: unknown) =>
        error instanceof DockerError && error.kind === 'container_not_found' ? null : undefined,
      );
    if (connector === null) continue;
    if (
      connector === undefined ||
      (connector.running && !(connector.env ?? []).includes('VERITY_PREVIEW_OFFLINE=1'))
    )
      live.push(share);
  }
  return live;
}

/**
 * A connector whose share has ended (or whose record is gone) serves nothing,
 * yet a stop that failed after the state change left it running, and nothing
 * else ever listed connectors. Containers are listed before shares: a share
 * record precedes its connector, so a connector listed here whose share is not
 * in an active state has ended for good. Returns the removed container ids.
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
  for (const connector of connectors) {
    const share = shares.get(connector.labels![SHARE_LABEL]!);
    if (share && ACTIVE_STATES.includes(share.state)) continue;
    await removeContainer(deps.docker, connector.id);
    removed.push(connector.id);
  }
  return removed;
}
