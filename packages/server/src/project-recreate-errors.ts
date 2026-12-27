// What a refused or failed sandbox recreate tells its caller. The Sandbox page
// shows these texts as they are, so each one names the project and what to do,
// and none of them is the bare "internal error" the generic handler returns.
import type { ProjectRecord } from '@verity/store';

import { PreviewShareConflictError } from './preview-network-policy.js';
import { redactCheckoutOutput } from './session-repositories.js';

/** A stable reason beside the text, for clients that act on it. */
export type RecreateRefusalCode = 'already_rebuilding' | 'project_active' | 'preview_conflict';

/** How a project is named to the reader: its own name, never its ID alone. */
export function projectLabel(project: Pick<ProjectRecord, 'id' | 'name'>): string {
  const name = project.name.trim();
  return name ? `“${name}”` : project.id;
}

/**
 * The provisioner's own refusal while another provision of the project runs,
 * such as a rebuild started from another device. Decided by the running
 * operation, not by the stored rebuild notice: a notice left behind by a
 * crashed rebuild must never block the rebuild that repairs it.
 */
export function alreadyProvisioning(error: Error): boolean {
  return /\b(is already provisioning|already has a mutation in progress)\b/u.test(error.message);
}

/** The refusal for a lifecycle action while Verity itself is changing the
 *  sandbox: what is happening and what to do, never the barrier's internals. */
export function sandboxChangeInProgressMessage(
  project: Pick<ProjectRecord, 'id' | 'name'>,
): string {
  return `Verity is updating or repairing the sandbox of ${projectLabel(project)} right now. Try again when it finishes; Sandbox settings show its progress.`;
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
  limit = 5,
): Promise<string[]> {
  try {
    const ids = [
      ...new Set(
        (await store.listInstances({ projectId, desired: 'running' })).map((i) => i.serverId),
      ),
    ];
    const names = await Promise.all(
      ids.slice(0, limit).map(async (id) => (await store.get(id))?.name),
    );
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
  // Docker and Git messages can carry credentials in URLs or as tokens.
  let first = redactCheckoutOutput((message.split('\n')[0] ?? '').trim());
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
