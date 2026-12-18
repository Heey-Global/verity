import type { VerityClient, WikiMaintenanceStatus } from '@verity/mobile';
import { useEffect, useState } from 'react';

/**
 * How a project's Wiki maintenance is doing: `undefined` while it loads or when
 * it cannot be read, `null` from a server without the status. Only a line on
 * the start page, so a failure leaves the page as it was.
 */
export function useWikiMaintenance(
  client: VerityClient,
  projectId: string | null,
): WikiMaintenanceStatus | null | undefined {
  const [state, setState] = useState<{
    key: string | null;
    status: WikiMaintenanceStatus | null | undefined;
  }>({ key: null, status: undefined });
  useEffect(() => {
    if (projectId === null) return undefined;
    let active = true;
    Promise.resolve()
      .then(() => client.getWikiMaintenance(projectId))
      .then(
        (status) => {
          if (active) setState({ key: projectId, status });
        },
        () => {
          if (active) setState({ key: projectId, status: undefined });
        },
      );
    return () => {
      active = false;
    };
  }, [client, projectId]);
  return projectId !== null && state.key === projectId ? state.status : undefined;
}
