import type { EventStore, PublicPreviewShareState } from '@verity/store';
import type { DockerClient } from './docker.js';
import { removeContainer } from './preview-share-liveness.js';
import type { PreviewShareManagerOptions } from './preview-share-manager.js';

const ACTIVE_STATES: readonly PublicPreviewShareState[] = ['creating', 'active', 'revoking'];

/** Upgrade path for an installation that shared previews through the direct
 * Kubernetes edge before it was removed (ADR 0012 D1). Without a configured
 * edge no `PreviewShareManager` exists, so nothing reconciles: connector
 * containers keep running against a sandbox forever and the share records stay
 * in a non-terminal state the API can no longer revoke. This sweep runs once at
 * startup in exactly that case and closes both out locally.
 *
 * It deliberately does not touch the edge. The installation no longer holds
 * cluster credentials, so it could not delete those objects even if they
 * existed; they carry `app.kubernetes.io/name=verity-preview-edge` and are
 * removed cluster-side (see `docs/handoffs/PUBLIC_PREVIEW_UPLINK_HANDOFF.md`).
 * Cutting the connector is what actually ends public access: the edge only
 * serves a share while the connector dials in. */
export async function sweepOrphanedPreviewShares(options: {
  store: EventStore;
  docker: DockerClient;
  now?: () => Date;
  onShareEnded?: PreviewShareManagerOptions['onShareEnded'];
}): Promise<number> {
  const now = options.now ?? (() => new Date());
  const shares = await options.store.listPublicPreviewShares();
  const failures: unknown[] = [];
  let swept = 0;
  for (const share of shares) {
    if (!ACTIVE_STATES.includes(share.state)) continue;
    try {
      await removeContainer(
        options.docker,
        share.connectorContainerId ?? share.connectorContainerName,
      );
      await options.store.transitionPublicPreviewShare(share.id, ACTIVE_STATES, 'revoked', {
        connectorContainerId: null,
        revokedAt: share.revokedAt ?? now(),
      });
      try {
        options.onShareEnded?.({
          id: share.id,
          managedInstanceId: share.managedInstanceId ?? null,
        });
      } catch {
        /* Cleanup remains complete if a listener fails. */
      }
      swept += 1;
    } catch (error) {
      // One unreachable container must not strand the remaining records.
      failures.push(error);
    }
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, 'one or more orphaned public previews did not close out');
  }
  return swept;
}
