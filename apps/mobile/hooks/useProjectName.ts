import { projectTitle, type VerityClient } from '@verity/mobile';

import { getVerityBaseUrl } from '../lib/client';
import { useOverviewProjects } from '../lib/overviewProjects';
import { useOverviewSelection } from '../lib/overviewTopics';

/**
 * The display name of a session's project, or `null` outside a project and
 * while it is unknown. It comes from the overview's shared store (ADR 0033), so
 * a rename elsewhere follows here; only this project renders the caller again.
 * A session opened before anything read the projects (from a link or a
 * notification) reads them once.
 */
export function useProjectName(
  client: VerityClient,
  projectId: string | null | undefined,
): string | null {
  const [, held] = useOverviewSelection(getVerityBaseUrl(), (overview) =>
    projectId ? overview.project(projectId) : undefined,
  );
  const listed = useOverviewProjects(client, Boolean(projectId) && held === undefined);
  if (!projectId) return null;
  return projectTitle(held ?? listed.find((project) => project.id === projectId)) ?? null;
}
