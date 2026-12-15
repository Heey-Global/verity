// What a refused or failed sandbox recreate tells its caller. The Sandbox page
// shows these texts as they are, so each one names the project and what to do,
// and none of them is the bare "internal error" the generic handler returns.
import { PROJECT_IMAGE_REBUILDING_WARNING } from '@verity/events';
import type { ProjectRecord } from '@verity/store';

import { PreviewShareConflictError } from './preview-network-policy.js';

/** A stable reason beside the text, for clients that act on it. */
export type RecreateRefusalCode = 'already_rebuilding' | 'project_active' | 'preview_conflict';

export interface RecreateRefusal {
  code: RecreateRefusalCode;
  error: string;
}

/** How a project is named to the reader: its own name, never its ID alone. */
export function projectLabel(project: Pick<ProjectRecord, 'id' | 'name'>): string {
  const name = project.name.trim();
  return name ? `“${name}”` : project.id;
}

/**
 * A rebuild already under way, also one started from another device: the page
 * there knew nothing of it and offered the button. A second request used to
 * reach the replacement while the first one ran and fail as an internal error.
 */
export function activeRebuildRefusal(
  project: Pick<ProjectRecord, 'id' | 'name' | 'provisionWarning'>,
): RecreateRefusal | undefined {
  if (project.provisionWarning !== PROJECT_IMAGE_REBUILDING_WARNING) return undefined;
  return {
    code: 'already_rebuilding',
    error: `A rebuild of ${projectLabel(project)} is already running. The sandbox keeps running until it is done.`,
  };
}

/** The provisioner's own refusal when another provision holds the project. */
export function alreadyProvisioning(error: Error): boolean {
  return /\bis already provisioning\b|\balready has a mutation in progress\b/u.test(error.message);
}

/** The names of the dev servers a recreate would stop, for the refusal text. */
export async function runningDevServerNames(
  store: {
    listInstances(filter: {
      projectId: string;
      desired: 'running';
    }): Promise<ReadonlyArray<{ serverId: string }>>;
    get(id: string): Promise<{ name: string } | undefined>;
  },
  projectId: string,
): Promise<string[]> {
  try {
    const ids = [
      ...new Set(
        (await store.listInstances({ projectId, desired: 'running' })).map((i) => i.serverId),
      ),
    ];
    const names = await Promise.all(ids.slice(0, 5).map(async (id) => (await store.get(id))?.name));
    return names.filter((name): name is string => typeof name === 'string' && name.length > 0);
  } catch {
    // The refusal stands without the names; they only make it clearer.
    return [];
  }
}

/**
 * A failure the provisioner did not classify. Preview conflicts are the
 * reader's to resolve; anything else is reported with its first line, so the
 * page says what failed instead of "internal error".
 */
export function describeRecreateFailure(
  error: unknown,
  project: Pick<ProjectRecord, 'id' | 'name'>,
): { status: 409 | 500; body: { error: string; code?: RecreateRefusalCode } } {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof PreviewShareConflictError || /active public preview/u.test(message))
    return {
      status: 409,
      body: {
        code: 'preview_conflict',
        error: `${projectLabel(project)} is shared as a preview — stop sharing it, then recreate`,
      },
    };
  let first = (message.split('\n')[0] ?? '').trim();
  for (const secret of [
    process.env.GITHUB_TOKEN,
    process.env.GH_TOKEN,
    process.env.VERITY_REGISTRY_AUTH,
  ])
    if (secret) first = first.split(secret).join('[redacted]');
  first = first.slice(0, 300);
  return {
    status: 500,
    body: {
      error: `Recreating the sandbox of ${projectLabel(project)} failed: ${first || 'unknown error'}`,
    },
  };
}
