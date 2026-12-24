import { spawn } from 'node:child_process';

import {
  closeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { isSafeRefName } from './branches.js';
import type { ContainerCommandRunner } from './devcontainer-lifecycle.js';
import type { DockerClient } from './docker.js';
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

/** A Sandbox script invocation bound to one container and the checkout owner. */
type SandboxCheckout = (script: string, args: string[], inputFile?: string) => Promise<string>;

export const SANDBOX_STOPPED_WARNING =
  'The project checkout cannot be updated from the remote default branch because the Server cannot run Git in the Sandbox: it is stopped, unreachable, or this Server cannot run Sandbox commands. Confirm to rebuild from the current checkout.';

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

async function sandboxCheckout(
  sandbox: CheckoutSandbox,
  clonePath: string,
): Promise<SandboxCheckout | undefined> {
  const metadata = lstatSync(join(clonePath, '.git'), { throwIfNoEntry: false });
  if (!metadata?.isDirectory()) throw new Error('Project checkout is missing Git metadata');
  const { docker, containerName, dockerHostForBuild: dockerHost, run } = sandbox;
  if (dockerHost === undefined) return undefined;
  try {
    if (!(await docker.inspectContainer(containerName)).running) return undefined;
  } catch {
    return undefined;
  }
  // Run as the owner of the shared Git metadata: the identity the Sandbox writes it
  // with. Root-owned metadata names no unprivileged identity to act as.
  if (metadata.uid === 0) return undefined;
  const user = `${String(metadata.uid)}:${String(metadata.gid)}`;
  return async (script, args, inputFile) => {
    const command = `set -- ${args.map(quote).join(' ')}\n${script}`;
    const result = await run({
      containerName,
      dockerHost,
      user,
      command,
      inputFile,
      timeoutMs: 600_000,
    });
    return result.stdout;
  };
}

/** What the update needs to run Git in the project's Sandbox. */
export interface CheckoutSandbox {
  docker: Pick<DockerClient, 'inspectContainer'>;
  containerName: string;
  dockerHostForBuild?: string | undefined;
  run: ContainerCommandRunner;
}

// Login shells may print profile output; only the marked line is the result.
const RESULT = 'verity-checkout-result';
const SANDBOX_GIT = 'git() { command git --git-dir=./.git --work-tree=. "$@"; }';
const SANDBOX_STATE_SCRIPT = `${SANDBOX_GIT}
echo "${RESULT} $(git symbolic-ref --quiet HEAD || true) $(git rev-parse --verify HEAD)"`;
const result = (stdout: string) =>
  stdout
    .split('\n')
    .findLast((line) => line.startsWith(`${RESULT} `))
    ?.slice(RESULT.length + 1)
    .trim() ?? '';

// Runs in the Sandbox with its own rights and configuration. The shared repository
// belongs to the Sandbox, so its Git config, hooks and symbolic links act only where
// the Sandbox can already act; the Server never writes there.
const SANDBOX_APPLY_SCRIPT = `set -eu
${SANDBOX_GIT}
fail() { echo "$1" >&2; exit 3; }
check_head() {
  [ "$(git symbolic-ref --quiet HEAD)" = "$1" ] && [ "$(git rev-parse --verify HEAD)" = "$2" ] ||
    fail 'The project checkout changed before the fast-forward'
}
check_head "$1" "$2"
if [ "$2" != "$3" ]; then
  git index-pack --stdin --fix-thin >/dev/null
  git rev-list --objects --quiet "$3" --not "$2" >/dev/null 2>&1 ||
    fail 'The transferred history is incomplete'
fi
tracked=$(git status --porcelain --untracked-files=no --ignore-submodules=none)
[ -z "$tracked" ] ||
  fail 'The project checkout has uncommitted changes'
entries=$(git ls-files -v)
if printf '%s\n' "$entries" | grep -q '^[a-zS] '; then
  fail 'Disable skip-worktree and assume-unchanged flags (including sparse checkout) before rebuilding'
fi
untracked=$(git ls-files --others -- .devcontainer)
[ -z "$untracked" ] ||
  fail 'The project checkout has untracked .devcontainer files'
if [ "$2" != "$3" ]; then
  check_head "$1" "$2"
  git merge --ff-only --no-autostash --no-overwrite-ignore --quiet "$3"
fi
check_head "$1" "$3"
echo "${RESULT} $(git rev-parse --verify HEAD)"`;

const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/**
 * Fast-forwards the shared project checkout to the remote default branch before a
 * manual image rebuild, without the Server reading or writing the Sandbox-writable
 * Git metadata. The Server fetches into a private, empty repository — deepening it
 * until it contains the checkout's HEAD — and hands the Sandbox a thin pack on
 * standard input; the Sandbox indexes it and fast-forwards with its own rights.
 */
export async function updateCheckout(options: {
  git: GitRunner;
  clonePath: string;
  configuredDefaultBranch: string | undefined;
  url: string;
  authHeader: string;
  sandbox: CheckoutSandbox;
  failureDetail: (cause: unknown) => string;
  /** Receives the remote commit's devcontainer directory and an optional warning
   *  that needs confirmation; it throws to stop before the checkout changes. */
  beforeUpdate: (configDir: string, warning?: string) => Promise<void>;
}): Promise<void> {
  const { git, clonePath, configuredDefaultBranch, url, authHeader, failureDetail } = options;
  const sandbox = await sandboxCheckout(options.sandbox, clonePath);
  if (sandbox === undefined) {
    // Building the current checkout stays possible, but only on explicit confirmation.
    await options.beforeUpdate(join(clonePath, '.devcontainer'), SANDBOX_STOPPED_WARNING);
    return;
  }
  const fail = (message: string): never => {
    throw new Error(`Could not update the project checkout for rebuild: ${message}`);
  };
  const guarded = async <T>(operation: () => Promise<T>): Promise<T> => {
    try {
      return await operation();
    } catch (cause) {
      return fail(failureDetail(cause));
    }
  };
  const state = result(await guarded(() => sandbox(SANDBOX_STATE_SCRIPT, []))).split(' ');
  // A detached HEAD leaves only the commit; branch names never contain spaces.
  const [currentBranch = '', original = ''] = state.length === 1 ? ['', ...state] : state;
  if (!OBJECT_ID.test(original)) fail('The project checkout has no valid HEAD commit');

  const repo = mkdtempSync(join(tmpdir(), 'verity-rebuild-git-'));
  const configDir = join(repo, 'devcontainer');
  const run = (args: string[], timeoutMs = 60_000) =>
    guarded(() =>
      git(
        [
          `--git-dir=${repo}`,
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'gc.auto=0',
          '-c',
          'http.followRedirects=false',
          '-c',
          'protocol.ext.allow=never',
          '-c',
          `http.${url}.extraheader=${authHeader}`,
          ...args,
        ],
        {
          maxBuffer: 64 * 1024 * 1024,
          timeoutMs,
          env: {
            GIT_CONFIG_GLOBAL: '/dev/null',
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_NO_REPLACE_OBJECTS: '1',
            GIT_TERMINAL_PROMPT: '0',
          },
        },
      ),
    );
  try {
    await run(['init', '--bare', '--quiet', repo]);
    if (configuredDefaultBranch !== undefined && !isSafeRefName(configuredDefaultBranch)) {
      fail('The configured default branch is not a valid branch name');
    }
    let branchRef = configuredDefaultBranch ? `refs/heads/${configuredDefaultBranch}` : undefined;
    if (!branchRef) {
      const remote = await run(['ls-remote', '--symref', '--', url, 'HEAD']);
      branchRef = /^ref: (refs\/heads\/[^\t\n]+)\tHEAD$/m.exec(remote.stdout)?.[1];
      if (!branchRef) fail('Remote has no default branch');
    }
    const branch = branchRef as string;
    if (currentBranch !== branch) {
      fail(`The project checkout must be on ${branch.slice('refs/heads/'.length)}`);
    }
    const hasOriginal = async () => {
      try {
        await git(['--git-dir=' + repo, 'cat-file', '-e', `${original}^{commit}`], {
          env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
        });
        return true;
      } catch {
        return false;
      }
    };
    // A thin pack against HEAD also needs every commit between HEAD and the tip: a
    // shallow boundary inside that range (a long merged side branch) would leave the
    // Sandbox with a tip whose history is missing.
    const complete = async () => {
      if (!(await hasOriginal())) return false;
      const shallow = join(repo, 'shallow');
      if (!lstatSync(shallow, { throwIfNoEntry: false })) return true;
      const bounds = new Set(readFileSync(shallow, 'utf8').split('\n'));
      const range = await run(['rev-list', 'refs/verity/tip', `^${original}`]);
      return !range.stdout.split('\n').some((commit) => bounds.has(commit));
    };
    // Deepen until the checkout's HEAD is present, so the pack can be thin against it.
    for (const depth of ['--depth=64', '--depth=1024', '--unshallow']) {
      if (depth === '--unshallow' && !lstatSync(join(repo, 'shallow'), { throwIfNoEntry: false }))
        break;
      await run(
        [
          'fetch',
          '--quiet',
          '--no-tags',
          '--no-recurse-submodules',
          '--no-write-fetch-head',
          depth,
          '--',
          url,
          `+${branch}:refs/verity/tip`,
        ],
        600_000,
      );
      if (await complete()) break;
    }
    const tip = (await run(['rev-parse', '--verify', 'refs/verity/tip^{commit}'])).stdout.trim();
    try {
      if (!(await hasOriginal())) throw new Error('missing');
      await git(['--git-dir=' + repo, 'merge-base', '--is-ancestor', original, tip], {
        env: { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      });
    } catch {
      fail('The project checkout has commits outside the remote default branch');
    }
    const changes = (
      await run(['diff-tree', '-r', '--raw', '--no-renames', '-z', original, tip])
    ).stdout.split('\0');
    if (
      changes.some(
        (record, index) => index % 2 === 0 && /^:(?:160000 [0-7]{6}|[0-7]{6} 160000) /.test(record),
      )
    ) {
      fail(
        'The remote commit changes submodules; update the project checkout and submodules before rebuilding',
      );
    }
    const config = '.devcontainer/devcontainer.json';
    const tree = (await run(['ls-tree', tip, '--', config])).stdout;
    if (tree && !/^100(?:644|755) blob /.test(tree)) {
      fail('Expected a regular .devcontainer configuration in the remote commit');
    }
    if (tree) {
      mkdirSync(configDir);
      writeFileSync(
        join(configDir, 'devcontainer.json'),
        (await run(['cat-file', 'blob', `${tip}:${config}`])).stdout,
      );
    }
    await options.beforeUpdate(configDir);
    const pack = tip === original ? undefined : join(repo, 'update.pack');
    if (pack !== undefined) await guarded(() => writePack(repo, pack, `${tip}\n^${original}\n`));
    const head = result(
      await guarded(() => sandbox(SANDBOX_APPLY_SCRIPT, [branch, original, tip], pack)),
    );
    if (head !== tip) fail('The project checkout changed during the fast-forward');
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

/** Writes a thin pack of the given revisions from the private repository. */
function writePack(repo: string, file: string, revisions: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const output = openSync(file, 'wx', 0o600);
    let child;
    try {
      child = spawn(
        'git',
        [`--git-dir=${repo}`, 'pack-objects', '--revs', '--thin', '--stdout', '--quiet'],
        {
          env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
          stdio: ['pipe', output, 'pipe'],
        },
      );
    } finally {
      closeSync(output);
    }
    // pack-objects may exit before reading its input; report that through its exit code.
    child.stdin?.on('error', () => undefined);
    let stderr = '';
    child.stderr?.on(
      'data',
      (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-4096)),
    );
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(stderr.trim() || 'git pack-objects failed')),
    );
    child.stdin?.end(revisions);
  });
}
