import { redactProcessStderr } from '@verity/store';
import { z } from 'zod';
import {
  DockerDiagnosticReadError,
  resolveRuntimeWindow,
  type runtimeWindowSchema,
  type DockerRead,
} from './runtime-diagnostics.js';
import { dockerToolRequestSchema, type DockerToolRequest } from './docker-tool-request.js';
import type { ControlPlaneSessionTools } from './control-diagnostics-tool.js';
import type { ServerDeps } from './server-deps.js';
import { ControlPlaneSessionToolError } from './session-handoff-tool.js';

/**
 * `verity_docker`: fixed Docker operations for the Control session, run by the Server on the
 * agent's behalf after an approval card (ADR 0006 Amendment 2). The agent never reaches the
 * daemon itself; it names an operation and a container, and receives a projection of the
 * daemon's answer with environment values and recognised credentials removed.
 *
 * Every operation here is a GET through {@link DockerRead}, which cannot issue anything else.
 * The projection is the second half of the boundary: `inspect` would otherwise return each
 * container's environment, and Verity's own containers carry their credentials there.
 */

const MAX_LOG_CHARS = 64 * 1024;
const MAX_EVENTS = 256;
const MAX_ITEMS = 500;

type Json = Record<string, unknown>;

function object(value: unknown): Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : {};
}
function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function text(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}
function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
function seconds(value: unknown): string | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? new Date(value * 1000).toISOString()
    : null;
}
/** One value from daemon output, with recognised credentials removed. */
function redact(value: string): string {
  return redactProcessStderr(value, {}, { startsAtLineBoundary: true });
}
const KEPT_LABEL = /^(?:com\.docker\.compose\.(?:project|service)|verity\.[a-z0-9.-]+)$/u;
/** Values only of labels that name a container's role; others can carry credentials
 *  (basic-auth hashes, webhook URLs) that no pattern recognises, so only their name stays. */
function keptLabels(value: unknown): Record<string, string> {
  return Object.fromEntries(
    Object.entries(object(value)).map(([key, entry]) => [
      key,
      KEPT_LABEL.test(key) ? redact(String(entry)) : '[value omitted]',
    ]),
  );
}

/** Daemon output arrives as multiplexed frames unless the container has a TTY. */
export function demultiplexDockerLogs(bytes: Buffer): string {
  const framed =
    bytes.length >= 8 && bytes[0]! <= 2 && bytes[1] === 0 && bytes[2] === 0 && bytes[3] === 0;
  if (!framed) return bytes.toString('utf8');
  const parts: Buffer[] = [];
  let offset = 0;
  while (offset + 8 <= bytes.length) {
    const size = bytes.readUInt32BE(offset + 4);
    parts.push(bytes.subarray(offset + 8, Math.min(bytes.length, offset + 8 + size)));
    offset += 8 + size;
  }
  return Buffer.concat(parts).toString('utf8');
}

function inspectProjection(value: Json) {
  const config = object(value.Config);
  const host = object(value.HostConfig);
  const state = object(value.State);
  const restart = object(host.RestartPolicy);
  return {
    id: text(value.Id),
    name: text(value.Name)?.replace(/^\//u, '') ?? null,
    image: text(config.Image),
    imageId: text(value.Image),
    created: text(value.Created),
    state: {
      status: text(state.Status),
      running: state.Running === true,
      restarting: state.Restarting === true,
      exitCode: count(state.ExitCode),
      oomKilled: state.OOMKilled === true,
      startedAt: text(state.StartedAt),
      finishedAt: text(state.FinishedAt),
      health: text(object(state.Health).Status),
    },
    restartCount: count(value.RestartCount),
    command: [text(value.Path), ...list(value.Args).map(text)]
      .filter((part): part is string => part !== null)
      .map(redact),
    // Names only: Verity's own containers receive their credentials through the environment.
    environment: list(config.Env)
      .map((entry) => (typeof entry === 'string' ? entry.split('=', 1)[0]! : ''))
      .filter((name) => name.length > 0),
    labels: keptLabels(config.Labels),
    host: {
      runtime: text(host.Runtime),
      networkMode: text(host.NetworkMode),
      restartPolicy: text(restart.Name),
      privileged: host.Privileged === true,
      readonlyRootfs: host.ReadonlyRootfs === true,
      capAdd: list(host.CapAdd).map(String),
      capDrop: list(host.CapDrop).map(String),
      securityOpt: list(host.SecurityOpt).map(String),
      memoryBytes: count(host.Memory),
      memorySwapBytes: count(host.MemorySwap),
      nanoCpus: count(host.NanoCpus),
      pidsLimit: count(host.PidsLimit),
    },
    mounts: list(value.Mounts).map((entry) => {
      const mount = object(entry);
      return {
        type: text(mount.Type),
        source: text(mount.Source) ?? text(mount.Name),
        destination: text(mount.Destination),
        readOnly: mount.RW === false,
      };
    }),
    networks: Object.entries(object(object(value.NetworkSettings).Networks)).map(
      ([name, entry]) => ({ name, ipAddress: text(object(entry).IPAddress) }),
    ),
  };
}

function statsProjection(value: Json) {
  const memory = object(value.memory_stats);
  const cpu = object(value.cpu_stats);
  const networks = Object.values(object(value.networks)).map(object);
  const io = list(object(value.blkio_stats).io_service_bytes_recursive).map(object);
  const sum = (items: Json[], key: string) =>
    items.reduce((total, item) => total + (count(item[key]) ?? 0), 0);
  const ioOp = (op: string) =>
    sum(
      io.filter((entry) => String(entry.op).toLowerCase() === op),
      'value',
    );
  return {
    observedAt: text(value.read),
    memory: {
      usageBytes: count(memory.usage),
      limitBytes: count(memory.limit),
      failures: count(memory.failcnt),
    },
    cpu: {
      totalUsageNs: count(object(cpu.cpu_usage).total_usage),
      systemUsageNs: count(cpu.system_cpu_usage),
      onlineCpus: count(cpu.online_cpus),
    },
    pids: count(object(value.pids_stats).current),
    network: { rxBytes: sum(networks, 'rx_bytes'), txBytes: sum(networks, 'tx_bytes') },
    blockIo: { readBytes: ioOp('read'), writeBytes: ioOp('write') },
  };
}

function diskUsageProjection(value: Json) {
  const images = list(value.Images).map(object);
  const containers = list(value.Containers).map(object);
  const volumes = list(value.Volumes).map(object);
  const cache = list(value.BuildCache).map(object);
  const total = (items: Json[], pick: (item: Json) => unknown) =>
    items.reduce((sum, item) => sum + (count(pick(item)) ?? 0), 0);
  return {
    layersBytes: count(value.LayersSize),
    images: { count: images.length, sizeBytes: total(images, (image) => image.Size) },
    containers: {
      count: containers.length,
      writableBytes: total(containers, (entry) => entry.SizeRw),
    },
    volumes: {
      count: volumes.length,
      sizeBytes: total(volumes, (volume) => object(volume.UsageData).Size),
    },
    buildCache: { count: cache.length, sizeBytes: total(cache, (entry) => entry.Size) },
  };
}

function bounded<T>(items: readonly T[]) {
  return { items: items.slice(0, MAX_ITEMS), truncated: items.length > MAX_ITEMS };
}

/** The daemon did not answer: a refused connection, a timeout, or `fetch failed`. */
class DockerUnreachable extends Error {}

export function createDockerTool(deps: { read: DockerRead; now?: () => number }) {
  // Transport failures are classified here, where they happen: `fetch` reports an unreachable
  // daemon as a TypeError, which elsewhere means a defect in this module.
  const read: DockerRead = async (path) => {
    try {
      return await deps.read(path);
    } catch (error) {
      if (error instanceof DockerDiagnosticReadError) throw error;
      throw new DockerUnreachable();
    }
  };
  const json = async (path: string): Promise<unknown> => {
    const { bytes } = await read(path);
    return JSON.parse(bytes.toString('utf8')) as unknown;
  };
  const windowOf = (window: z.infer<typeof runtimeWindowSchema> | undefined) => {
    const now = deps.now?.() ?? Date.now();
    try {
      const resolved = resolveRuntimeWindow(window, now);
      // The daemon holds `/events` open until `until`; a window ending ahead of now would
      // outlast the reader's timeout instead of answering.
      return Date.parse(resolved.until) <= now
        ? resolved
        : resolveRuntimeWindow({ since: resolved.since, until: new Date(now).toISOString() }, now);
    } catch (error) {
      throw new ControlPlaneSessionToolError((error as Error).message);
    }
  };

  const run = async (request: DockerToolRequest): Promise<unknown> => {
    switch (request.operation) {
      case 'list_containers': {
        const value = await json(`/containers/json?all=${request.all === true ? 1 : 0}`);
        return {
          containers: bounded(
            list(value).map((entry) => {
              const item = object(entry);
              const labels = object(item.Labels);
              return {
                id: text(item.Id),
                names: list(item.Names).map((name) => String(name).replace(/^\//u, '')),
                image: text(item.Image),
                state: text(item.State),
                status: text(item.Status),
                created: seconds(item.Created),
                labels: keptLabels(
                  Object.fromEntries(
                    Object.entries(labels).filter(([key]) => KEPT_LABEL.test(key)),
                  ),
                ),
              };
            }),
          ),
        };
      }
      case 'inspect_container':
        return inspectProjection(
          object(await json(`/containers/${encodeURIComponent(request.container)}/json`)),
        );
      case 'read_logs': {
        const query = new URLSearchParams({
          stdout: '1',
          stderr: '1',
          timestamps: '1',
          tail: String(request.tail ?? 200),
        });
        const window = request.window === undefined ? undefined : windowOf(request.window);
        if (window !== undefined) {
          query.set('since', String(Date.parse(window.since) / 1000));
          query.set('until', String(Date.parse(window.until) / 1000));
        }
        const { bytes } = await read(
          `/containers/${encodeURIComponent(request.container)}/logs?${query.toString()}`,
        );
        // Redact before cutting, then keep only whole newest lines: a cut inside a line could
        // leave a credential without the prefix that identifies it.
        const output = redact(demultiplexDockerLogs(bytes));
        let kept = output;
        if (kept.length > MAX_LOG_CHARS) {
          const tail = kept.slice(-MAX_LOG_CHARS);
          const start = tail.indexOf('\n');
          kept = start === -1 ? '' : tail.slice(start + 1);
        }
        return {
          container: request.container,
          ...(window === undefined ? {} : { window }),
          truncated: kept.length < output.length,
          logs: kept,
        };
      }
      case 'read_stats':
        return statsProjection(
          object(
            await json(
              `/containers/${encodeURIComponent(request.container)}/stats?stream=false&one-shot=true`,
            ),
          ),
        );
      case 'list_events': {
        const window = windowOf(request.window);
        const filters: Record<string, string[]> = { type: ['container'] };
        if (request.container !== undefined) filters.container = [request.container];
        const query = new URLSearchParams({
          since: String(Math.floor(Date.parse(window.since) / 1000)),
          until: String(Math.floor(Date.parse(window.until) / 1000)),
          filters: JSON.stringify(filters),
        });
        const { bytes } = await read(`/events?${query.toString()}`);
        const records = bytes
          .toString('utf8')
          .split('\n')
          .filter((line) => line.trim().length > 0)
          .flatMap((line) => {
            try {
              return [object(JSON.parse(line))];
            } catch {
              return [];
            }
          });
        const kept = records.slice(-MAX_EVENTS);
        return {
          window,
          truncated: records.length > kept.length,
          events: kept.map((event) => {
            const actor = object(event.Actor);
            const attributes = object(actor.Attributes);
            const nanos = count(event.timeNano);
            return {
              at: nanos === null ? seconds(event.time) : new Date(nanos / 1e6).toISOString(),
              action: redact(text(event.Action) ?? text(event.status) ?? '').slice(0, 300),
              id: text(actor.ID),
              name: text(attributes.name),
              image: text(attributes.image),
              exitCode: text(attributes.exitCode),
            };
          }),
        };
      }
      case 'list_images':
        return {
          images: bounded(
            list(await json('/images/json')).map((entry) => {
              const item = object(entry);
              return {
                id: text(item.Id),
                tags: list(item.RepoTags).map(String),
                sizeBytes: count(item.Size),
                created: seconds(item.Created),
              };
            }),
          ),
        };
      case 'list_volumes':
        return {
          volumes: bounded(
            list(object(await json('/volumes')).Volumes).map((entry) => {
              const item = object(entry);
              return {
                name: text(item.Name),
                driver: text(item.Driver),
                mountpoint: text(item.Mountpoint),
                created: text(item.CreatedAt),
              };
            }),
          ),
        };
      case 'list_networks':
        return {
          networks: bounded(
            list(await json('/networks')).map((entry) => {
              const item = object(entry);
              return {
                id: text(item.Id),
                name: text(item.Name),
                driver: text(item.Driver),
                scope: text(item.Scope),
                internal: item.Internal === true,
              };
            }),
          ),
        };
      case 'read_disk_usage':
        return diskUsageProjection(object(await json('/system/df')));
    }
  };

  return async (input: unknown): Promise<unknown> => {
    const request = dockerToolRequestSchema.parse(input);
    try {
      return await run(request);
    } catch (error) {
      if (error instanceof ControlPlaneSessionToolError) throw error;
      if (error instanceof SyntaxError)
        throw new ControlPlaneSessionToolError('Docker returned an answer Verity cannot read.');
      if (error instanceof DockerDiagnosticReadError) {
        throw new ControlPlaneSessionToolError(
          error.reason === 404 && 'container' in request && request.container !== undefined
            ? 'No such container on this host.'
            : error.reason === 'too_large'
              ? 'Docker returned more than 512 KiB. Ask for fewer lines or a shorter window.'
              : `Docker refused the request (status ${error.reason}).`,
        );
      }
      if (error instanceof DockerUnreachable)
        throw new ControlPlaneSessionToolError('Docker could not be reached.');
      // Anything else is a defect in this module, not the daemon's; the gateway reports it.
      throw error;
    }
  };
}

/**
 * `verity_docker` for the Control session. The caller is checked again after the card,
 * since a session can lose its Control binding while the card is parked.
 */
export function createServerDockerTool(
  deps: Pick<ServerDeps, 'dockerTool'>,
  sessionTools: ControlPlaneSessionTools,
) {
  return async (
    input: Parameters<ControlPlaneSessionTools['authorizeCaller']>[0] & { request: unknown },
  ) => {
    await sessionTools.authorizeCaller(input);
    if (deps.dockerTool === undefined)
      throw new ControlPlaneSessionToolError('Docker is not configured on this Server.');
    return deps.dockerTool(input.request);
  };
}
