import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { EventStore } from '@verity/store';

type Store = Pick<EventStore, 'githubRepositories'>;
type Git = (args: readonly string[]) => Promise<{ stdout: string; stderr: string }>;

/** What the clone step does before bootstrapping an empty remote from an existing clone. */
export type ReplacedCheckoutHold =
  | { wait: true }
  | { wait: false; /** Run after the bootstrap push succeeded. */ settle: () => Promise<void> };

/**
 * Hold back the history of a deleted repository from its empty successor.
 *
 * Bootstrapping an empty remote pushes the clone's HEAD. After Verity followed a
 * repository that was deleted and recreated under the same name, that HEAD is
 * the deleted repository's history, so nothing is pushed until someone decided:
 * without a decision the project waits; `push` uploads the previous history;
 * `start_empty` keeps it under `refs/verity/replaced/<old ID>/` and leaves HEAD
 * unborn, so the bootstrap creates a fresh initial commit from an empty index.
 */
export async function holdReplacedCheckout(
  store: Store,
  projectId: string,
  git: Git,
  clonePath: string,
  defaultBranch: string,
): Promise<ReplacedCheckoutHold> {
  const replacement = await store.githubRepositories.checkoutReplacement(projectId);
  if (replacement === undefined) return { wait: false, settle: () => Promise.resolve() };
  if (replacement.decision === null) {
    await store.githubRepositories.awaitCheckoutDecision(projectId);
    return { wait: true };
  }
  const startEmpty = replacement.decision === 'start_empty';
  let keptHead: string | undefined;
  if (startEmpty) {
    const at = ['-C', clonePath];
    let head: string | undefined;
    try {
      head = (await git([...at, 'rev-parse', '--verify', 'HEAD'])).stdout.trim() || undefined;
    } catch {
      // Already unborn: nothing to keep.
    }
    const kept = `refs/verity/replaced/${replacement.previousRepositoryId}/${defaultBranch}`;
    if (head !== undefined) await git([...at, 'update-ref', kept, head]);
    keptHead = head;
    await git([...at, 'read-tree', '--empty']);
    await git([...at, 'update-ref', '-d', `refs/heads/${defaultBranch}`]).catch(() => undefined);
    await git([...at, 'symbolic-ref', 'HEAD', `refs/heads/${defaultBranch}`]);
  }
  return {
    wait: false,
    settle: async () => {
      // Remove exactly the files the previous HEAD tracked; they stay in the ref
      // above. No `git clean`: session worktrees live inside the clone
      // (`.verity-sessions/`), and untracked local files are not ours to delete.
      if (startEmpty && keptHead !== undefined) {
        const listed = await git(['-C', clonePath, 'ls-tree', '-r', '-z', '--name-only', keptHead]);
        for (const path of listed.stdout.split('\0').filter(Boolean))
          await rm(join(clonePath, path), { force: true }).catch(() => undefined); // e.g. a submodule
      }
      await store.githubRepositories.settleCheckoutReplacement(projectId);
    },
  };
}

/** The clone follows a non-empty new repository (or was cloned fresh from it). */
export async function settleReplacedCheckout(store: Store, projectId: string): Promise<void> {
  await store.githubRepositories.settleCheckoutReplacement(projectId);
}

/** Sync a project's checkout after its repository was replaced; queues behind any
 *  running provisioning through the shared per-project checkout lock. */
export async function followReplacedRepository(
  store: Pick<EventStore, 'getProject'>,
  provisioner:
    (() => { syncProjectCheckout(projectId: string): Promise<void> } | undefined) | undefined,
  projectId: string,
): Promise<void> {
  try {
    const project = await store.getProject(projectId);
    // Without a Sandbox there is no clone yet; the first provisioning clones fresh.
    if (project === undefined || project.state === 'absent') return;
    await provisioner?.()?.syncProjectCheckout(projectId);
  } catch (error) {
    console.warn(
      `verity: project ${projectId} checkout did not follow the recreated repository: ` +
        (error instanceof Error ? error.message : String(error)),
    );
  }
}
