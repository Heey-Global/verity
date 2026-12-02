import type { EventStore } from '@verity/store';

import { legacyAdministratorId } from './view-state-routes.js';

/**
 * Whether the caller may stop a preview share of `projectId`. A share is named by
 * its own id, which the paired-route gate cannot resolve to a project, so these
 * routes admit every active user and decide here: an administrator always, a
 * member who may execute in the share's project (the same right that started it).
 */
export async function mayStopPreviewShare(
  store: Pick<EventStore, 'isActiveAdministrator' | 'hasProjectPermission'>,
  request: { localUserId?: string | null | undefined },
  projectId: string | null | undefined,
): Promise<boolean> {
  const viewer = request.localUserId ?? legacyAdministratorId;
  if (await store.isActiveAdministrator(viewer)) return true;
  if (projectId === null || projectId === undefined) return false;
  return store.hasProjectPermission(viewer, projectId, 'execute');
}
