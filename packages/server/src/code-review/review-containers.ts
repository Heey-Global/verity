import { z } from 'zod';
import type { ContainerSpec, DockerClient } from '../docker.js';
import { normalizeSecurityOptions } from '../docker-security-options.js';

/** The Docker calls a review needs; all optional ones are required here. */
export type ReviewDocker = Pick<
  DockerClient,
  'createContainer' | 'startContainer' | 'removeContainer'
> &
  Required<
    Pick<
      DockerClient,
      | 'inspectNetwork'
      | 'waitContainer'
      | 'containerLogs'
      | 'ensureVolume'
      | 'removeVolume'
      | 'ensureNetwork'
      | 'removeNetwork'
      | 'connectNetwork'
      | 'disconnectNetwork'
    >
  >;

/** Isolation and limits copied from the project's sandbox container. */
export type ReviewContainerBase = Pick<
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
  baseSha: string;
  headSha: string;
  /** The default branch's commit as the code host reports it: the secret
   *  scan takes its allowlist from there, never from a ref in the clone. */
  policySha: string;
  /** The project's relay: the only container the reviewer can reach. */
  relayContainer: string;
  /** The egress material and connector settings of the person's sandbox. */
  egress: { binds: string[]; env: string[] };
  /** `host:/knowledge:ro` for the project's own Wiki, when it has one. */
  knowledgeBind?: string | undefined;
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

/** Names of everything one review creates, so cleanup and GC find them. */
export function reviewResourceNames(reviewId: string) {
  const id = reviewId.replace(/[^a-zA-Z0-9]/gu, '').slice(0, 32);
  return {
    volume: `verity-review-${id}`,
    /** The export's private copy of the checked objects; never the reviewer's. */
    scratch: `verity-review-scratch-${id}`,
    network: `verity-review-${id}`,
    exporter: `verity-review-export-${id}`,
    reviewer: `verity-review-${id}`,
  };
}

/** The export: the tree, the diff and the secret scan, without any network. */
export function exportSpec(input: ReviewContainersInput): ContainerSpec {
  const names = reviewResourceNames(input.reviewId);
  return {
    ...isolation(input.base),
    image: input.base.image,
    name: names.exporter,
    labels: labels(input),
    // Root, to write the review volume Docker creates root-owned, but without
    // a single capability: it reads only what the clone lets everyone read.
    user: '0:0',
    network: 'none',
    capDrop: ['ALL'],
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
        }
      : {
          binds: [`${input.clone.hostRoot}:/work:ro`],
          volumeMounts: [
            { volume: names.volume, target: '/out' },
            { volume: names.scratch, target: '/scratch' },
          ],
        }),
    entrypoint: ['verity-review-worker'],
    command: ['export', input.worktree, input.baseSha, input.headSha, input.policySha],
  };
}

/**
 * The reviewer: the exported tree and the project's Wiki read-only, no clone,
 * no secrets, no Docker, and a network of its own that only the relay joins.
 * It starts as root with just enough capability to drop to two identities —
 * the connector's and the reviewer's — and keeps none of it afterwards.
 */
export function reviewerSpec(input: ReviewContainersInput): ContainerSpec {
  const names = reviewResourceNames(input.reviewId);
  return {
    ...isolation(input.base),
    image: input.base.image,
    name: names.reviewer,
    labels: labels(input),
    user: '0:0',
    network: names.network,
    capDrop: ['ALL'],
    // Enough to hand files to and drop into the two identities; root cannot
    // read the connector's key (no DAC_OVERRIDE).
    capAdd: ['SETUID', 'SETGID', 'CHOWN'],
    volumeMounts: [{ volume: names.volume, target: '/review', readOnly: true }],
    binds: [...input.egress.binds, ...(input.knowledgeBind ? [input.knowledgeBind] : [])],
    env: [...input.egress.env, ...input.reviewerEnv],
    entrypoint: ['verity-review-worker'],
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
  // Room for the largest result the worker's clamps allow, in 8000-character parts.
  return parseWorkerResult(await docker.containerLogs(spec.name, 10_000), schema);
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
  let relayAttached = false;
  let networkCreated = false;
  try {
    await docker.ensureVolume(names.volume, { labels: labels(input) });
    await docker.ensureVolume(names.scratch, { labels: labels(input) });
    const exported = await runToResult(docker, exportSpec(input), exportResult, remaining());
    await docker.removeContainer(names.exporter).catch(() => undefined);
    await docker.removeVolume(names.scratch).catch(() => undefined);
    if (!exported.ok || exported.scan !== 0) return { exported };
    // Internal: the network has no route out, so the relay on it — and through
    // the relay the egress gateway — is all the reviewer can reach.
    networkCreated = true;
    await docker.ensureNetwork(names.network, {
      internal: true,
      labels: {
        'verity.project-id': input.projectId,
        // Not the project's own network: cleanups that look for that one skip it.
        'verity.component': 'code-review',
        'verity.code-review': input.reviewId,
      },
    });
    // Set first: a connect that reached the Engine but timed out still needs undoing.
    relayAttached = true;
    await docker.connectNetwork(names.network, input.relayContainer);
    const reviewed = await runToResult(docker, reviewerSpec(input), reviewResult, remaining());
    return { exported, reviewed };
  } finally {
    await docker.removeContainer(names.exporter).catch(() => undefined);
    await docker.removeContainer(names.reviewer).catch(() => undefined);
    if (relayAttached)
      await docker.disconnectNetwork(names.network, input.relayContainer).catch(() => undefined);
    // Only a network this run asked for: a same-named one it refused stays.
    const network = networkCreated
      ? await docker.inspectNetwork(names.network).catch(() => undefined)
      : undefined;
    if (network?.Labels?.['verity.code-review'] === input.reviewId)
      await docker.removeNetwork(network.Id).catch(() => undefined);
    await docker.removeVolume(names.volume).catch(() => undefined);
    await docker.removeVolume(names.scratch).catch(() => undefined);
  }
}
