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
  if (replacement.decision === 'start_empty') {
    const at = ['-C', clonePath];
    const kept = await keepHistory(git, clonePath, replacement.previousRepositoryId, defaultBranch);
    await git([...at, 'read-tree', '--empty']);
    await git([...at, 'update-ref', '-d', `refs/heads/${defaultBranch}`]).catch(() => undefined);
    await git([...at, 'symbolic-ref', 'HEAD', `refs/heads/${defaultBranch}`]);
    // Before the bootstrap, so nothing of the old tree is in the working copy when
    // it commits and pushes. Exactly the files the kept history tracks go; no
    // `git clean`: session worktrees live inside the clone (`.verity-sessions/`),
    // and untracked local files are not ours to delete.
    if (kept !== undefined) {
      const listed = await git([...at, 'ls-tree', '-r', '-z', '--name-only', kept]);
      for (const path of listed.stdout.split('\0').filter(Boolean))
        await rm(join(clonePath, path), { force: true }).catch(() => undefined); // e.g. a submodule
    }
  }
  return {
    wait: false,
    settle: () => store.githubRepositories.settleCheckoutReplacement(projectId),
  };
}

/**
 * Keep the deleted repository's history under `refs/verity/replaced/<old ID>/`.
 * Created once and never moved: a retry after a failed bootstrap push finds HEAD
 * on the new initial commit and must not overwrite the only ref to the old
 * history. Resolves the kept commit, if there is one.
 */
async function keepHistory(
  git: Git,
  clonePath: string,
  previousId: string,
  branch: string,
): Promise<string | undefined> {
  const at = ['-C', clonePath];
  const ref = `refs/verity/replaced/${previousId}/${branch}`;
  const resolve = async (name: string) => {
    try {
      return (
        (await git([...at, 'rev-parse', '--verify', '--quiet', name])).stdout.trim() || undefined
      );
    } catch {
      return undefined;
    }
  };
  const existing = await resolve(ref);
  if (existing !== undefined) return existing;
  const head = await resolve('HEAD');
  // The empty old value makes the update create-only.
  if (head !== undefined) await git([...at, 'update-ref', ref, head, '']);
  return head;
}

/**
 * Nothing of the old history is pushed from here on: the successor already has
 * history (`git` given: keep the old HEAD before the clone is reset onto it) or
 * the clone is fresh (no old history at all).
 */
export async function settleReplacedCheckout(
  store: Store,
  projectId: string,
  existing?: { git: Git; clonePath: string },
): Promise<void> {
  const replacement = await store.githubRepositories.checkoutReplacement(projectId);
  if (replacement === undefined) return;
  if (existing !== undefined) {
    const head = await existing
      .git(['-C', existing.clonePath, 'symbolic-ref', '--short', 'HEAD'])
      .then((result) => result.stdout.trim() || 'main')
      .catch(() => 'main');
    await keepHistory(existing.git, existing.clonePath, replacement.previousRepositoryId, head);
  }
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
