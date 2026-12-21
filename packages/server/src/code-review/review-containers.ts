import { z } from 'zod';
import type { ContainerSpec, DockerClient } from '../docker.js';
import { normalizeSecurityOptions } from '../docker-security-options.js';

/** The Docker calls a review needs; all optional ones are required here. */
export type ReviewDocker = Pick<
  DockerClient,
  'createContainer' | 'startContainer' | 'removeContainer'
> &
  Required<Pick<DockerClient, 'waitContainer' | 'containerLogs' | 'ensureVolume' | 'removeVolume'>>;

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
   * The egress gateway of the person's sandbox generation, reached without any
   * network: the directories of its Claude and Codex sockets — the ones the
   * project relay forwards to — mounted read-only, and the relay's name, which
   * resolves to the reviewer's own loopback where a forwarder stands in for
   * the relay. Only the socket group may connect; the reviewer CLI is not in it.
   */
  gateway: {
    relayHost: string;
    gid: number;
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
export const REVIEW_SEED_TARGET = '/opt/agent-seed';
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
    reviewer: `verity-review-${id}`,
  };
}

const RELAY_HOST = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u;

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

/**
 * The reviewer: the exported tree and the project's Wiki read-only, no clone,
 * no secrets, no Docker and no network at all — the egress gateway's sockets
 * are its only way out. It starts as root with just enough capability to drop
 * to three identities — the forwarder's, the connector's and the reviewer's —
 * and keeps none of it afterwards.
 */
export function reviewerSpec(input: ReviewContainersInput): ContainerSpec {
  const names = reviewResourceNames(input.reviewId);
  const { gateway } = input;
  if (!RELAY_HOST.test(gateway.relayHost)) throw new Error('Invalid relay host name');
  if (!Number.isInteger(gateway.gid) || gateway.gid < 1) throw new Error('Invalid socket group');
  // Everything the reviewer reads from outside its own export, all read-only.
  const mounts = [
    ...input.egress.mounts,
    ...(input.knowledge ?? []),
    ...gateway.sockets.map(({ kind, source }) => ({
      source,
      target: `/run/verity-egress/${kind}`,
    })),
  ];
  return {
    ...isolation(input.base),
    image: input.base.image,
    name: names.reviewer,
    labels: labels(input),
    user: '0:0',
    network: 'none',
    // The relay's name points at the forwarder on loopback: address and TLS
    // name stay exactly what the sandbox's connector uses.
    extraHosts: [`${gateway.relayHost}:127.0.0.1`],
    capDrop: ['ALL'],
    // Enough to hand files to and drop into the identities; root cannot read
    // the connector's key (no DAC_OVERRIDE).
    capAdd: ['SETUID', 'SETGID', 'CHOWN'],
    volumeMounts: [
      { volume: names.volume, target: '/review', readOnly: true },
      ...mounts.flatMap(({ target, source }) =>
        source.kind === 'volume'
          ? [{ volume: source.volume, subpath: source.subpath, target, readOnly: true }]
          : [],
      ),
    ],
    binds: [
      seedBind(input),
      ...mounts.flatMap(({ target, source }) =>
        source.kind === 'bind' ? [`${source.hostDir}:${target}:ro`] : [],
      ),
    ],
    env: [
      ...input.egress.env,
      ...input.reviewerEnv,
      `VERITY_REVIEW_GATEWAY_GID=${String(gateway.gid)}`,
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

/**
 * Runs a review's two containers and removes everything it created, whatever
 * happens. Returns the export's result, and the reviewer's when the export
 * found nothing that stops the review.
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
    const reviewed = await runToResult(docker, reviewerSpec(input), reviewResult, remaining());
    return { exported, reviewed };
  } finally {
    await removeReviewResources(docker, input.reviewId);
  }
}

/** Removes a review's containers and volumes, whichever of them exist. */
export async function removeReviewResources(
  docker: Pick<ReviewDocker, 'removeContainer' | 'removeVolume'>,
  reviewId: string,
): Promise<void> {
  const names = reviewResourceNames(reviewId);
  await docker.removeContainer(names.exporter).catch(() => undefined);
  await docker.removeContainer(names.reviewer).catch(() => undefined);
  await docker.removeVolume(names.volume).catch(() => undefined);
  await docker.removeVolume(names.scratch).catch(() => undefined);
}
