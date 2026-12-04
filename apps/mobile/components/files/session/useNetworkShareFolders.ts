import type { ProjectNetworkShareFolder, VerityClient } from '@verity/mobile';
import { useEffect, useState } from 'react';

const NONE: ProjectNetworkShareFolder[] = [];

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
 * failed first load leaves the tab out rather than in the way of the others.
 */
export function useNetworkShareFolders(
  client: VerityClient,
  projectId: string | null,
  reloadKey: number,
): ProjectNetworkShareFolder[] {
  // Kept with the project they belong to, so another project's never show.
  const [loaded, setLoaded] = useState<{
    projectId: string;
    folders: ProjectNetworkShareFolder[];
  } | null>(null);
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    client.networkShares.listProjectFolders(projectId).then(
      (next) => {
        if (live) setLoaded({ projectId, folders: readableNetworkShareFolders(next) });
      },
      // A failed refresh keeps the last list; the pane reports what fails inside it.
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [client, projectId, reloadKey]);
  return loaded !== null && loaded.projectId === projectId ? loaded.folders : NONE;
}
