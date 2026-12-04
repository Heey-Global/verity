import {
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  closeSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
  beforeUpdate: (configDir: string) => Promise<void>;
}): Promise<void> {
  const { git, clonePath, configuredDefaultBranch, url, authHeader, failureDetail, beforeUpdate } =
    options;
  // Git must never load the sandbox-writable repository config. Keep the ordinary
  // index and HEAD while using a private common dir with the shared refs and objects.
  const common = mkdtempSync(join(tmpdir(), 'verity-rebuild-git-'));
  const handles: number[] = [];
  const pin = (path: string, flags: number) => {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | flags);
    handles.push(fd);
    return `/proc/${process.pid}/fd/${fd}`;
  };
  try {
    const metadata = pin(join(clonePath, '.git'), constants.O_DIRECTORY);
    const indexPath = join(metadata, 'index');
    if (!lstatSync(indexPath, { throwIfNoEntry: false })?.isFile()) {
      throw new Error('Invalid project Git index');
    }
    for (const name of ['objects', 'refs', 'logs']) {
      symlinkSync(pin(join(metadata, name), constants.O_DIRECTORY), join(common, name));
    }
    const packed = join(metadata, 'packed-refs');
    if (lstatSync(packed, { throwIfNoEntry: false }) !== undefined) {
      if (!lstatSync(packed).isFile()) throw new Error('Invalid project Git metadata');
      symlinkSync(pin(packed, constants.O_NONBLOCK), join(common, 'packed-refs'));
    }
    writeFileSync(
      join(common, 'config'),
      '[core]\nrepositoryformatversion = 0\nlogallrefupdates = true\n',
    );
    const run = async (args: string[], gitDir = metadata, indexFile?: string) => {
      try {
        return await git(
          [
            '-C',
            clonePath,
            `--git-dir=${gitDir}`,
            `--work-tree=${clonePath}`,
            '-c',
            'core.hooksPath=/dev/null',
            '-c',
            'gc.auto=0',
            '-c',
            'http.followRedirects=false',
            ...args,
          ],
          {
            maxBuffer: 64 * 1024 * 1024,
            timeoutMs: 60_000,
            env: {
              GIT_COMMON_DIR: common,
              ...(indexFile && { GIT_INDEX_FILE: indexFile }),
              GIT_CONFIG_GLOBAL: '/dev/null',
              GIT_CONFIG_NOSYSTEM: '1',
              GIT_NO_REPLACE_OBJECTS: '1',
              GIT_TERMINAL_PROMPT: '0',
            },
          },
        );
      } catch (cause) {
        // eslint-disable-next-line preserve-caught-error -- the original Git error can contain credentials.
        throw new Error(
          `Could not update the project checkout for rebuild: ${failureDetail(cause)}`,
        );
      }
    };
    const auth = ['-c', `http.${url}.extraheader=${authHeader}`];
    // Keep FETCH_HEAD private. A shared fetch destination could be a sandbox-owned symref.
    const fetchDir = join(common, 'fetch');
    mkdirSync(fetchDir);
    writeFileSync(join(fetchDir, 'commondir'), `${common}\n`);
    writeFileSync(join(fetchDir, 'HEAD'), 'ref: refs/heads/verity-rebuild-fetch\n');
    let branchRef = configuredDefaultBranch ? `refs/heads/${configuredDefaultBranch}` : undefined;
    if (!branchRef) {
      const remote = await run([...auth, 'ls-remote', '--symref', '--', url, 'HEAD']);
      branchRef = /^ref: (refs\/heads\/[^\t\n]+)\tHEAD$/m.exec(remote.stdout)?.[1];
      if (!branchRef) throw new Error('Remote has no default branch');
    }
    await run(
      [
        ...auth,
        'fetch',
        '--no-tags',
        '--no-recurse-submodules',
        '--no-auto-maintenance',
        '--refmap=',
        '--',
        url,
        branchRef,
      ],
      fetchDir,
    );
    const tip = (await run(['rev-parse', '--verify', 'FETCH_HEAD'], fetchDir)).stdout.trim();
    const readBranch = async () => (await run(['symbolic-ref', '--quiet', 'HEAD'])).stdout.trim();
    const readHead = async () => (await run(['rev-parse', '--verify', 'HEAD'])).stdout.trim();
    if ((await readBranch()) !== branchRef) {
      throw new Error(`The project checkout must be on ${branchRef.slice('refs/heads/'.length)}`);
    }
    const original = await readHead();
    try {
      await run(['merge-base', '--is-ancestor', original, tip]);
    } catch {
      throw new Error('The project checkout has commits outside the remote default branch');
    }
    const index = (await run(['ls-files', '-v', '--stage', '-z'])).stdout.split('\0');
    for (const entry of index) {
      if (/^[a-zS] /.test(entry)) {
        throw new Error('Disable skip-worktree and assume-unchanged flags before rebuilding');
      }
      if (
        /^H 160000 /.test(entry) &&
        lstatSync(join(clonePath, entry.slice(entry.indexOf('\t') + 1), '.git'), {
          throwIfNoEntry: false,
        })
      ) {
        throw new Error(
          'The project checkout has initialized submodules; their source cannot be synchronized safely during rebuild',
        );
      }
    }
    const changes = (
      await run([
        'diff-tree',
        '-r',
        '--raw',
        '--no-renames',
        '--no-ext-diff',
        '--ignore-submodules=none',
        '-z',
        original,
        tip,
      ])
    ).stdout.split('\0');
    if (
      changes.some(
        (record, index) => index % 2 === 0 && /^:(?:160000 [0-7]{6}|[0-7]{6} 160000) /.test(record),
      )
    ) {
      throw new Error(
        'The remote commit changes submodules; update the project checkout and submodules before rebuilding',
      );
    }
    const checkClean = async () => {
      const status = await run([
        'status',
        '--porcelain',
        '--untracked-files=no',
        '--ignore-submodules=all',
      ]);
      if (status.stdout.length > 0) throw new Error('The project checkout has uncommitted changes');
      if ((await run(['ls-files', '--others', '-z', '--', '.devcontainer'])).stdout.length > 0) {
        throw new Error('The project checkout has untracked devcontainer files');
      }
    };
    await checkClean();
    const config = '.devcontainer/devcontainer.json';
    const tree = (await run(['ls-tree', tip, '--', config])).stdout;
    if (tree && !/^100(?:644|755) blob /.test(tree)) {
      throw new Error('Expected a regular devcontainer configuration in the remote commit');
    }
    if (tree)
      writeFileSync(
        join(common, 'devcontainer.json'),
        (await run(['cat-file', 'blob', `${tip}:${config}`])).stdout,
      );
    await beforeUpdate(common);
    // Keep the shared HEAD locked while merging through a private, explicitly
    // attached HEAD. A concurrent checkout cannot redirect the ref Git updates.
    const headLock = join(metadata, 'HEAD.lock');
    const lockFd = openSync(headLock, 'wx', 0o600);
    try {
      if ((await readHead()) !== original || (await readBranch()) !== branchRef) {
        throw new Error('The project checkout changed before the fast-forward');
      }
      await checkClean();
      writeFileSync(join(fetchDir, 'HEAD'), `ref: ${branchRef}\n`);
      await run(
        ['merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', tip],
        fetchDir,
        indexPath,
      );
      if ((await readHead()) !== tip || (await readBranch()) !== branchRef) {
        throw new Error('The project checkout changed during the fast-forward');
      }
      await checkClean();
    } finally {
      const owned = fstatSync(lockFd);
      closeSync(lockFd);
      const current = lstatSync(headLock, { throwIfNoEntry: false });
      if (current?.ino === owned.ino && current.dev === owned.dev) unlinkSync(headLock);
    }
  } finally {
    for (const fd of handles) closeSync(fd);
    rmSync(common, { recursive: true, force: true });
  }
}
