import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import type { DockerClient } from './docker.js';

/**
 * Retires containerd leases that pin unreferenced snapshots.
 *
 * Docker's containerd image store takes a lease for every pull, import and
 * build and normally gives it an expiry label or releases it when the
 * operation ends. An operation interrupted by a daemon restart or a crash can
 * leave its lease behind without either. Such a lease never expires and keeps
 * every snapshot and blob it names out of containerd's garbage collection. On
 * one host 576 of them, all from two short windows weeks earlier, held 1,346
 * committed snapshots and most of 111 GB under the overlayfs snapshotter, while
 * Docker reported no reclaimable build cache at all.
 *
 * Only a lease without any label that is older than {@link LEASE_MIN_AGE_MS} is
 * deleted: every operation still running is younger, and a lease someone gave
 * an expiry or a purpose carries a label. Images and containers reference their
 * content themselves, so dropping a stale lease frees only what nothing else
 * uses. containerd's own collector then removes that content.
 *
 * The Server has no containerd client. It runs `ctr` from its own image in a
 * short-lived helper container without network that mounts only containerd's
 * runtime directory with its socket, through the Docker access it already holds.
 */
export const LEASE_MIN_AGE_MS = 7 * 24 * 60 * 60_000;
/**
 * The host directory holding containerd's socket. The directory, not the
 * socket, is mounted: Docker creates a missing bind source as a directory, and
 * a directory where containerd expects its socket would break a later start.
 */
export const CONTAINERD_DIRECTORY = '/run/containerd';
const NAMESPACE = 'moby';
/** Lease ids per `ctr leases delete` call, well below argument limits. */
const DELETE_CHUNK = 200;
/** Leases deleted per pass; the rest follow in later passes. */
const MAX_DELETES = 2000;

export interface Lease {
  id: string;
  createdAt: number;
  labels: string[];
}

/** Parses `ctr leases ls`: `ID  CREATED AT  LABELS`, with `-` for no labels. */
export function parseLeases(output: string): Lease[] {
  const leases: Lease[] = [];
  for (const line of output.split('\n')) {
    const [id, created, labels, ...rest] = line.trim().split(/\s+/u);
    if (
      id === undefined ||
      id === 'ID' ||
      id === 'TOTAL' ||
      created === undefined ||
      rest.length > 0
    )
      continue;
    const createdAt = Date.parse(created);
    // An unparsable row is skipped, never guessed: it simply stays.
    if (!/^[A-Za-z0-9._:/-]{1,256}$/u.test(id) || !Number.isFinite(createdAt)) continue;
    leases.push({
      id,
      createdAt,
      labels: labels === undefined || labels === '-' ? [] : labels.split(','),
    });
  }
  return leases;
}

export function planLeaseSweep(
  leases: readonly Lease[],
  now: number,
  minAgeMs = LEASE_MIN_AGE_MS,
): string[] {
  return leases
    .filter((lease) => lease.labels.length === 0 && now - lease.createdAt >= minAgeMs)
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
    .slice(0, MAX_DELETES)
    .map((lease) => lease.id);
}

export interface LeaseSweepReport {
  observedAt: string;
  state: 'complete' | 'unavailable' | 'failed';
  leases: number;
  unlabeled: number;
  oldestUnlabeledAt: string | null;
  deleted: number;
  /** Snapshots in the namespace before deletion; collection runs asynchronously after it. */
  snapshots: number | null;
  error: string | null;
  dryRun: boolean;
}

type Docker = Pick<
  DockerClient,
  | 'createContainer'
  | 'startContainer'
  | 'waitContainer'
  | 'containerLogs'
  | 'removeContainer'
  | 'listContainers'
>;

const SOCKET_IN_HELPER = '/run/containerd/containerd.sock';
const CTR = `ctr --address ${SOCKET_IN_HELPER} --namespace ${NAMESPACE}`;
/**
 * Lists unlabeled leases oldest first and ends with the totals, so the bounded
 * log tail always holds the totals and the oldest candidates. The script is a
 * constant: no value from outside reaches the shell.
 */
export const INVENTORY = [
  'set -eu',
  `${CTR} leases ls > /tmp/leases`,
  `awk 'NR > 1 && $3 == "-" { print $1, $2, $3 }' /tmp/leases | sort -k2 | head -n 900`,
  // Written to a file first: a failing `ctr` inside `$(…)` would read as zero.
  `${CTR} snapshots ls > /tmp/snapshots`,
  `echo "TOTAL $(awk 'NR > 1' /tmp/leases | wc -l) $(awk 'NR > 1 && $3 == "-"' /tmp/leases | wc -l) $(awk 'NR > 1' /tmp/snapshots | wc -l)"`,
].join('\n');

/** Runs one command in a confined helper container and returns its output. */
async function helper(docker: Docker, image: string, socket: string, command: string[]) {
  if (!docker.waitContainer || !docker.containerLogs) throw new Error('Docker client lacks logs');
  const { id } = await docker.createContainer({
    image,
    name: `verity-containerd-leases-${randomUUID().slice(0, 8)}`,
    entrypoint: [command[0]!],
    command: command.slice(1),
    // Read-only: connecting to a socket needs no write access to its mount.
    binds: [`${socket}:${dirname(SOCKET_IN_HELPER)}:ro`],
    // The socket is owned by root; nothing else of the host is visible.
    user: '0:0',
    network: 'none',
    readOnlyRootfs: true,
    tmpfs: { '/tmp': 'rw,noexec,nosuid,size=8m' },
    capDrop: ['ALL'],
    securityOpt: ['no-new-privileges'],
    pidsLimit: 32,
    labels: { 'verity.component': 'containerd-lease-sweep' },
  });
  try {
    await docker.startContainer(id);
    const status = await docker.waitContainer(id, { timeoutMs: 120_000 });
    const output = await docker.containerLogs(id, 1000);
    if (status !== 0)
      throw new Error(`${command[0]} exited ${status}: ${output.slice(-200).trim()}`);
    return output;
  } finally {
    await docker.removeContainer(id).catch(() => undefined);
  }
}

/** Reads the inventory script's output: candidate rows, then one totals line. */
export function parseInventory(output: string) {
  const totals = /^TOTAL (\d+) (\d+) (\d+)$/mu.exec(output);
  if (!totals) throw new Error('containerd lease inventory is incomplete');
  return {
    leases: parseLeases(output),
    total: Number(totals[1]),
    unlabeled: Number(totals[2]),
    snapshots: Number(totals[3]),
  };
}

export async function sweepContainerdLeases(options: {
  docker: Docker;
  image: string | undefined;
  now: number;
  dryRun?: boolean;
  /** Host directory of the containerd socket. */
  socket?: string;
}): Promise<LeaseSweepReport> {
  const report: LeaseSweepReport = {
    observedAt: new Date(options.now).toISOString(),
    state: 'complete',
    leases: 0,
    unlabeled: 0,
    oldestUnlabeledAt: null,
    deleted: 0,
    snapshots: null,
    error: null,
    dryRun: options.dryRun === true,
  };
  // Only a digest-pinned image is known to carry the verified `ctr`.
  // A content-addressed image ID pins it as well as a repository digest.
  if (!options.image || !/(?:@|^)sha256:[a-f0-9]{64}$/u.test(options.image)) {
    report.state = 'unavailable';
    report.error = 'The Server image is not digest-pinned';
    return report;
  }
  const socket = options.socket ?? CONTAINERD_DIRECTORY;
  try {
    const inventory = parseInventory(
      await helper(options.docker, options.image, socket, ['sh', '-c', INVENTORY]),
    );
    const leases = inventory.leases;
    report.leases = inventory.total;
    report.unlabeled = inventory.unlabeled;
    report.snapshots = inventory.snapshots;
    const oldest = Math.min(...leases.filter((l) => l.labels.length === 0).map((l) => l.createdAt));
    report.oldestUnlabeledAt = Number.isFinite(oldest) ? new Date(oldest).toISOString() : null;
    // With the containerd image store, Docker holds a container's writable
    // layer through an unlabeled lease named after the container. Such a lease
    // lives as long as the container, however old: never a candidate. Without
    // a complete container inventory nothing is deleted.
    if (!options.docker.listContainers) throw new Error('Container inventory unavailable');
    const containers = new Set((await options.docker.listContainers()).map((c) => c.id));
    const doomed = planLeaseSweep(
      leases.filter((lease) => !containers.has(lease.id)),
      options.now,
    );
    if (options.dryRun) {
      report.deleted = doomed.length;
      return report;
    }
    for (let index = 0; index < doomed.length; index += DELETE_CHUNK) {
      const chunk = doomed.slice(index, index + DELETE_CHUNK);
      await helper(options.docker, options.image, socket, [
        'ctr',
        '--address',
        SOCKET_IN_HELPER,
        '--namespace',
        NAMESPACE,
        'leases',
        'delete',
        ...chunk,
      ]);
      report.deleted += chunk.length;
    }
  } catch (error) {
    report.state = 'failed';
    report.error = (error instanceof Error ? error.message : String(error)).slice(0, 300);
  }
  return report;
}
