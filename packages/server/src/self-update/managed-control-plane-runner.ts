import { parseOomScoreAdj } from '../sandbox-memory-policy.js';
import { CONTROL_PLANE_PROJECT_ID } from '../control-plane-project.js';
import { STANDARD_MOUNTS, standardDataMountPaths } from '../sandbox-standard-mounts.js';
import type {
  ContainerInspect,
  ContainerSpec,
  DockerClient,
  DockerContainerSummary,
} from '../docker.js';
import { readManagedDeployment } from './managed-deployment.js';
import { MANAGED_DEPLOYMENT_LABEL, MANAGED_ROLE_LABEL } from './managed-server-owner.js';

export const MANAGED_CONTROL_PLANE_RUNNER_NAME = 'verity-managed-control-plane-runner';
const MANAGED_ROLE = 'control-plane-runner';
export const MANAGED_CONTROL_PLANE_RUNNER_INIT_NAME = 'verity-managed-control-plane-runner-init';
const MANAGED_INIT_ROLE = 'control-plane-runner-init';
/** Matches the companion handoff budget: long enough for a cold image pull to
 *  have already happened, short enough that a wedged daemon call cannot hold
 *  every later reconciliation hostage. */
const PREPARATION_TIMEOUT_MS = 120_000;
const COMPOSE_SERVICE_LABEL = 'com.docker.compose.service';
const COMPOSE_SERVICE = 'verity-control-runner';
/** The volume whose `supervisor.lock` makes two Runners mutually exclusive. */
const RUNNER_RUNTIME_VOLUME = 'verity-control-runner-runtime';

/** Reuse the project sandbox's Knowledge permissions and subpaths. */
function controlPlaneKnowledgeMounts(): NonNullable<ContainerSpec['volumeMounts']> {
  const paths = standardDataMountPaths(CONTROL_PLANE_PROJECT_ID, '');
  return (['knowledge', 'insights', 'sharedKnowledge'] as const).map((kind) => ({
    volume: 'verity-data',
    target: STANDARD_MOUNTS[kind].target,
    subpath: paths[kind],
    ...(!STANDARD_MOUNTS[kind].writable ? { readOnly: true } : {}),
  }));
}

function knowledgeMatches(current: ContainerInspect): boolean {
  const actual =
    current.mounts?.filter(
      (mount) => mount.destination === '/knowledge' || mount.destination?.startsWith('/knowledge/'),
    ) ?? [];
  const desired = controlPlaneKnowledgeMounts();
  return (
    actual.length === desired.length &&
    desired.every((wanted) =>
      actual.some(
        (mount) =>
          mount.type === 'volume' &&
          mount.name === wanted.volume &&
          mount.destination === wanted.target &&
          mount.subpath === wanted.subpath &&
          mount.readWrite === !wanted.readOnly,
      ),
    )
  );
}

export type ManagedControlPlaneRunnerDocker = Pick<
  DockerClient,
  | 'createContainer'
  | 'inspectContainer'
  | 'listContainers'
  | 'pullImage'
  | 'removeContainer'
  | 'startContainer'
  | 'stopContainer'
  | 'waitContainer'
>;

export interface ReconcileManagedControlPlaneRunnerOptions {
  readonly managedRoot: string;
  readonly docker: ManagedControlPlaneRunnerDocker;
  readonly environment?: NodeJS.ProcessEnv;
  readonly startupSettlingMs?: number;
  readonly preparationTimeoutMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

const missing = (error: unknown): boolean =>
  (error as { kind?: unknown }).kind === 'container_not_found';

async function remove(
  options: ReconcileManagedControlPlaneRunnerOptions,
  id: string,
): Promise<void> {
  try {
    await options.docker.stopContainer(id);
  } catch (error) {
    if (!missing(error)) throw error;
  }
  try {
    await options.docker.removeContainer(id);
  } catch (error) {
    if (!missing(error)) throw error;
  }
}

async function create(
  options: ReconcileManagedControlPlaneRunnerOptions,
  desired: ContainerSpec,
): Promise<string> {
  try {
    return (await options.docker.createContainer(desired)).id;
  } catch (error) {
    if (
      (error as { kind?: unknown }).kind !== 'image_not_found' ||
      options.docker.pullImage === undefined
    )
      throw error;
    await options.docker.pullImage(desired.image);
    return (await options.docker.createContainer(desired)).id;
  }
}

/**
 * Compose containers this Runner must displace — and only those.
 *
 * The service label alone is too broad now that reaping runs on every healthy
 * reconcile rather than once at creation: an unrelated Compose project on the
 * same daemon that happens to name a service `verity-control-runner` would be
 * stopped and removed over and over. What actually makes a container a rival is
 * narrower and exact — it holds the same runtime volume, so it contends for the
 * same `supervisor.lock`. Note the volume is declared with an explicit `name:`
 * and is therefore NOT project-prefixed, so a second project running Verity's
 * own Compose files does share it and is a genuine rival; scoping by project
 * name would have missed that one while still catching the innocent bystander.
 */
async function competingLegacy(
  options: ReconcileManagedControlPlaneRunnerOptions,
  summaries: readonly DockerContainerSummary[],
): Promise<string[]> {
  const ids: string[] = [];
  for (const item of summaries) {
    if (item.labels?.[COMPOSE_SERVICE_LABEL] !== COMPOSE_SERVICE) continue;
    // A container that vanished between listing and inspection is already gone,
    // which is the outcome we wanted anyway.
    const inspected = await options.docker.inspectContainer(item.id).catch((error: unknown) => {
      if (missing(error)) return undefined;
      throw error;
    });
    if (inspected?.mounts?.some((mount) => mount.name === RUNNER_RUNTIME_VOLUME)) ids.push(item.id);
  }
  return ids;
}

function enabled(
  mounts: readonly { source: { kind: string; name?: string }; target: string }[],
  environment: NodeJS.ProcessEnv,
): boolean {
  return (
    (environment.VERITY_CONTROL_PLANE_RUNNER === '1' ||
      environment.VERITY_CONTROL_PLANE_RUNNER === 'true') &&
    mounts.some(
      (mount) =>
        mount.source.kind === 'volume' &&
        mount.source.name === 'verity-control-runner-runtime' &&
        mount.target === '/srv/verity/runners/verity-control',
    )
  );
}

/**
 * Prepare the volumes the Runner needs BEFORE it exists, the way Compose's
 * `verity-control-runner-init` service does for the legacy topology.
 *
 * Without this the managed path can create containers but never state how their
 * volumes must look, so any change to ownership or mode ships only through
 * `verity-install` out of a repository checkout — which is exactly how a release
 * carrying `chmod 2770` reached a host whose identity volume stayed `0770`, and
 * with it a Runner that could never read its own certificate. The Runner itself
 * cannot do this: it mounts the identity volume READ-ONLY on purpose, so that a
 * compromised Runner cannot rewrite the material it authenticates with.
 *
 * Idempotent by construction — every command is a set, not an increment — so it
 * runs on each reconcile rather than being guarded by a state check that could
 * itself go stale.
 */
function prepareSpec(
  image: string,
  deploymentId: string,
  architecture: 'amd64' | 'arm64',
  runtimeGid: string,
): ContainerSpec {
  return {
    image,
    name: MANAGED_CONTROL_PLANE_RUNNER_INIT_NAME,
    labels: {
      [MANAGED_DEPLOYMENT_LABEL]: deploymentId,
      [MANAGED_ROLE_LABEL]: MANAGED_INIT_ROLE,
    },
    entrypoint: ['/bin/sh', '-c'],
    command: [
      [
        'set -eu',
        // `secrets/opencode` is a mount SOURCE for the Runner below, and Docker
        // refuses to start a container whose volume subpath does not exist — so it is
        // created here rather than left to the Server, which writes the provider
        // configuration into it but may do so long after the Runner was expected to
        // start. Its contents are the Server's; only its existence is ours.
        'mkdir -p /data/workspaces/verity-control /data/sessions /data/secrets/opencode',
        // This init container is the first process to mount `verity-data`, so Docker
        // initializes the volume from its `/data` path (root-owned), not from the
        // Server image's node-owned `/srv/verity`. The Server must be able to create
        // project clones and session worktrees beside the control-plane checkout.
        // `secrets` is on that list for the same reason and with more at stake: a
        // root-owned one would fail every later materialization the Server attempts,
        // brokered git material and signing tokens included, not just OpenCode's.
        'chown 1000:1000 /data /data/workspaces /data/sessions /data/secrets /data/secrets/opencode',
        // Both modes are the ones the Server's own materializer would have applied
        // had it created these first (`writeSecretFile`: 0700 for the secret root,
        // 0755 for the OpenCode directory, which holds no secret and is read by the
        // agent through a read-only mount). Creating them here must not quietly
        // widen the root that also holds brokered git material and signing tokens,
        // and must not narrow the child past what the agent can read.
        'chmod 0700 /data/secrets',
        'chmod 0755 /data/secrets/opencode',
        // Prepare only Control and Shared, using the same layout migration and modes as projects.
        'setpriv --reuid=1000 --regid=1000 --clear-groups /usr/local/bin/verity-control-plane-knowledge-init /data',
        'chown -R 1000:1000 /data/workspaces/verity-control',
        // Control sessions use real git worktrees even though they have no
        // product repository. Run every Git command as its uid-1000 owner: an
        // interrupted, owner-writable repo may contain hooks and must never get
        // a root execution opportunity during reconciliation.
        "if ! setpriv --reuid=1000 --regid=1000 --clear-groups git -C /data/workspaces/verity-control rev-parse --verify HEAD >/dev/null 2>&1; then [ -d /data/workspaces/verity-control/.git ] || setpriv --reuid=1000 --regid=1000 --clear-groups git init -b main /data/workspaces/verity-control; setpriv --reuid=1000 --regid=1000 --clear-groups git -C /data/workspaces/verity-control -c user.name=Verity -c user.email=verity@localhost -c commit.gpgsign=false commit --allow-empty -m 'chore: initialize Verity Control'; fi",
        `chown 1000:${runtimeGid} /runner`,
        'chmod 0170 /runner',
        `chown 0:${runtimeGid} /identity`,
        // Setgid: the Server publishes identity as an unprivileged user and cannot
        // chown() it to the Runner (an added capability reaches the bounding set
        // only, never permitted/effective for a non-root process). Group
        // inheritance is what hands the material over instead.
        'chmod 2770 /identity',
        // Setgid only governs files created from here on. Material published before
        // the volume had it keeps the wrong group, and the publisher skips rewriting
        // material whose CONTENT is already current — so without this repair the
        // Runner would stay locked out of a certificate that looks perfectly fine.
        // The temporaries are the debris of publishes that failed half-way; nothing
        // ever reads them, and leaving them makes every later listing harder to read.
        `for f in /identity/*; do [ -e "$f" ] || continue; case "$f" in *.tmp) rm -f "$f" ;; *) chown :${runtimeGid} "$f" ;; esac; done`,
      ].join(' && '),
    ],
    user: 'root',
    volumeMounts: [
      { volume: 'verity-data', target: '/data' },
      { volume: 'verity-control-runner-runtime', target: '/runner' },
      { volume: 'verity-control-runner-identity', target: '/identity' },
    ],
    restartPolicy: 'no',
    platform: `linux/${architecture}`,
    securityOpt: ['no-new-privileges=true'],
  };
}

async function prepareVolumes(
  options: ReconcileManagedControlPlaneRunnerOptions,
  spec: ContainerSpec,
): Promise<void> {
  if (options.docker.waitContainer === undefined)
    throw new Error('control-plane Runner volume preparation requires container wait support');
  const summaries = (await options.docker.listContainers?.()) ?? [];
  for (const item of summaries.filter((entry) => entry.names?.includes(spec.name))) {
    // Same ownership rule as the Runner itself: this reconcile removes what it
    // owns and refuses to touch anything else, so a name collision surfaces as an
    // error instead of as somebody else's container quietly disappearing.
    const current = await options.docker.inspectContainer(item.id);
    if (
      current.labels?.[MANAGED_DEPLOYMENT_LABEL] !== spec.labels?.[MANAGED_DEPLOYMENT_LABEL] ||
      current.labels?.[MANAGED_ROLE_LABEL] !== MANAGED_INIT_ROLE
    )
      throw new Error(
        'managed control-plane Runner preparation name is occupied by a foreign container',
      );
    await remove(options, item.id);
  }
  const id = await create(options, spec);
  try {
    await options.docker.startContainer(id);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const status = await Promise.race([
      options.docker.waitContainer(id),
      new Promise<'timeout'>((resolve) => {
        timer = setTimeout(
          () => resolve('timeout'),
          options.preparationTimeoutMs ?? PREPARATION_TIMEOUT_MS,
        );
      }),
    ]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
    if (status === 'timeout')
      throw new Error(
        'control-plane Runner volume preparation did not finish in time — the Runner would start against volumes of unknown shape',
      );
    if (status !== 0)
      throw new Error(
        `control-plane Runner volume preparation exited ${String(status)} — the Runner would start against volumes it cannot use`,
      );
  } finally {
    await remove(options, id);
  }
}

/**
 * The Runner's own container spec.
 *
 * EXPORTED for `scripts/verity-compose.test.ts` only: the Compose overlay
 * declares the same container for the pre-managed topology, and the two drifted
 * apart once already (the MCP gateway route, #1570). A test that compares this
 * output against the parsed overlay is what holds them together; a comment is
 * not. (The export and that parity test are lifted from the sibling
 * `feat/control-plane-readonly-workspaces` work, which built the comparison
 * machinery and mutation-checked it in four directions; this change extends it to
 * cover `binds` and Compose's `${VAR:-default}` interpolation, which a
 * named-volume-only mount list never needed.)
 */
export function desiredSpec(
  image: string,
  deploymentId: string,
  architecture: 'amd64' | 'arm64',
  runtimeGid: string,
  oomScoreAdj = -250,
): ContainerSpec {
  return {
    image,
    name: MANAGED_CONTROL_PLANE_RUNNER_NAME,
    labels: {
      [MANAGED_DEPLOYMENT_LABEL]: deploymentId,
      [MANAGED_ROLE_LABEL]: MANAGED_ROLE,
    },
    entrypoint: ['/usr/bin/tini', '--', '/usr/local/bin/verity-control-plane-runner-start'],
    env: [
      `VERITY_RUNNER_RUNTIME_GID=${runtimeGid}`,
      'VERITY_RUNNER_RUNTIME=/run/verity-runner',
      // The control-plane variant of the gateway route, NOT `/internal/mcp`. This Runner is a
      // fixed peer on the control network with no per-project socket, so its connection
      // carries no project identity and `/internal/mcp` refuses it with 401 — which left
      // every control-plane turn with no brokered tool at all. Keep in lockstep with
      // `deploy/docker-compose.runner-supervisor.yml` and
      // `deploy/bin/verity-control-plane-runner-start`, which spell the same default.
      'VERITY_MCP_GATEWAY_URL=http://verity:8083/internal/control-plane/mcp',
      'VERITY_CONTROL_MEMORY_URL=http://verity:8083/internal/control-plane/memory',
      'VERITY_CLAUDE_EGRESS_URL=https://verity-agent-gateway:9443',
      'VERITY_CLAUDE_EGRESS_SERVERNAME=verity-agent-gateway',
      'VERITY_CODEX_EGRESS_URL=https://verity-agent-gateway:9444',
      'VERITY_CODEX_EGRESS_AUTHORITY=verity-agent-gateway:9444',
      // OpenCode's provider configuration, exactly as a project Sandbox receives it
      // (`openCodeSettingsBind` in packages/server/src/provisioner.ts). The file is not
      // a secret — a loopback address, a fixed placeholder and model names — and the
      // gateway swaps the placeholder for the operator's key on the way out.
      // OPENCODE_CONFIG selects it from the READ-ONLY mount below so OpenCode's own XDG
      // config directory stays writable; `verity-runner-stack-start` creates that one
      // under XDG_CONFIG_HOME and hands it to the agent. Keep in lockstep with
      // `deploy/docker-compose.runner-supervisor.yml`.
      'OPENCODE_CONFIG=/run/verity/opencode-config/opencode.json',
      'XDG_CONFIG_HOME=/run/verity/xdg',
      'VERITY_CLAUDE_CONNECTOR_RECONCILE_SECONDS=1',
    ],
    user: 'root',
    groupAdd: [runtimeGid],
    // No daemon socket and no docker group: the agent reaches Docker only through the
    // approval-gated `verity_docker` tool, which the Server executes (ADR 0006).
    volumeMounts: [
      ...controlPlaneKnowledgeMounts(),
      { volume: 'verity-control-runner-runtime', target: '/run/verity-runner' },
      {
        volume: 'verity-control-runner-identity',
        target: '/run/verity-control-identity',
        readOnly: true,
      },
      { volume: 'verity-data', target: '/work', subpath: 'workspaces/verity-control' },
      { volume: 'verity-data', target: '/srv/verity/sessions', subpath: 'sessions' },
      // The directory, not the file: the Server replaces opencode.json atomically when
      // the operator changes provider settings, and a file mount would pin this
      // container to the inode that existed when it started.
      {
        volume: 'verity-data',
        target: '/run/verity/opencode-config',
        subpath: 'secrets/opencode',
        readOnly: true,
      },
    ],
    restartPolicy: 'unless-stopped',
    network: 'verity-net',
    platform: `linux/${architecture}`,
    capDrop: ['ALL'],
    capAdd: ['CHOWN', 'SETUID', 'SETGID', 'KILL', 'SETPCAP'],
    securityOpt: ['no-new-privileges=true'],
    pidsLimit: 512,
    oomScoreAdj,
    memoryBytes: 4 * 1024 * 1024 * 1024,
    // Match the ceiling, which disables swap — the Compose service this replaces
    // set `memswap_limit` equal to its `mem_limit` for exactly that reason.
    // Leaving it out would hand the Runner Docker's default of twice the memory
    // limit, so taking ownership would quietly grant 4 GiB of swap that Compose
    // denied. On a host whose swap is already the scarce resource, that trades a
    // clean OOM kill for the box thrashing itself unresponsive.
    memorySwapBytes: 4 * 1024 * 1024 * 1024,
    nanoCpus: 4_000_000_000,
  };
}

/**
 * Keep the dedicated Control Plane Runner on the same sealed image as the
 * managed Server. This deliberately takes ownership away from Compose: a
 * Server self-update cannot rewrite Compose's VERITY_SERVER_IMAGE pin, which
 * otherwise leaves this companion on the pre-update image forever.
 */
export async function reconcileManagedControlPlaneRunner(
  options: ReconcileManagedControlPlaneRunnerOptions,
): Promise<void> {
  if (options.docker.listContainers === undefined)
    throw new Error('control-plane Runner reconciliation requires Docker container listing');
  const deployment = await readManagedDeployment(options.managedRoot);
  if (!deployment.managed)
    throw new Error(`managed Server authority unavailable: ${deployment.reason}`);
  const environment = options.environment ?? process.env;
  if (!enabled(deployment.spec.mounts, environment)) return;
  const oomScoreAdj =
    parseOomScoreAdj(environment.VERITY_CONTROL_PLANE_RUNNER_OOM_SCORE_ADJ) ?? -250;
  const runtimeGid = environment.VERITY_RUNNER_RUNTIME_GID?.trim() || '1101';
  if (!/^[1-9][0-9]{0,9}$/.test(runtimeGid))
    throw new Error('VERITY_RUNNER_RUNTIME_GID must be a positive group ID');

  // Before the container that consumes them, and unconditionally: a Runner that is
  // already running against a wrongly-prepared volume is precisely the case an
  // up-to-date check would skip.
  await prepareVolumes(
    options,
    prepareSpec(
      deployment.spec.image,
      deployment.spec.deploymentId,
      deployment.spec.platform.architecture,
      runtimeGid,
    ),
  );

  /**
   * Does the RUNNING container still carry the host Docker socket?
   *
   * Runners created before the socket was withdrawn (ADR 0006) keep it mounted
   * for as long as they run, and this reconcile otherwise recreates only on a
   * changed image, a stopped container or a changed OOM score. Without this
   * check, a host whose image did not change would keep handing its control-plane
   * agent the daemon indefinitely. One BIND destination is inspected rather than
   * the whole mount list, because Docker reports named volumes back with resolved
   * sources that match nothing in the spec and would recreate the Runner forever.
   */
  function carriesDockerSocket(current: {
    mounts?:
      readonly { destination?: string | undefined; source?: string | undefined }[] | undefined;
  }): boolean {
    return current.mounts?.some((mount) => mount.destination === '/var/run/docker.sock') === true;
  }

  const summaries = await options.docker.listContainers();
  const legacy = await competingLegacy(options, summaries);
  const named = summaries.filter((item) => item.names?.includes(MANAGED_CONTROL_PLANE_RUNNER_NAME));
  if (named.length > 1)
    throw new Error('multiple containers use the managed control-plane Runner name');
  if (named.length === 1) {
    const current = await options.docker.inspectContainer(named[0]!.id);
    if (
      current.labels?.[MANAGED_DEPLOYMENT_LABEL] !== deployment.spec.deploymentId ||
      current.labels?.[MANAGED_ROLE_LABEL] !== MANAGED_ROLE
    )
      throw new Error('managed control-plane Runner name is occupied by a foreign container');
    if (
      current.image === deployment.spec.image &&
      current.running &&
      (current.oomScoreAdj ?? 0) === oomScoreAdj &&
      !carriesDockerSocket(current) &&
      knowledgeMatches(current)
    ) {
      // Reap here too, not only on the create path below. The supervisor lock is
      // exclusive across containers, so a Compose Runner standing beside a
      // healthy managed one cannot start at all — it crash-loops on "runner
      // supervisor is already claimed" for as long as it exists. Leaving that to
      // the create path meant a host that had already converged never cleaned it
      // up, while Compose recreated it on every converge: observed on the
      // dev-server at 91 restarts and climbing. No handover dance is needed on
      // this branch — the managed Runner already holds the lock, so the Compose
      // container owns nothing to hand over.
      for (const id of legacy) await remove(options, id);
      return;
    }
    await remove(options, current.id);
  }

  const desired = desiredSpec(
    deployment.spec.image,
    deployment.spec.deploymentId,
    deployment.spec.platform.architecture,
    runtimeGid,
    oomScoreAdj,
  );
  const createdId = await create(options, desired);

  // A created container owns no socket yet. Keep the old process recoverable
  // until its replacement has survived startup; only one may run at a time.
  for (const id of legacy) {
    try {
      await options.docker.stopContainer(id);
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }
  try {
    await options.docker.startContainer(createdId);
    await proveStarted(options, createdId);
  } catch (error) {
    await remove(options, createdId);
    const restoreErrors: unknown[] = [];
    for (const id of legacy) {
      try {
        await options.docker.startContainer(id);
      } catch (restoreError) {
        restoreErrors.push(restoreError);
      }
    }
    if (restoreErrors.length > 0)
      throw new AggregateError(
        [error, ...restoreErrors],
        'managed control-plane Runner failed and its predecessor could not be restored',
        { cause: error },
      );
    throw error;
  }
  for (const id of legacy) {
    await remove(options, id);
  }
}

async function proveStarted(
  options: ReconcileManagedControlPlaneRunnerOptions,
  containerId: string,
): Promise<void> {
  const settlingMs = options.startupSettlingMs ?? 1_000;
  await (options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms))))(settlingMs);
  const inspect = await options.docker.inspectContainer(containerId);
  if (!inspect.running) {
    throw new Error(
      `managed control-plane Runner exited during startup (${inspect.status ?? 'unknown status'})`,
    );
  }
}
