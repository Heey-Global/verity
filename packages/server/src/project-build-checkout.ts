import type { GitRunner } from './provisioner.js';

export class ProjectCheckoutOperations {
  /** Per-project tail promises serialize managed-checkout fetch/reset operations.
   *  Unlike provisioning single-flight, every queued synchronization must run:
   *  a later request may correspond to a newer merge that was not visible when
   *  the preceding fetch began. */
  private readonly tails = new Map<string, Promise<void>>();

  async run<T>(projectId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(projectId) ?? Promise.resolve();
    const attempt = previous.then(operation);
    // The stored tail always settles successfully so a failed operation does not
    // poison later queued work. The caller still observes `attempt`'s own error.
    const tail = attempt.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(projectId, tail);
    try {
      return await attempt;
    } finally {
      if (this.tails.get(projectId) === tail) {
        this.tails.delete(projectId);
      }
    }
  }
}

export async function fastForwardBuildCheckout(options: {
  git: GitRunner;
  clonePath: string;
  configuredDefaultBranch: string | undefined;
  url: string;
  authHeader: string;
  failureDetail: (cause: unknown) => string;
}): Promise<void> {
  const { git, clonePath, configuredDefaultBranch, url, authHeader, failureDetail } = options;
  const run = (args: string[]) =>
    git([
      '-C',
      clonePath,
      `--work-tree=${clonePath}`,
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      '-c',
      'submodule.recurse=false',
      '-c',
      'merge.autostash=false',
      '-c',
      'protocol.ext.allow=never',
      '-c',
      'http.followRedirects=false',
      ...args,
    ]);
  const auth = ['-c', `http.${url}.extraheader=${authHeader}`];
  // Use a dedicated ref because session creation also fetches into FETCH_HEAD.
  const source = 'refs/verity/rebuild-source';
  let branchRef = configuredDefaultBranch ? `refs/heads/${configuredDefaultBranch}` : undefined;
  try {
    if (!branchRef) {
      const remote = await run([...auth, 'ls-remote', '--symref', '--', url, 'HEAD']);
      branchRef = /^ref: (refs\/heads\/[^\t\n]+)\tHEAD$/m.exec(remote.stdout)?.[1];
      if (!branchRef) throw new Error('Remote has no default branch');
    }
    await run([
      ...auth,
      'fetch',
      '--no-tags',
      '--no-recurse-submodules',
      '--no-write-fetch-head',
      '--',
      url,
      `+${branchRef}:${source}`,
    ]);
    const current = await run(['symbolic-ref', '--quiet', 'HEAD']);
    if (current.stdout.trim() !== branchRef) {
      throw new Error(`The project checkout must be on ${branchRef.slice('refs/heads/'.length)}`);
    }
    const status = await run(['status', '--porcelain', '--untracked-files=no']);
    if (status.stdout.length > 0) throw new Error('The project checkout has uncommitted changes');
    const tip = (await run(['rev-parse', '--verify', source])).stdout.trim();
    try {
      await run(['merge-base', '--is-ancestor', 'HEAD', tip]);
    } catch {
      throw new Error('The project checkout has commits outside the remote default branch');
    }
    await run(['merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', tip]);
    if ((await run(['rev-parse', '--verify', 'HEAD'])).stdout.trim() !== tip) {
      throw new Error('The project checkout changed during the fast-forward');
    }
  } catch (cause) {
    // eslint-disable-next-line preserve-caught-error -- the original Git error can contain credentials.
    throw new Error(`Could not update the project checkout for rebuild: ${failureDetail(cause)}`);
  }
}
