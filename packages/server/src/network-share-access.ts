// Whose network share level applies to a call, and what that level is. The
// folder's own level belongs to the project's owners and administrators; every
// other member who may work with agents has a level of their own per folder.
import type {
  EventStore,
  NetworkShareFolderAccess,
  ProjectNetworkShareFolderRecord,
} from '@verity/store';

/**
 * Who a call acts for. Without accounts there is one operator, who holds the
 * folder's own level. With accounts a turn acts for its person; a turn
 * without one (one Verity started itself, an automation from before sponsors
 * were recorded) has no access.
 */
export type NetworkShareActor =
  { kind: 'operator' } | { kind: 'user'; userId: string } | { kind: 'nobody' };

export type NetworkShareLevelOf = (
  folder: Pick<ProjectNetworkShareFolderRecord, 'id' | 'accessMode'>,
) => NetworkShareFolderAccess;

/** The actor's level in each of the project's folders, read once per call. */
export async function networkShareLevels(
  store: Pick<EventStore, 'networkShares'>,
  projectId: string,
  actor: NetworkShareActor,
): Promise<NetworkShareLevelOf> {
  if (actor.kind === 'operator') return (folder) => folder.accessMode;
  if (actor.kind === 'nobody') return () => 'none';
  const members = store.networkShares.members;
  const role = await members.role(projectId, actor.userId);
  if (role === 'owner') return (folder) => folder.accessMode;
  if (role === 'none') return () => 'none';
  const own = await members.memberLevels(projectId, actor.userId);
  return (folder) => own.get(folder.id) ?? 'none';
}

/** Whether a level allows reading, or with `write`, changing. */
export function networkShareLevelAllows(
  level: NetworkShareFolderAccess,
  need: 'read' | 'write',
): boolean {
  return need === 'write' ? level === 'read-write' : level !== 'none';
}
