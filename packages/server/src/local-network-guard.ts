import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { isIP } from 'node:net';
import { join } from 'node:path';
import type { EgressGrant, EgressPolicy, ProjectEgressStore } from '@verity/store';
import type { DockerClient } from './docker.js';
import type { DockerNetwork } from './project-network-cleanup.js';
import {
  GUARD_COMPONENT,
  GUARD_DIRECTORY,
  GUARD_LABEL,
  GUARD_NAME,
  GUARD_OWNER_LABEL,
  guardContainerSpec,
} from './local-network-guard-spec.js';
import { mayRequestLocalAccess } from './local-network-target.js';
import type {
  LocalNetworkAllowance,
  LocalNetworkAttempt,
  LocalNetworkState,
} from './local-network-rules.js';

/** The bridge of the image build service (deploy/buildkit/network.sh). */
const BUILD_BRIDGE = 'verity-bk0';
const SYNC_MS = 5_000;
/** How long Home announces the change. Later it is no news, also not on a new phone. */
const ANNOUNCE_MS = 30 * 24 * 60 * 60_000;
/** One project may open this many new requests per minute; a port scan must not flood it. */
const REQUESTS_PER_MINUTE = 5;

type LocalNetworkProtection = 'enforced' | 'open';

/** Why the block is missing. The app explains each one; the log has the details. */
type LocalNetworkProblem =
  | 'no_container_image'
  | 'other_installation'
  | 'guard_container'
  | 'guard_unreachable'
  | 'firewall_rules'
  | 'internal';

class LocalNetworkError extends Error {
  constructor(
    readonly problem: LocalNetworkProblem,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}
const failure = (problem: LocalNetworkProblem) => (error: unknown) => {
  if (error instanceof LocalNetworkError) throw error;
  throw new LocalNetworkError(problem, error instanceof Error ? error.message : 'unknown', {
    cause: error,
  });
};

export interface LocalNetworkGuard {
  /** Enforce the current networks and approvals now: before a sandbox starts, and after a
   *  rule changed. Never throws; {@link status} says whether the block is in place. */
  refresh(): Promise<void>;
  /** Undefined until the first attempt has an outcome: neither claim would be true yet. */
  status(): LocalNetworkProtection | undefined;
  /** The reason while the status is open. */
  problem(): LocalNetworkProblem | undefined;
  /** While the status is open: whether a running sandbox is on a network without the block. */
  exposed(): boolean;
  /** Whether the block recently closed the local network to projects that existed before it. */
  changedExistingProjects(): boolean;
  start(): void;
  close(): Promise<void>;
}

type GuardDocker = Pick<
  DockerClient,
  | 'createContainer'
  | 'startContainer'
  | 'stopContainer'
  | 'removeContainer'
  | 'inspectContainer'
  | 'listContainers'
  | 'listNetworks'
>;

/** The guard adds the host's name servers itself; the Server's container has its own. */
type GuardRequest = Omit<LocalNetworkState, 'buildResolvers'>;

interface SyncReply {
  refused: LocalNetworkAttempt[];
  boot: boolean;
}

/** The interface a Docker network uses on the host: a chosen name, or one from its id. */
function bridgeOf(network: DockerNetwork): string {
  return network.Options?.['com.docker.network.bridge.name'] ?? `br-${network.Id.slice(0, 12)}`;
}

/** Project networks without the experimental fence, which filters its own networks. */
export function sandboxBridges(networks: readonly DockerNetwork[]): Map<string, string> {
  const bridges = new Map<string, string>();
  for (const network of networks) {
    const projectId = network.Labels?.['verity.project-id'];
    const component = network.Labels?.['verity.component'];
    if (projectId === undefined || network.Name.startsWith('verity-egress-')) continue;
    // Networks from before the component label are project networks too.
    if (component !== undefined && component !== 'project-network') continue;
    bridges.set(bridgeOf(network), projectId);
  }
  return bridges;
}

const isCurrent = (grant: EgressGrant, now: number): boolean =>
  grant.revokedAt === undefined &&
  grant.expiredAt === undefined &&
  // Session grants belong to the experimental fence, which knows sandbox generations.
  grant.lifetime === undefined &&
  (grant.expiresAt === null || grant.expiresAt > now);

export function localNetworkState(
  bridges: ReadonlyMap<string, string>,
  policies: ReadonlyMap<string, EgressPolicy>,
  sandboxResolvers: readonly string[],
  now: number,
): GuardRequest {
  const allowed: LocalNetworkAllowance[] = [];
  for (const [bridge, projectId] of bridges) {
    const policy = policies.get(projectId);
    for (const grant of policy?.grants ?? []) {
      const { host, protocol, port } = grant.target;
      if (!isCurrent(grant, now) || policy?.blockedHosts?.[host]) continue;
      if (isIP(host) === 0 || !mayRequestLocalAccess(grant.target)) continue;
      allowed.push({ bridge, address: host, protocol, port, expiresAt: grant.expiresAt });
    }
  }
  return {
    // Docker and the database promise no order, and a different one is not a change.
    sandboxes: [...bridges.keys()].sort(),
    builds: [BUILD_BRIDGE],
    // The setting also takes a zone (`fe80::1%eth0`) and any number of servers; the guard
    // refuses a whole state over either, and packets carry no zone anyway.
    sandboxResolvers: sandboxResolvers
      .map((server) => server.split('%', 1)[0] ?? server)
      .slice(0, 16),
    allowed: allowed.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)),
  };
}

function syncOverSocket(
  socketPath: string,
  state: GuardRequest,
  timeoutMs = 15_000,
): Promise<SyncReply> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      { socketPath, path: '/v1/sync', method: 'POST', timeout: timeoutMs },
      (response) => {
        let text = '';
        response.setEncoding('utf8').on('data', (chunk: string) => (text += chunk));
        response.on('error', reject);
        response.on('end', () => {
          try {
            const reply = JSON.parse(text) as Partial<SyncReply> & {
              error?: string;
              firewall?: boolean;
            };
            if (response.statusCode !== 200 || !Array.isArray(reply.refused))
              throw new LocalNetworkError(
                reply.firewall === true ? 'firewall_rules' : 'internal',
                reply.error ?? 'The local network guard refused the rules',
              );
            resolve({ refused: reply.refused, boot: reply.boot === true });
          } catch (error) {
            reject(error instanceof Error ? error : new Error('Invalid guard reply'));
          }
        });
      },
    );
    request.on('timeout', () => request.destroy(new Error('The local network guard timed out')));
    request.on('error', reject);
    request.end(JSON.stringify(state));
  });
}

export function createLocalNetworkGuard(options: {
  docker: GuardDocker;
  policies: Pick<ProjectEgressStore, 'policies' | 'requestFromSandbox'>;
  dataVolume: string;
  dataVolumeRoot: string;
  /** The running Server's own image reference, which carries the guard and nft. */
  image: () => Promise<string | undefined>;
  gid: number;
  /** `VERITY_SANDBOX_DNS_SERVERS`: sandboxes query these directly, wherever they are. */
  sandboxResolvers?: readonly string[] | undefined;
  log: { warn(obj: unknown, msg: string): void; info(obj: unknown, msg: string): void };
  sync?: (state: GuardRequest) => Promise<SyncReply>;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
}): LocalNetworkGuard {
  const now = options.now ?? Date.now;
  const wait = options.wait ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const directory = join(options.dataVolumeRoot, GUARD_DIRECTORY);
  const sync =
    options.sync ??
    ((state: GuardRequest) => syncOverSocket(join(directory, 'control.sock'), state));
  let status: LocalNetworkProtection | undefined;
  let currentProblem: LocalNetworkProblem | undefined;
  let exposed = false;
  let lastProblem: string | undefined;
  let bootReported: boolean | undefined;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ready = false;
  let worked = false;
  let queue: Promise<void> = Promise.resolve();
  const recent = new Map<string, number[]>();
  const asked = new Map<string, number>();
  /** Targets that already have a card or an answer; repeating them takes no slot. */
  const known = new Set<string>();

  const introduction = join(directory, 'introduced');
  let changedExisting: boolean | undefined;
  const readIntroduction = (): boolean | undefined => {
    if (changedExisting === undefined && existsSync(introduction))
      changedExisting = readFileSync(introduction, 'utf8').trim() === 'existing';
    return changedExisting;
  };
  /** Decided once, by the first run that enforced anything on this installation. */
  const recordIntroduction = (existing: boolean): void => {
    if (readIntroduction() !== undefined) return;
    writeFileSync(introduction, existing ? 'existing' : 'new');
    changedExisting = existing;
  };

  const ensureContainer = async (): Promise<void> => {
    if (options.sync !== undefined) return;
    const image = await options.image();
    if (image === undefined)
      throw new LocalNetworkError(
        'no_container_image',
        'The Server does not run from a container image',
      );
    mkdirSync(directory, { recursive: true });
    chmodSync(directory, 0o770);
    const spec = guardContainerSpec({ image, dataVolume: options.dataVolume, gid: options.gid });
    const existing = (await options.docker.listContainers?.())?.find((container) =>
      container.names?.includes(GUARD_NAME),
    );
    if (existing !== undefined) {
      if (existing.labels?.[GUARD_LABEL] !== GUARD_COMPONENT)
        throw new LocalNetworkError(
          'internal',
          `A container named ${GUARD_NAME} does not belong to Verity`,
        );
      if (existing.labels[GUARD_OWNER_LABEL] !== options.dataVolume)
        throw new LocalNetworkError(
          'other_installation',
          'Another Verity installation on this host already runs the guard',
        );
      const inspect = await options.docker.inspectContainer(existing.id);
      if (inspect.image === image) {
        if (!inspect.running) await options.docker.startContainer(existing.id);
        return;
      }
      // The rules belong to the host, not to this container, so replacing it opens nothing.
      await options.docker.stopContainer(existing.id).catch(() => undefined);
      await options.docker.removeContainer(existing.id);
    }
    const { id } = await options.docker.createContainer(spec);
    await options.docker.startContainer(id);
  };

  const report = async (
    bridges: ReadonlyMap<string, string>,
    attempts: readonly LocalNetworkAttempt[],
  ): Promise<void> => {
    const minuteAgo = now() - 60_000;
    for (const [key, at] of asked) if (at <= minuteAgo) asked.delete(key);
    for (const attempt of attempts) {
      const projectId = bridges.get(attempt.bridge);
      const target = { host: attempt.address, protocol: attempt.protocol, port: attempt.port };
      if (projectId === undefined || !mayRequestLocalAccess(target)) continue;
      const key = `${projectId}|${attempt.protocol}|${attempt.address}|${String(attempt.port)}`;
      if (asked.has(key)) continue;
      const times = (recent.get(projectId) ?? []).filter((at) => at > minuteAgo);
      if (!known.has(key)) {
        if (times.length >= REQUESTS_PER_MINUTE) continue;
        recent.set(projectId, [...times, now()]);
        if (known.size >= 10_000) known.clear();
        known.add(key);
      }
      asked.set(key, now());
      await options.policies.requestFromSandbox(projectId, target).catch((error: unknown) => {
        // A blocked host or a full list is an answer, not a fault.
        options.log.info({ err: error, projectId }, 'verity: local network request not recorded');
      });
    }
  };

  const run = async (): Promise<void> => {
    if (!ready) {
      await ensureContainer().catch(failure('guard_container'));
      ready = true;
    }
    const bridges = sandboxBridges((await options.docker.listNetworks?.()) ?? []);
    const policies = await options.policies.policies([...new Set(bridges.values())]);
    // Another Verity installation on this host has its own projects and its own rules.
    for (const [bridge, projectId] of bridges) if (!policies.has(projectId)) bridges.delete(bridge);
    const reply = await sync(
      localNetworkState(bridges, policies, options.sandboxResolvers ?? [], now()),
    ).catch(failure('guard_unreachable'));
    if (reply.boot !== bootReported) {
      bootReported = reply.boot;
      if (!reply.boot)
        options.log.warn(
          {},
          'verity: this host cannot load the local network rules before Docker starts; after a reboot they apply once the guard runs',
        );
    }
    recordIntroduction(bridges.size > 0);
    status = 'enforced';
    currentProblem = undefined;
    exposed = false;
    worked = true;
    lastProblem = undefined;
    await report(bridges, reply.refused);
  };

  /** Sandboxes under full network protection run on its own networks, not on these. */
  const runningUnfenced = async (): Promise<boolean> => {
    const networks = (await options.docker.listNetworks?.()) ?? [];
    const own = await options.policies.policies([...new Set(sandboxBridges(networks).values())]);
    const names = new Set(
      networks
        .filter((network) => [...sandboxBridges([network]).values()].some((id) => own.has(id)))
        .map(({ Name }) => Name),
    );
    const containers = (await options.docker.listContainers?.()) ?? [];
    return containers.some(
      ({ state, networkNames }) =>
        state === 'running' && networkNames?.some((name) => names.has(name)) === true,
    );
  };

  const attempt = async (tries: number): Promise<void> => {
    for (let index = 1; ; index += 1) {
      try {
        await run();
        return;
      } catch (error) {
        const problem = error instanceof Error ? error.message : 'unknown';
        // The container itself may be gone; the next try starts it again.
        ready = false;
        // A guard that just started needs a moment to open its socket.
        if (index < tries && !closed) {
          await wait(500);
          continue;
        }
        status = 'open';
        currentProblem = error instanceof LocalNetworkError ? error.problem : 'internal';
        // Not knowing is no reason to stay silent.
        exposed = await runningUnfenced().catch(() => true);
        if (problem !== lastProblem)
          options.log.warn(
            { err: error },
            'verity: sandboxes can reach the local network; the block could not be set up',
          );
        lastProblem = problem;
        return;
      }
    }
  };
  const enqueue = (tries: number): Promise<void> => {
    const next = queue.then(() => (closed ? undefined : attempt(tries)));
    queue = next;
    return next;
  };
  const tick = (): void => {
    if (closed) return;
    timer = setTimeout(() => {
      void enqueue(worked ? 4 : 1).finally(tick);
    }, SYNC_MS);
    timer.unref?.();
  };

  return {
    // The first start waits for the guard to come up. A guard that worked before gets a moment
    // to recover, or one failed call would let a new network start unguarded. A host that
    // never ran it stays usable without waiting every time.
    refresh: () => enqueue(worked ? 4 : lastProblem !== undefined ? 1 : 20),
    status: () => status,
    problem: () => currentProblem,
    exposed: () => exposed,
    changedExistingProjects: () =>
      readIntroduction() === true &&
      now() - (statSync(introduction, { throwIfNoEntry: false })?.mtimeMs ?? 0) < ANNOUNCE_MS,
    start: () => {
      void enqueue(20).finally(tick);
    },
    close: async () => {
      closed = true;
      clearTimeout(timer);
      await queue;
    },
  };
}

/** Every sandbox start passes here, so no sandbox runs before the rules know its network. */
export function guardSandboxStarts<T extends Pick<DockerClient, 'startContainer'>>(
  docker: T,
  guard: Pick<LocalNetworkGuard, 'refresh'>,
): T {
  return {
    ...docker,
    startContainer: async (id: string) => {
      await guard.refresh();
      await docker.startContainer(id);
    },
  };
}
