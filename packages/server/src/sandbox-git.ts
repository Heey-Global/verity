import { measureDockerExec } from './docker-exec-diagnostics.js';
import type { MaintenanceNetwork } from './maintenance-network.js';
import { normalizeSecurityOptions } from './docker-security-options.js';
import { randomUUID } from 'node:crypto';
import { relative, isAbsolute } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { GitOutput } from './branches.js';
import {
  DockerError,
  type ContainerInspect,
  type ContainerSpec,
  type DockerClient,
} from './docker.js';
import { containerPathFor, dockerHostFor } from './project-backend.js';

const execFileAsync = promisify(execFile);

/**
 * Runs git INSIDE a project's sandbox container instead of on the server.
 *
 * A project clone is bind-mounted read-write into its sandbox, so a session owns the
 * repository's `.git/config` — and several config keys name a program git then runs
 * (`filter.<name>.clean`, `merge.<name>.driver`, `diff.<name>.textconv`, hooks, the
 * fsmonitor). A server-side `git merge` against that repository therefore executes
 * code the sandbox chose, OUTSIDE the sandbox. Fixed-name keys can be pinned away on
 * argv, but the name-carrying ones cannot: a denylist scan is read-then-run, and a
 * live sandbox process can install a filter between the scan and the merge.
 *
 * Routing the command into the container removes the question rather than answering
 * it. Whatever git runs there is a program the sandbox could already have run itself,
 * with the sandbox's own filesystem, network, and privileges — the very thing the
 * boundary exists to allow. It also fixes ownership as a side effect: files the merge
 * writes into `/work` belong to the container user, exactly like an agent's commits,
 * rather than to whichever uid the server happens to run as.
 *
 * The exec shape deliberately mirrors {@link DockerExecBackend}, which is how agent
 * processes already reach the container: `docker exec -w <root> <container> git …`,
 * argv straight through with no shell in between, and no `--user` override, so the
 * command runs as the container's own user.
 */

/** Runs a command and resolves its stdout; injected so tests can assert argv without
 *  a docker daemon. Rejects on a non-zero exit, carrying `stdout`/`stderr` the way
 *  `execFile` does — {@link createSandboxGit} depends on that to classify failures. */
export type SandboxExec = (
  command: string,
  args: readonly string[],
  options: { env: NodeJS.ProcessEnv; timeout?: number },
) => Promise<{ stdout: string; stderr: string }>;

/**
 * The project's sandbox could not run the command — it is stopped, gone, or the
 * docker daemon is unreachable. Raised INSTEAD of a git failure: every git command in
 * the merge path treats a rejection as a repository fact ("not an ancestor", "no such
 * branch"), so a container that is simply not running must be distinguishable, or it
 * would be reported to the operator as a merge conflict or a detached base.
 */
export class SandboxUnavailableError extends Error {
  constructor(
    readonly containerName: string,
    cause?: unknown,
  ) {
    super(`the project sandbox is not available`);
    this.name = 'SandboxUnavailableError';
    if (cause !== undefined) this.cause = cause;
  }
}

/** Asks the daemon about the sandbox container — `inspectContainer` narrowed to the
 *  one field this module reads. Rejects the way {@link DockerClient} does: a
 *  {@link DockerError} of kind `container_not_found` when the container is gone,
 *  `network` when the daemon is unreachable. */
type SandboxInspect = () => Promise<{ running: boolean }>;

export interface SandboxGitOptions {
  /** The project's sandbox container. */
  containerName: string;
  /** How a failure is classified: see {@link sandboxIsDown}. Required, because the
   *  alternative — reading the failed command's own stderr — lets the repository
   *  choose the classification. */
  inspect: SandboxInspect;
  /** Host path of the project clone; every path in argv must be at or under it. */
  hostRoot: string;
  /** Where that clone is mounted in the container. Default `/work`. */
  containerRoot?: string | undefined;
  /** Docker API base URL, translated to `DOCKER_HOST` for the CLI. */
  dockerBaseUrl?: string | undefined;
  dockerCommand?: string | undefined;
  exec?: SandboxExec | undefined;
  timeoutMs?: number;
}

const defaultExec: SandboxExec = async (command, args, options) => {
  const { stdout, stderr } = await measureDockerExec('git', () =>
    execFileAsync(command, [...args], options),
  );
  return { stdout, stderr };
};

/**
 * Rewrite the HOST paths in a git argv to their container equivalents.
 *
 * Only the two positions that carry a path are touched — `-C <path>` and
 * `--work-tree=<path>`. Everything else (branch names, refs, `--`) passes through
 * byte-for-byte: a blanket "replace the prefix anywhere" would also rewrite a branch
 * whose NAME happens to start with the clone path, which is attacker-chosen text.
 *
 * A path outside the clone throws rather than being passed through — it would resolve
 * to a different repository inside the container, or to nothing at all.
 */
export function containerGitArgs(
  args: readonly string[],
  hostRoot: string,
  containerRoot = '/work',
): string[] {
  const out: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    if (arg === '-C') {
      const path = args[index + 1];
      if (path === undefined) throw new Error('git -C is missing its path');
      out.push('-C', containerPathFor(path, hostRoot, containerRoot));
      index += 1;
      continue;
    }
    if (arg.startsWith('--work-tree=')) {
      const path = arg.slice('--work-tree='.length);
      out.push(`--work-tree=${containerPathFor(path, hostRoot, containerRoot)}`);
      continue;
    }
    out.push(arg);
  }
  return out;
}

/**
 * Whether the sandbox — not git — is what failed, decided by asking the daemon.
 *
 * Never decided from the failed command's output. `docker exec` forwards the container
 * process's exit status AND merges its stderr into its own, so a merge driver, hook, or
 * filter the repository names can exit non-zero while printing `Error response from
 * daemon: … is not running`. Reading that text would let a repository pick its own
 * classification, and this is the one classification that means "the merge never ran,
 * the base is untouched" — the answer that skips the rollback in `mergeIntoLocalBase`.
 *
 * A probe that fails for any other reason answers `false`: staying a git failure keeps
 * the diagnostics and the rollback, which is the safe direction to be wrong in. The
 * cost of guessing wrong that way is a sanitized 500 instead of "start the project".
 *
 * What `true` does NOT establish is that the command never ran: the container can also
 * go away moments after git wrote something. A caller whose command leaves state behind
 * has to answer that from the repository itself — see `mergeInProgress` in `branches.ts`,
 * which reads it off the disk precisely because no probe through the sandbox is left.
 */
async function sandboxIsDown(inspect: SandboxInspect): Promise<boolean> {
  try {
    return !(await inspect()).running;
  } catch (error) {
    if (!(error instanceof DockerError)) return false;
    return error.kind === 'container_not_found' || error.kind === 'network';
  }
}

/**
 * A {@link GitOutput} that runs each invocation in the project's sandbox.
 *
 * Failures keep git's contract — a non-zero exit rejects, carrying stderr — because
 * callers classify on it (a conflicted merge, an absent ref). A failure the daemon
 * confirms is the container's absence becomes {@link SandboxUnavailableError} instead,
 * so "the sandbox is stopped" never reaches the operator disguised as a repository
 * problem. Confirming costs one inspect per FAILED command, which is the rare case.
 */
export function createSandboxGit(opts: SandboxGitOptions): GitOutput {
  const exec = opts.exec ?? defaultExec;
  const containerRoot = opts.containerRoot ?? '/work';
  const dockerHost =
    opts.dockerBaseUrl !== undefined ? dockerHostFor(opts.dockerBaseUrl) : undefined;
  return async (args) => {
    const inContainer = containerGitArgs(args, opts.hostRoot, containerRoot);
    try {
      const { stdout } = await exec(
        opts.dockerCommand ?? 'docker',
        [
          'exec',
          // The clone root, not the command's own `-C` target: `-C` already carries
          // it, and a workdir that no longer exists would fail the exec itself.
          '-w',
          containerRoot,
          opts.containerName,
          'git',
          ...inContainer,
        ],
        {
          env: { ...process.env, ...(dockerHost !== undefined ? { DOCKER_HOST: dockerHost } : {}) },
          ...(opts.timeoutMs !== undefined ? { timeout: opts.timeoutMs } : {}),
        },
      );
      return stdout;
    } catch (error) {
      if (await sandboxIsDown(opts.inspect)) {
        throw new SandboxUnavailableError(opts.containerName, error);
      }
      throw error;
    }
  };
}

/** Missing retired containers are asleep; daemon failures must remain visible. */
export async function sandboxIsRunning(inspect: SandboxInspect): Promise<boolean> {
  try {
    return (await inspect()).running;
  } catch (error) {
    if (error instanceof DockerError && error.kind === 'container_not_found') return false;
    throw error;
  }
}

/**
 * Read-only queries of a sleeping project share one container. Every git command
 * used to create, start and remove its own gVisor container, which added up to
 * about 100,000 containers a day on a server whose projects were mostly asleep.
 * The shared one has the same isolation (no network, read-only root and /work, no
 * capabilities); it goes 60 s after its last read, is not handed out once it is
 * 5 min old, and its `sleep` ends after 15 min, so one a crashed Server left
 * behind stops by itself and the stopped-container GC removes it.
 */
const QUERY_IDLE_MS = 60_000;
const QUERY_REUSE_MS = 5 * 60_000;
const QUERY_LIFETIME_SECONDS = 15 * 60;

interface SleepingGitFallback {
  imageId: string;
  runtime: string;
  memoryBytes: number;
  nanoCpus: number;
  pidsLimit: number;
}

/** Metadata remains available while a session sleeps, without executing its startup hooks. */
interface SleepingSessionGitOptions {
  docker: Pick<
    DockerClient,
    | 'inspectContainer'
    | 'createContainer'
    | 'startContainer'
    | 'removeContainer'
    | 'pullImage'
    | 'imageExists'
  >;
  templateContainer: string;
  admitImage?: ((ref: string) => Promise<string>) | undefined;
  /** Storage maintenance holds the project lifecycle barrier and needs Git writes/fetches. */
  maintenance?: {
    /** Where fetches may go. Without it the helper has no network at all. */
    attachment?: MaintenanceNetwork;
    fallback?: SleepingGitFallback;
  };
  /** Current sandbox policy when GC has retired the template container. */
  fallback?: SleepingGitFallback | (() => Promise<SleepingGitFallback>);
  projectId: string;
  hostRoot: string;
  dataVolume?: { name: string; root: string };
  dockerBaseUrl?: string | undefined;
  exec?: SandboxExec;
}

export function createSleepingSessionGit(opts: SleepingSessionGitOptions): GitOutput {
  return (args) => withSleepingSessionGit(opts, (git) => git(args));
}

/** Keep one isolated query sandbox alive until every command in the read has settled. */
export async function withSleepingSessionGit<T>(
  opts: SleepingSessionGitOptions,
  operation: (git: GitOutput) => Promise<T>,
): Promise<T> {
  const subpath = opts.dataVolume ? relative(opts.dataVolume.root, opts.hostRoot) : undefined;
  if (subpath !== undefined && (subpath === '' || subpath.startsWith('..') || isAbsolute(subpath)))
    throw new Error('Metadata checkout escapes data volume');
  const parent: ContainerInspect = await opts.docker
    .inspectContainer(opts.templateContainer)
    .catch(async (error: unknown) => {
      const fallback = opts.fallback ?? opts.maintenance?.fallback;
      if (fallback && error instanceof DockerError && error.kind === 'container_not_found') {
        const image = typeof fallback === 'function' ? await fallback() : fallback;
        return { ...image, running: false, id: opts.templateContainer };
      }
      throw error;
    });
  const admitted =
    parent.image && opts.admitImage ? await opts.admitImage(parent.image) : parent.image;
  const image = admitted === parent.image ? (parent.imageId ?? parent.image) : admitted;
  if (
    image &&
    (admitted !== parent.image || (!parent.image && image.includes('@sha256:'))) &&
    opts.docker.pullImage &&
    !(await opts.docker.imageExists?.(image))
  ) {
    // Older templates can name a tag. Use the verified digest, never the ID
    // of the image that the tag used to name.
    await opts.docker.pullImage(image);
  }
  if (!image) throw new Error('Metadata query image is unavailable');
  const spec: Omit<ContainerSpec, 'name' | 'labels'> = {
    image,
    ...(opts.dataVolume
      ? {
          volumeMounts: [
            {
              volume: opts.dataVolume.name,
              subpath: subpath!,
              target: '/work',
              readOnly: !opts.maintenance,
            },
          ],
        }
      : { binds: [`${opts.hostRoot}:/work:${opts.maintenance ? 'rw' : 'ro'}`] }),
    user: parent.user || '1000:1000',
    entrypoint: ['sleep'],
    command: [opts.maintenance ? '120' : String(QUERY_LIFETIME_SECONDS)],
    network: opts.maintenance?.attachment?.network ?? 'none',
    ...(opts.maintenance?.attachment?.extraHosts.length
      ? { extraHosts: opts.maintenance.attachment.extraHosts }
      : {}),
    readOnlyRootfs: true,
    capDrop: ['ALL'],
    ...(parent.ulimits ? { ulimits: parent.ulimits } : {}),
    securityOpt: normalizeSecurityOptions([
      ...(parent.securityOpt ?? []),
      'no-new-privileges=true',
    ]),
    ...(parent.runtime ? { runtime: parent.runtime } : {}),
    ...(parent.memoryBytes ? { memoryBytes: parent.memoryBytes } : {}),
    ...(parent.memorySwapBytes !== undefined ? { memorySwapBytes: parent.memorySwapBytes } : {}),
    ...(parent.nanoCpus ? { nanoCpus: parent.nanoCpus } : {}),
    ...(parent.pidsLimit ? { pidsLimit: parent.pidsLimit } : {}),
  };
  const lease = opts.maintenance
    ? await maintenanceContainer(opts.docker, opts.projectId, spec)
    : await leaseQueryContainer(opts.docker, opts.projectId, spec);
  const commands: Promise<string>[] = [];
  try {
    const git = createSandboxGit({
      containerName: lease.name,
      hostRoot: opts.hostRoot,
      dockerBaseUrl: opts.dockerBaseUrl,
      inspect: () => opts.docker.inspectContainer(lease.name),
      timeoutMs: 10_000,
      ...(opts.exec ? { exec: opts.exec } : {}),
    });
    return await operation((args) => {
      const command = git([
        '--no-optional-locks',
        ...(opts.maintenance ? ['-c', 'core.hooksPath=/dev/null', '-c', 'gc.auto=0'] : []),
        ...args,
      ]).catch((error: unknown) => {
        // A container that went away, or one whose command ran into the timeout,
        // is never handed out again.
        if (
          error instanceof SandboxUnavailableError ||
          (error as { killed?: unknown } | null)?.killed === true
        )
          lease.retire();
        throw error;
      });
      commands.push(command);
      return command;
    });
  } finally {
    // An operation may reject while sibling reads still use this sandbox.
    await Promise.allSettled(commands);
    await lease.release();
  }
}

interface QueryLease {
  name: string;
  /** Called once every command of the operation has settled. */
  release(): Promise<void>;
  /** Stops handing the container out; it goes once its last user releases it. */
  retire(): void;
}

type QueryDocker = Pick<
  DockerClient,
  'createContainer' | 'startContainer' | 'removeContainer' | 'inspectContainer'
>;

async function createQueryContainer(
  docker: QueryDocker,
  projectId: string,
  name: string,
  spec: Omit<ContainerSpec, 'name' | 'labels'>,
  maintenance: boolean,
): Promise<void> {
  await docker.createContainer({
    ...spec,
    name,
    labels: {
      'verity.project-id': projectId,
      'verity.session-id': name,
      ...(maintenance ? { 'verity.component': 'storage-maintenance' } : {}),
    },
  });
  try {
    await docker.startContainer(name);
  } catch (error) {
    // Keep the start failure; the stopped-container GC removes what this leaves.
    await docker.removeContainer(name).catch(() => undefined);
    throw error;
  }
}

/** Maintenance writes and fetches with network access: one container per operation. */
async function maintenanceContainer(
  docker: QueryDocker,
  projectId: string,
  spec: Omit<ContainerSpec, 'name' | 'labels'>,
): Promise<QueryLease> {
  const name = `verity-query-${randomUUID()}`;
  await createQueryContainer(docker, projectId, name, spec, true);
  return { name, release: () => docker.removeContainer(name), retire: () => undefined };
}

interface PooledQuery {
  name: string;
  /** Image, mount, isolation and limits: a change gets a new container. */
  key: string;
  createdAt: number;
  /** Rejects with the original failure for every caller that waited on it. */
  ready: Promise<void>;
  started: Promise<boolean>;
  users: number;
  retired: boolean;
  idle?: ReturnType<typeof setTimeout> | undefined;
}

/** Per Docker client, so separate daemons (and test doubles) never share one. */
const queryPools = new WeakMap<object, Map<string, PooledQuery>>();

async function leaseQueryContainer(
  docker: QueryDocker,
  projectId: string,
  spec: Omit<ContainerSpec, 'name' | 'labels'>,
): Promise<QueryLease> {
  let pool = queryPools.get(docker);
  if (pool === undefined) {
    pool = new Map();
    queryPools.set(docker, pool);
  }
  const projects = pool;
  const remove = async (entry: PooledQuery): Promise<void> => {
    // One that never started was already removed by its creator.
    if (await entry.started) await docker.removeContainer(entry.name).catch(() => undefined);
  };
  const retire = (entry: PooledQuery): void => {
    if (entry.retired) return;
    entry.retired = true;
    if (projects.get(projectId) === entry) projects.delete(projectId);
    if (entry.idle !== undefined) clearTimeout(entry.idle);
    entry.idle = undefined;
    if (entry.users === 0) void remove(entry);
  };
  const key = JSON.stringify(spec);
  let entry = projects.get(projectId);
  const reused = entry !== undefined;
  if (entry && (entry.key !== key || Date.now() - entry.createdAt >= QUERY_REUSE_MS)) {
    retire(entry);
    entry = undefined;
  }
  if (entry === undefined) {
    const name = `verity-query-${randomUUID()}`;
    // Concurrent callers wait for this one creation; a failed one is not reused.
    const ready = createQueryContainer(docker, projectId, name, spec, false);
    const created: PooledQuery = {
      name,
      key,
      createdAt: Date.now(),
      users: 0,
      retired: false,
      ready,
      started: ready.then(
        () => true,
        () => false,
      ),
    };
    projects.set(projectId, created);
    entry = created;
  }
  const current = entry;
  current.users += 1;
  if (current.idle !== undefined) clearTimeout(current.idle);
  current.idle = undefined;
  const release = async (): Promise<void> => {
    current.users -= 1;
    if (current.users > 0) return;
    if (current.retired) return remove(current);
    current.idle = setTimeout(() => retire(current), QUERY_IDLE_MS);
    current.idle.unref?.();
  };
  try {
    await current.ready;
  } catch (error) {
    current.users -= 1;
    retire(current);
    throw error;
  }
  // One that stopped outside the Server (OOM, daemon restart) is replaced before
  // the read rather than failing it; an inspect is far cheaper than a container.
  if (
    reused &&
    !(await sandboxIsRunning(() => docker.inspectContainer(current.name)).catch(() => false))
  ) {
    retire(current);
    await release();
    return leaseQueryContainer(docker, projectId, spec);
  }
  return { name: current.name, release, retire: () => retire(current) };
}
