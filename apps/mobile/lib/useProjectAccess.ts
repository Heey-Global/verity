import type { VerityClient } from '@verity/mobile';
import { useEffect, useState } from 'react';

import { projectAccess, type ProjectAccess } from './projectAccess';

/**
 * The signed-in person's rights in one project, for a screen that needs them
 * without the project's live record. `undefined` until the project answered.
 * A project that could not be read, or a server that predates the rights,
 * leaves every action on offer, as `projectAccess` does: each route checks
 * again (ADR 0023 §1).
 */
export function useProjectAccess(
  client: VerityClient | null,
  projectId: string,
): ProjectAccess | undefined {
  const [access, setAccess] = useState<{ projectId: string; access: ProjectAccess }>();
  useEffect(() => {
    if (!client || projectId.length === 0) return;
    let active = true;
    void Promise.resolve()
      .then(() => client.getProject(projectId))
      .then(
        (detail) => projectAccess(detail.viewer),
        () => projectAccess(undefined),
      )
      .then((next) => {
        if (active) setAccess({ projectId, access: next });
      });
    return () => {
      active = false;
    };
  }, [client, projectId]);
  return access?.projectId === projectId ? access.access : undefined;
}
