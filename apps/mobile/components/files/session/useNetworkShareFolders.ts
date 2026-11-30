import type { ProjectNetworkShareFolder, VerityClient } from '@verity/mobile';
import { useEffect, useState } from 'react';

/** The level the signed-in person holds; servers without member levels send the owners'. */
export const networkShareLevel = (folder: ProjectNetworkShareFolder) =>
  folder.viewerAccess ?? folder.accessMode;

/** The project's network share folders the signed-in person may open. */
export function readableNetworkShareFolders(
  folders: readonly ProjectNetworkShareFolder[],
): ProjectNetworkShareFolder[] {
  return folders.filter((folder) => !folder.stale && networkShareLevel(folder) !== 'none');
}

/**
 * The folders behind the Files sheet's Network shares tab, which appears only
 * while at least one of them can be read. Loaded again with `reloadKey`; a
 * failure leaves the tab out rather than in the way of the other tabs.
 */
export function useNetworkShareFolders(
  client: VerityClient,
  projectId: string | null,
  reloadKey: number,
): ProjectNetworkShareFolder[] {
  const [folders, setFolders] = useState<ProjectNetworkShareFolder[]>([]);
  useEffect(() => {
    if (!projectId) {
      setFolders([]);
      return;
    }
    let live = true;
    client.networkShares.listProjectFolders(projectId).then(
      (next) => {
        if (live) setFolders(readableNetworkShareFolders(next));
      },
      () => {
        if (live) setFolders([]);
      },
    );
    return () => {
      live = false;
    };
  }, [client, projectId, reloadKey]);
  return folders;
}
