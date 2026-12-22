import { isIP } from 'node:net';
import { z } from 'zod';
import type { ContainerSpec, DockerClient } from '../docker.js';
import { normalizeSecurityOptions } from '../docker-security-options.js';

/** The Docker calls a review needs; all optional ones are required here. */
export type ReviewDocker = Pick<
  DockerClient,
  'createContainer' | 'startContainer' | 'removeContainer' | 'inspectContainer'
> &
  Required<
    Pick<
      DockerClient,
      | 'waitContainer'
      | 'containerLogs'
      | 'ensureVolume'
      | 'removeVolume'
      | 'createReviewNetwork'
      | 'inspectNetwork'
      | 'removeNetwork'
    >
  >;

/** What removes a review's resources needs of Docker. */
export type ReviewCleanupDocker = Pick<
  ReviewDocker,
  'removeContainer' | 'removeVolume' | 'inspectNetwork' | 'removeNetwork'
>;

/** A directory on the host, or below a named volume. */
export type ReviewMountSource =
  { kind: 'bind'; hostDir: string } | { kind: 'volume'; volume: string; subpath: string };

/** Isolation and limits copied from the project's sandbox container. */
type ReviewContainerBase = Pick<
  ContainerSpec,
  | 'image'
  | 'runtime'
  | 'securityOpt'
  | 'ulimits'
  | 'memoryBytes'
  | 'memorySwapBytes'
  | 'nanoCpus'
  | 'pidsLimit'
>;

export interface ReviewContainersInput {
  reviewId: string;
  projectId: string;
  base: ReviewContainerBase;
  /** The project clone, mounted read-only at `/work` for the export only. */
  clone: { kind: 'bind'; hostRoot: string } | { kind: 'volume'; volume: string; subpath: string };
  /** The worktree inside `/work`. */
  worktree: string;
  /**
   * This Server's agent-seed on the host, the one new sandboxes get. Both
   * steps run the worker, the secret scan and the review prompt from it, never
   * from the sandbox image: a sandbox started before an update keeps its old
   * image, and a review must still run this Server's steps.
   */
  seedHostDir: string;
  baseSha: string;
  headSha: string;
  /** The default branch's commit as the code host reports it: the secret
   *  scan takes its allowlist from there, never from a ref in the clone. */
  policySha: string;
  /**
   * The egress gateway of the person's sandbox generation, reached the way the
   * sandbox reaches it: through a relay. The review's own relay is a forwarder
   * in a container of its own, run like the project relay (its runtime and its
   * identity, which holds the socket group) with the directories of the Claude
   * and Codex sockets mounted read-only. The reviewer reaches it over a
   * network that only the two of them share, under the project relay's name.
   */
  gateway: {
    relayHost: string;
    /** The project relay's OCI runtime and `uid:gid`, copied from its container. */
    relay: { runtime?: string | undefined; user: string };
    sockets: Array<{ kind: 'claude' | 'codex'; source: ReviewMountSource }>;
  };
  /** The egress material and connector settings of the person's sandbox. */
  egress: { env: string[]; mounts: Array<{ source: ReviewMountSource; target: string }> };
  /** The project knowledge the person's sandbox sees, read-only at the same places. */
  knowledge?: Array<{ source: ReviewMountSource; target: string }> | undefined;
  /** Backend, model, prior round and the backend's gateway settings. */
  reviewerEnv: string[];
  /** Ceiling for the whole review, export and reviewer together. */
  timeoutMs: number;
}

const secretFinding = z.object({
  rule: z.string().min(1).max(400),
  file: z.string().max(8192),
  line: z.number().int().nonnegative(),
  commit: z.string().max(128),
});

const exportResult = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    /** verity-secret-scan's exit code: 0 clean, 1 findings, 2 broken, 4/5 allowlist. */
    scan: z.number().int(),
    secretFindings: z.array(secretFinding).max(1000),
    diffBytes: z.number().int().nonnegative(),
  }),
  z.object({ ok: z.literal(false), error: z.string().max(2000) }),
]);

const finding = z.object({
  // The worker clamps by code point; JavaScript counts some characters twice.
  id: z.string().min(1).max(80).optional(),
  severity: z.enum(['BLOCKER', 'HIGH', 'MEDIUM', 'LOW']),
  file: z.string().max(8192).optional(),
  line: z.number().int().nonnegative().optional(),
  // The worker clamps to 4000 characters; JavaScript counts some of them twice.
  text: z.string().min(1).max(8000),
});

const reviewResult = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    findings: z.array(finding).max(200),
    model: z.string().max(200).nullable(),
  }),
  z.object({ ok: z.literal(false), error: z.string().max(2000) }),
]);

export type ReviewExportResult = z.infer<typeof exportResult>;
export type ReviewWorkerResult = z.infer<typeof reviewResult>;

const PART = /^(?:\S+ )?VERITY_REVIEW_RESULT (\d+)\/(\d+) ([A-Za-z0-9+/=]*)\s*$/u;

/**
 * The worker's result, read off the container's output: numbered base64 parts,
 * because Docker splits longer log lines. Only the last complete set counts.
 */
export function parseWorkerResult<T>(logs: string, schema: z.ZodType<T>): T {
  const parts: string[] = [];
  let total = 0;
  for (const line of logs.split('\n')) {
    const match = PART.exec(line);
    if (!match) continue;
    const index = Number(match[1]);
    const count = Number(match[2]);
    // A new first part starts a new result: an earlier, partial one is dropped.
    if (index === 1) parts.length = 0;
    if (index !== parts.length + 1 || (total !== 0 && index !== 1 && count !== total)) continue;
    total = count;
    parts.push(match[3]!);
  }
  if (parts.length === 0 || parts.length !== total)
    throw new Error('The review step reported no complete result');
  return schema.parse(JSON.parse(Buffer.from(parts.join(''), 'base64').toString('utf8')));
}

function isolation(base: ReviewContainerBase): Omit<ContainerSpec, 'name' | 'image'> {
  return {
    ...(base.runtime ? { runtime: base.runtime } : {}),
    ...(base.ulimits ? { ulimits: base.ulimits } : {}),
    ...(base.memoryBytes ? { memoryBytes: base.memoryBytes } : {}),
    ...(base.memorySwapBytes !== undefined ? { memorySwapBytes: base.memorySwapBytes } : {}),
    ...(base.nanoCpus ? { nanoCpus: base.nanoCpus } : {}),
    ...(base.pidsLimit ? { pidsLimit: base.pidsLimit } : {}),
    // Dropping to another uid still works under no-new-privileges; gaining any does not.
    securityOpt: normalizeSecurityOptions([...(base.securityOpt ?? []), 'no-new-privileges=true']),
    readOnlyRootfs: true,
    tmpfs: { '/tmp': 'rw,nosuid,nodev,size=256m' },
  };
}

/** Where both steps see this Server's agent-seed; the image's own copy stays unused. */
const REVIEW_SEED_TARGET = '/opt/agent-seed';
const WORKER = `${REVIEW_SEED_TARGET}/bin/verity-review-worker`;

function seedBind(input: ReviewContainersInput): string {
  if (!input.seedHostDir.startsWith('/') || input.seedHostDir.includes(':'))
    throw new Error('Invalid agent-seed path');
  return `${input.seedHostDir}:${REVIEW_SEED_TARGET}:ro`;
}

/** Names of everything one review creates, so cleanup and GC find them. */
function reviewResourceNames(reviewId: string) {
  const id = reviewId.replace(/[^a-zA-Z0-9]/gu, '').slice(0, 32);
  return {
    volume: `verity-review-${id}`,
    /** The export's private copy of the checked objects; never the reviewer's. */
    scratch: `verity-review-scratch-${id}`,
    exporter: `verity-review-export-${id}`,
    /** The review's relay: the forwarder to the gateway sockets. */
    forwarder: `verity-review-relay-${id}`,
    reviewer: `verity-review-${id}`,
    /** Internal: no gateway, no route out. Only the forwarder and the reviewer. */
    network: `verity-review-net-${id}`,
  };
}

const RELAY_HOST = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u;
/** A numeric identity that is not root: the forwarder never runs as uid 0. */
const RELAY_USER = /^[1-9][0-9]{0,9}:[1-9][0-9]{0,9}$/u;
/** The egress addresses the forwarder takes its listening ports from. */
const FORWARDER_ENV = /^VERITY_(CLAUDE|CODEX)_EGRESS_URL=/u;

/** The export: the tree, the diff and the secret scan, without any network. */
export function exportSpec(input: ReviewContainersInput): ContainerSpec {
  const names = reviewResourceNames(input.reviewId);
  return {
    ...isolation(input.base),
    image: input.base.image,
    name: names.exporter,
    labels: labels(input),
    // Root, to write the review volume Docker creates root-owned. The sandbox
    // writes the clone with umask 077, so the worker reads it as the clone's
    // owner: enough capability to hand its scratch to that identity, drop into
    // it and take the copy back, and none that bypasses file permissions.
    user: '0:0',
    network: 'none',
    capDrop: ['ALL'],
    capAdd: ['SETUID', 'SETGID', 'CHOWN'],
    ...(input.clone.kind === 'volume'
      ? {
          volumeMounts: [
            {
              volume: input.clone.volume,
              subpath: input.clone.subpath,
              target: '/work',
              readOnly: true,
            },
            { volume: names.volume, target: '/out' },
            { volume: names.scratch, target: '/scratch' },
          ],
          binds: [seedBind(input)],
        }
      : {
          binds: [`${input.clone.hostRoot}:/work:ro`, seedBind(input)],
          volumeMounts: [
            { volume: names.volume, target: '/out' },
            { volume: names.scratch, target: '/scratch' },
          ],
        }),
    entrypoint: [WORKER],
    command: ['export', input.worktree, input.baseSha, input.headSha, input.policySha],
  };
}

function mountsOf(mounts: Array<{ source: ReviewMountSource; target: string }>) {
  return {
    volumeMounts: mounts.flatMap(({ target, source }) =>
      source.kind === 'volume'
        ? [{ volume: source.volume, subpath: source.subpath, target, readOnly: true }]
        : [],
    ),
    binds: mounts.flatMap(({ target, source }) =>
      source.kind === 'bind' ? [`${source.hostDir}:${target}:ro`] : [],
    ),
  };
}

/**
 * The review's relay, built like the project relay: its runtime and its
 * identity, which holds the socket group, and nothing else of the sandbox.
 * It runs a fixed forwarder from the Server's seed with the gateway sockets
 * read-only — no project files, no knowledge, no egress key, no capability.
 * It exists because the reviewer runs under the sandbox's gVisor runtime,
 * which may create host sockets but never open one; the project relay is
 * the sandbox's way out for the same reason.
 */
export function forwarderSpec(input: ReviewContainersInput): ContainerSpec {
  const names = reviewResourceNames(input.reviewId);
  const { relay, sockets } = input.gateway;
  if (!RELAY_USER.test(relay.user)) throw new Error('Invalid relay identity');
  if (relay.runtime !== undefined && !RELAY_HOST.test(relay.runtime))
    throw new Error('Invalid relay runtime');
  const mounts = mountsOf(
    sockets.map(({ kind, source }) => ({ source, target: `/run/verity-egress/${kind}` })),
  );
  return {
    image: input.base.image,
    name: names.forwarder,
    labels: labels(input),
    ...(relay.runtime ? { runtime: relay.runtime } : {}),
    user: relay.user,
    network: names.network,
    capDrop: ['ALL'],
    securityOpt: ['no-new-privileges=true'],
    readOnlyRootfs: true,
    tmpfs: { '/tmp': 'rw,noexec,nosuid,nodev,size=1m' },
    // As the project relay states it: the relay's ports, whatever they are,
    // need no capability to bind.
    sysctls: { 'net.ipv4.ip_unprivileged_port_start': '53' },
    memoryBytes: 128 * 1024 * 1024,
    pidsLimit: 64,
    volumeMounts: mounts.volumeMounts,
    binds: [seedBind(input), ...mounts.binds],
    env: [
      ...input.egress.env.filter((entry) => FORWARDER_ENV.test(entry)),
      `VERITY_REVIEW_GATEWAY_SOCKETS=${sockets.map(({ kind }) => kind).join(',')}`,
    ],
    entrypoint: [WORKER],
    command: ['forward'],
  };
}

/**
 * The reviewer: the exported tree and the project's Wiki read-only, no clone,
 * no secrets, no Docker, no gateway socket and no network but the review's
 * own, on which only its relay answers. It starts as root with just enough
 * capability to drop to two identities — the connector's and the
 * reviewer's — and keeps none of it afterwards.
 */
export function reviewerSpec(input: ReviewContainersInput, relayAddress: string): ContainerSpec {
  const names = reviewResourceNames(input.reviewId);
  const { gateway } = input;
  if (!RELAY_HOST.test(gateway.relayHost)) throw new Error('Invalid relay host name');
  if (!isIP(relayAddress)) throw new Error('Invalid relay address');
  // Everything the reviewer reads from outside its own export, all read-only.
  const mounts = mountsOf([...input.egress.mounts, ...(input.knowledge ?? [])]);
  return {
    ...isolation(input.base),
    image: input.base.image,
    name: names.reviewer,
    labels: labels(input),
    user: '0:0',
    network: names.network,
    // The relay's name points at the review's relay, as a hosts entry: gVisor
    // cannot use Docker's resolver. Address and TLS name stay exactly what
    // the sandbox's connector uses.
    extraHosts: [`${gateway.relayHost}:${relayAddress}`],
    capDrop: ['ALL'],
    // Enough to hand files to and drop into the identities; root cannot read
    // the connector's key (no DAC_OVERRIDE).
    capAdd: ['SETUID', 'SETGID', 'CHOWN'],
    volumeMounts: [
      { volume: names.volume, target: '/review', readOnly: true },
      ...mounts.volumeMounts,
    ],
    binds: [seedBind(input), ...mounts.binds],
    env: [
      ...input.egress.env,
      ...input.reviewerEnv,
      `VERITY_REVIEW_GATEWAY_SOCKETS=${gateway.sockets.map(({ kind }) => kind).join(',')}`,
    ],
    entrypoint: [WORKER],
    command: ['review'],
  };
}

function labels(input: ReviewContainersInput): Record<string, string> {
  return {
    'verity.project-id': input.projectId,
    'verity.component': 'code-review',
    'verity.code-review': input.reviewId,
  };
}

/**
 * Room for the largest result the worker's clamps allow (200 findings of up to
 * 8 KiB each, base64 in 8000-character lines) within the Docker client's limit
 * of 1000 lines. The client keeps 64 KiB unless asked for more.
 */
const RESULT_LINES = 1000;
const RESULT_BYTES = 8 * 1024 * 1024;

async function runToResult<T>(
  docker: ReviewDocker,
  spec: ContainerSpec,
  schema: z.ZodType<T>,
  timeoutMs: number,
): Promise<T> {
  await docker.createContainer(spec);
  await docker.startContainer(spec.name);
  // The worker exits 0 after printing its result, failures included; any other
  // exit means it died midway, and nothing in its output is its answer.
  const exit = await docker.waitContainer(spec.name, { timeoutMs });
  if (exit !== 0) throw new Error(`The review step exited with ${String(exit)}`);
  return parseWorkerResult(
    await docker.containerLogs(spec.name, RESULT_LINES, undefined, RESULT_BYTES),
    schema,
  );
}

/** The forwarder's last failed connect to a gateway socket, as an errno name. */
const ERRNO_LINE = /^(?:\S+ )?(E[A-Z0-9]{1,30})\s*$/u;
/** Why the review's relay stopped, as one of the worker's fixed tokens. */
const RELAY_LINE = /^(?:\S+ )?VERITY_REVIEW_RELAY ([a-z][a-zA-Z0-9-]{0,40})\s*$/u;

function lastMatch(logs: string, pattern: RegExp): string | undefined {
  return logs
    .split('\n')
    .flatMap((line) => pattern.exec(line)?.[1] ?? [])
    .at(-1);
}

/** What the review's relay saw of the egress path: classifications only, never text. */
function relayDetail(logs: string): string | undefined {
  const stopped = lastMatch(logs, RELAY_LINE);
  const errno = lastMatch(logs, ERRNO_LINE);
  const parts = [
    ...(stopped === undefined ? [] : [`relay ${stopped}`]),
    ...(errno === undefined ? [] : [`gateway socket ${errno}`]),
  ];
  return parts.length === 0 ? undefined : parts.join(', ');
}

/**
 * Adds what the review's relay saw to the reviewer's failure, where the
 * reviewer names what it saw of the egress path itself: `(exit 1; egress:
 * gateway socket ECONNREFUSED, connector …)`. Only the worker's own prefix is
 * matched; what follows it is the reviewer CLI's output.
 */
export function withGatewayDetail(error: string, logs: string): string {
  const detail = relayDetail(logs);
  if (detail === undefined) return error;
  const head =
    /^the reviewer (?:did not finish \(exit \d+(?:; egress: )?|timed out(?: \(egress: )?)/u.exec(
      error,
    )?.[0];
  const rest = head === undefined ? error : error.slice(head.length);
  const detailed =
    head === undefined
      ? `egress: ${detail}; ${error}`
      : head.endsWith('egress: ')
        ? `${head}${detail}, ${rest}`
        : head.startsWith('the reviewer timed out')
          ? `${head} (egress: ${detail})${rest}`
          : `${head}; egress: ${detail}${rest}`;
  return detailed.slice(0, 2000);
}

/** Starts the review's relay on the review's network and answers its address there. */
async function startForwarder(docker: ReviewDocker, input: ReviewContainersInput) {
  const names = reviewResourceNames(input.reviewId);
  const spec = forwarderSpec(input);
  await docker.createReviewNetwork(names.network, labels(input));
  await docker.createContainer(spec);
  await docker.startContainer(spec.name);
  const inspect = await docker.inspectContainer(spec.name);
  const address = inspect.networks?.[names.network]?.ipAddress;
  if (inspect.running && address && isIP(address)) return address;
  const stopped = lastMatch(await relayLogs(docker, input.reviewId), RELAY_LINE);
  throw new Error(`The review's relay did not start${stopped ? ` (${stopped})` : ''}`);
}

/** The end of the review relay's output; empty when there is none to read. */
function relayLogs(docker: ReviewDocker, reviewId: string): Promise<string> {
  return docker
    .containerLogs(reviewResourceNames(reviewId).forwarder, 200)
    .catch(() => '')
    .then((logs) => logs.slice(-16_384));
}

/**
 * Runs a review's containers — the export, then the review's relay and the
 * reviewer — and removes everything it created, whatever happens. Returns the
 * export's result, and the reviewer's when the export found nothing that
 * stops the review.
 */
export async function runReviewContainers(
  docker: ReviewDocker,
  input: ReviewContainersInput,
): Promise<{ exported: ReviewExportResult; reviewed?: ReviewWorkerResult }> {
  const names = reviewResourceNames(input.reviewId);
  const deadline = Date.now() + input.timeoutMs;
  const remaining = () => Math.max(deadline - Date.now(), 1);
  try {
    // Creating a volume that exists adopts it with its contents: start from none.
    // Removing an absent volume is a no-op (the client treats 404 as removed).
    await docker.removeVolume(names.volume);
    await docker.removeVolume(names.scratch);
    await docker.ensureVolume(names.volume, { labels: labels(input) });
    await docker.ensureVolume(names.scratch, { labels: labels(input) });
    const exported = await runToResult(docker, exportSpec(input), exportResult, remaining());
    await docker.removeContainer(names.exporter).catch(() => undefined);
    await docker.removeVolume(names.scratch).catch(() => undefined);
    if (!exported.ok || exported.scan !== 0) return { exported };
    // A network left by an earlier attempt of this review would be adopted.
    await removeReviewNetwork(docker, input.reviewId);
    const relayAddress = await startForwarder(docker, input);
    const reviewed = await runToResult(
      docker,
      reviewerSpec(input, relayAddress),
      reviewResult,
      remaining(),
    );
    if (reviewed.ok) return { exported, reviewed };
    const logs = await relayLogs(docker, input.reviewId);
    return {
      exported,
      reviewed: { ...reviewed, error: withGatewayDetail(reviewed.error, logs) },
    };
  } finally {
    await removeReviewResources(docker, input.reviewId);
  }
}

/**
 * Removes the review's network when it is this review's: Docker removes a
 * network only by its id, and only one carrying this review's label.
 */
async function removeReviewNetwork(docker: ReviewCleanupDocker, reviewId: string) {
  const network = await docker.inspectNetwork(reviewResourceNames(reviewId).network);
  if (network === undefined) return;
  if (
    network.Labels?.['verity.component'] !== 'code-review' ||
    network.Labels['verity.code-review'] !== reviewId
  )
    throw new Error("The review network is not this review's");
  await docker.removeNetwork(network.Id);
}

/** Removes a review's containers, network and volumes, whichever of them exist. */
export async function removeReviewResources(
  docker: ReviewCleanupDocker,
  reviewId: string,
): Promise<void> {
  const names = reviewResourceNames(reviewId);
  await docker.removeContainer(names.exporter).catch(() => undefined);
  await docker.removeContainer(names.reviewer).catch(() => undefined);
  await docker.removeContainer(names.forwarder).catch(() => undefined);
  // After the containers: Docker keeps a network that still has an endpoint.
  await removeReviewNetwork(docker, reviewId).catch(() => undefined);
  await docker.removeVolume(names.volume).catch(() => undefined);
  await docker.removeVolume(names.scratch).catch(() => undefined);
}
