import type { EventStore } from '@verity/store';

/**
 * Whether the caller may stop a preview share. A share is named by its own id,
 * which the paired-route gate cannot resolve to a project, so these routes admit
 * every active user and decide here: the operator credential (no signed-in
 * person, already admitted by the gate) and administrators always; a member who
 * may execute in the share's project, the right that started it. `projectOf` is
 * asked only for a member and answers undefined for a share it does not know.
 */
export async function mayStopPreviewShare(
  store: Pick<EventStore, 'isActiveAdministrator' | 'hasProjectPermission'>,
  request: { localUserId?: string | null | undefined },
  projectOf: () => Promise<string | null | undefined> | string | null | undefined,
): Promise<boolean> {
  const viewer = request.localUserId;
  if (viewer === null || viewer === undefined) return true;
  if (await store.isActiveAdministrator(viewer)) return true;
  const projectId = await projectOf();
  if (projectId === null || projectId === undefined) return false;
  return store.hasProjectPermission(viewer, projectId, 'execute');
}
