import { request as httpRequest } from 'node:http';
import type { Duplex, Readable } from 'node:stream';
import { isUnixBaseUrl, parseUnixBaseUrl } from './docker.js';
import {
  count,
  newestWholeLines,
  object,
  redact,
  redactArgv,
  text,
  type Json,
} from './docker-tool-output.js';
import type { DockerToolRequest } from './docker-tool-request.js';
import { DockerDiagnosticReadError, type DockerRead } from './runtime-diagnostics.js';
import { ControlPlaneSessionToolError } from './session-handoff-tool.js';

/**
 * The changing operations of `verity_docker` (ADR 0006 Amendment 2): restart, stop and start
 * a container, and `exec` with an argument list. Each runs after its own card.
 *
 * The transport accepts only the fixed paths below, addressed by the full container ID the
 * daemon reported, so a name cannot be swapped for another container between the inspect and
 * the change. `exec` is refused in any container that mounts the Safe's state or control
 * volume: from there a process can read the master key, or ask the Safe to release values.
 */

type DockerChangeRequest = Extract<
  DockerToolRequest,
  { operation: 'restart_container' | 'stop_container' | 'start_container' | 'exec' }
>;

export interface DockerChangeTransport {
  /** One POST to a fixed daemon path; the body is JSON. */
  post(path: string, body: unknown, timeoutMs: number): Promise<{ status: number; bytes: Buffer }>;
  /** Runs a created exec, passing its multiplexed output on, until it ends or `signal` fires. */
  execStart(
    execId: string,
    signal: AbortSignal,
    onChunk: (chunk: Buffer) => void,
  ): Promise<{ ended: boolean; broken?: true }>;
}

const CONTAINER_ID = /^[a-f0-9]{64}$/u;
const WRITE_PATH = /^\/containers\/[a-f0-9]{64}\/(?:restart\?t=10|stop\?t=10|start|exec)$/u;
const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_CHECKED_CONTAINERS = 400;
/** A daemon frame is at most a few KiB; anything near this is not a frame. */
const MAX_PENDING_BYTES = 4 * 1024 * 1024;
const EXEC_TAIL_BYTES = 256 * 1024;
const SAFE_MOUNTS = ['/var/lib/verity-agent-gateway', '/run/verity-agent-gateway'];
const SAFE_VOLUME = /agent-gateway-(?:state|control)(?:\/|$)/u;
/** Where container runtimes keep their sockets on the host. */
const RUNTIME_PATHS = ['/run', '/var/run'];
/** Through these a process reaches other processes' files and memory, the Safe's included. */
const KERNEL_PATHS = ['/proc', '/sys'];
/** Docker's default capability set. Adding any other one can reach past the container. */
const DEFAULT_CAPABILITIES = new Set([
  'AUDIT_WRITE',
  'CHOWN',
  'DAC_OVERRIDE',
  'FOWNER',
  'FSETID',
  'KILL',
  'MKNOD',
  'NET_BIND_SERVICE',
  'NET_RAW',
  'SETFCAP',
  'SETGID',
  'SETPCAP',
  'SETUID',
  'SYS_CHROOT',
]);

/** The Safe gateway and the Server: containers with the Safe's volumes at their own paths. */
function holdsSafeMount(inspected: Json): boolean {
  const mounts = Array.isArray(inspected.Mounts) ? (inspected.Mounts as unknown[]) : [];
  return mounts.some((entry) =>
    SAFE_MOUNTS.includes(normal(text(object(entry).Destination) ?? '')),
  );
}

/** An ID prefix long enough that a short host name cannot match unrelated containers. */
function matchesId(id: string, ref: string): boolean {
  return /^[a-f0-9]{12,64}$/u.test(ref) && id.startsWith(ref);
}

function normal(path: string): string {
  // A loop, not /\/+$/: on a long run of slashes the regex backtracks quadratically.
  let end = path.length;
  while (end > 0 && path[end - 1] === '/') end -= 1;
  return path.slice(0, end) || '/';
}
/** One path contains the other: a bind of either reaches what the other holds. */
function overlaps(path: string, protectedPath: string): boolean {
  const a = normal(path);
  const b = normal(protectedPath);
  return a === b || a === '/' || b.startsWith(`${a}/`) || a.startsWith(`${b}/`);
}

/**
 * Why `exec` in this container could reach stored secrets, or `undefined`.
 *
 * The rule protects places rather than listing containers: a host path that contains or lies
 * within Docker's storage (where the Safe's volumes live), a runtime socket directory, or the
 * Safe's own mount points; any socket file; and the settings that reach the host around the
 * filesystem. Ordinary named volumes and project paths pass.
 */
async function reachesSafe(
  inspected: Json,
  json: (path: string) => Promise<Json>,
  list: (path: string) => Promise<unknown[]>,
  writableRoots: readonly string[],
  protectedPaths: readonly string[],
  self: string,
): Promise<string | undefined> {
  const host = object(inspected.HostConfig);
  if (host.Privileged === true) return 'it runs privileged';
  const pid = text(host.PidMode) ?? '';
  if (pid !== '' && pid !== 'private') return 'it shares another process namespace';
  if (host.UsernsMode === 'host') return "it uses the host's user namespace";
  // A writable /proc/sys lets container root set kernel.core_pattern and run on the host.
  const securityOpt = Array.isArray(host.SecurityOpt) ? host.SecurityOpt.map(String) : [];
  if (securityOpt.some((option) => /^systempaths[=:]unconfined$/u.test(option)))
    return "it can write the kernel's settings";
  // Without seccomp or AppArmor the kernel's whole surface is open to the default capabilities.
  if (
    securityOpt.some((option) =>
      /^(?:(?:seccomp|apparmor)[=:]unconfined|label[=:]disable)$/u.test(option),
    )
  )
    return 'it runs without seccomp, AppArmor or SELinux confinement';
  // The same, set through the API: Docker reports both lists for every container it runs.
  if (
    (Array.isArray(host.ReadonlyPaths) && !host.ReadonlyPaths.map(String).includes('/proc/sys')) ||
    (Array.isArray(host.MaskedPaths) && host.MaskedPaths.length === 0)
  )
    return "it can write the kernel's settings";
  if (Array.isArray(host.Devices) && host.Devices.length > 0) return 'it has host devices';
  // With the default MKNOD capability a device rule lets a command create the host's disk.
  if (Array.isArray(host.DeviceCgroupRules) && host.DeviceCgroupRules.length > 0)
    return 'it may create host devices';
  const network = text(host.NetworkMode) ?? '';
  if (network === 'host' || network.startsWith('container:'))
    return "it shares the host's or another container's network";
  const ipc = text(host.IpcMode) ?? '';
  if (ipc === 'host' || ipc.startsWith('container:'))
    return "it shares the host's or another container's memory";
  const caps = Array.isArray(host.CapAdd) ? host.CapAdd : [];
  if (
    caps.some((cap) => !DEFAULT_CAPABILITIES.has(String(cap).toUpperCase().replace(/^CAP_/u, '')))
  )
    return 'it holds capabilities beyond the defaults';
  const dockerRoot = text(object(await json('/info')).DockerRootDir) ?? '/var/lib/docker';
  // The Safe's volumes as the containers that hold them mount them, whatever they are named.
  const safeVolumes = new Set<string>();
  // Host paths other containers use for the Safe or a runtime socket: wherever they are,
  // a bind that contains or lies within one reaches it, read-only or not.
  const heldPaths: string[] = [];
  const containers = await list('/containers/json?all=1');
  // The daemon socket path the Server uses is a path in its own container; through that
  // container's mounts it becomes the host path a bind elsewhere would have to avoid.
  const daemonHostPaths: string[] = [];
  const selfSummary = containers.map(object).find((container) => {
    const containerId = text(container.Id) ?? '';
    const names = Array.isArray(container.Names) ? container.Names.map(String) : [];
    return self !== '' && (matchesId(containerId, self) || names.includes(`/${self}`));
  });
  // Verity's own services carry credentials in their environment (database passwords,
  // connector tokens) that redaction cannot recognise: they are part of the deployment the
  // Server belongs to, or marked as one of its components. Project sandboxes are neither.
  const labels = object(object(inspected.Config).Labels);
  const selfLabels = object(selfSummary?.Labels);
  if (
    typeof labels['verity.component'] === 'string' ||
    typeof labels['verity.managed-role'] === 'string'
  )
    return "it is one of Verity's own services";
  for (const key of ['com.docker.compose.project', 'verity.managed-deployment-id']) {
    const value = labels[key];
    if (typeof value !== 'string' || value === '') continue;
    // Without its own container the Server cannot tell its deployment from another one.
    if (selfSummary === undefined || selfLabels[key] === value)
      return "it is one of Verity's own services";
  }
  // Volumes Verity's services use (the database's data among them) are theirs alone.
  const verityVolumes = new Set<string>();
  const verityBinds: string[] = [];
  for (const container of containers.map(object)) {
    const containerLabels = object(container.Labels);
    const ofVerity =
      typeof containerLabels['verity.component'] === 'string' ||
      typeof containerLabels['verity.managed-role'] === 'string' ||
      (selfSummary !== undefined &&
        ['com.docker.compose.project', 'verity.managed-deployment-id'].some(
          (key) =>
            typeof selfLabels[key] === 'string' &&
            selfLabels[key] !== '' &&
            containerLabels[key] === selfLabels[key],
        ));
    if (!ofVerity) continue;
    for (const entry of Array.isArray(container.Mounts) ? (container.Mounts as unknown[]) : []) {
      const volume = text(object(entry).Name);
      if (object(entry).Type === 'volume' && volume !== null && volume !== '')
        verityVolumes.add(volume);
      const source = text(object(entry).Source);
      if (object(entry).Type === 'bind' && source !== null && source !== '')
        verityBinds.push(normal(source));
    }
  }
  const selfMounts = selfSummary?.Mounts;
  for (const socket of protectedPaths) {
    for (const entry of Array.isArray(selfMounts) ? (selfMounts as unknown[]) : []) {
      const mount = object(entry);
      const destination = normal(text(mount.Destination) ?? '');
      const source = text(mount.Source);
      if (source === null || source === '') continue;
      if (socket === destination || destination === '/' || socket.startsWith(`${destination}/`))
        daemonHostPaths.push(
          normal(
            `${normal(source)}${destination === '/' ? socket : socket.slice(destination.length)}`,
          ),
        );
    }
  }
  for (const container of containers) {
    const mounts = object(container).Mounts;
    for (const entry of Array.isArray(mounts) ? (mounts as unknown[]) : []) {
      const mount = object(entry);
      const destination = normal(text(mount.Destination) ?? '');
      const source = text(mount.Source);
      if (
        mount.Type === 'bind' &&
        source !== null &&
        source !== '' &&
        destination.endsWith('.sock')
      )
        heldPaths.push(normal(source));
      if (!SAFE_MOUNTS.includes(destination)) continue;
      if (mount.Type === 'bind' && source !== null && source !== '') heldPaths.push(normal(source));
      for (const key of [text(mount.Name), text(mount.Source)])
        if (key !== null && key !== '') safeVolumes.add(normal(key));
    }
  }
  // The other direction: a container that joined this one's process, IPC or network
  // namespace is visible from it, its files through /proc/<pid>/root included. Whatever that
  // container holds (the Safe, a socket, privileges) would be in reach, so any joiner refuses.
  const id = text(inspected.Id) ?? '';
  const ownName = text(inspected.Name)?.replace(/^\//u, '') ?? '';
  const joins = (mode: unknown): boolean => {
    const value = String(mode);
    if (!value.startsWith('container:')) return false;
    const ref = value.slice('container:'.length).replace(/^\//u, '');
    return ref === ownName || (/^[a-f0-9]{1,64}$/u.test(ref) && id.startsWith(ref));
  };
  const others = containers
    .map((other) => text(object(other).Id))
    .filter(
      (otherId): otherId is string =>
        otherId !== null && otherId !== id && CONTAINER_ID.test(otherId),
    );
  // Each read is bounded on its own; the count bounds the whole check.
  if (others.length > MAX_CHECKED_CONTAINERS)
    return 'this host runs too many containers to check them all';
  const deadline = Date.now() + 30_000;
  for (let start = 0; start < others.length; start += 8) {
    if (Date.now() > deadline) return 'checking the other containers took too long';
    const configs = await Promise.all(
      others
        .slice(start, start + 8)
        .map(async (otherId) => object((await json(`/containers/${otherId}/json`)).HostConfig)),
    );
    if (configs.some((config) => [config.PidMode, config.IpcMode, config.NetworkMode].some(joins)))
      return "another container shares this container's namespace";
  }
  const guarded = [
    dockerRoot,
    '/var/lib/docker',
    ...RUNTIME_PATHS,
    ...KERNEL_PATHS,
    ...SAFE_MOUNTS,
    ...heldPaths,
    ...protectedPaths,
    ...daemonHostPaths,
  ];
  // A project sandbox may use Verity's data only as Verity gives it: a subpath of a volume,
  // or a bind inside the worktree root. Anything more is no exception, label or not.
  const isProject = typeof labels['verity.project-id'] === 'string';
  const requested = object(inspected.HostConfig).Mounts;
  // Exempt only volumes that every mount takes as a subpath; one whole mount opens it all.
  const subpathVolumes = new Set<string>();
  const wholeVolumes = new Set<string>();
  for (const entry of Array.isArray(requested) ? (requested as unknown[]) : []) {
    const mount = object(entry);
    const source = text(mount.Source);
    if (mount.Type !== 'volume' || source === null) continue;
    const subpath = text(object(mount.VolumeOptions).Subpath);
    (subpath !== null && subpath !== '' ? subpathVolumes : wholeVolumes).add(source);
  }
  const binds = object(inspected.HostConfig).Binds;
  for (const bind of Array.isArray(binds) ? binds.map(String) : [])
    wholeVolumes.add(bind.split(':', 1)[0]!);
  for (const name of wholeVolumes) subpathVolumes.delete(name);
  const inWorktrees = (path: string): boolean =>
    writableRoots.some((root) => path === root || path.startsWith(`${root}/`));
  for (const entry of Array.isArray(inspected.Mounts) ? inspected.Mounts : []) {
    const mount = object(entry);
    const name = text(mount.Name) ?? '';
    const target = normal(text(mount.Destination) ?? '');
    const sources = [normal(text(mount.Source) ?? '')];
    if (mount.Type === 'volume' && name !== '') {
      // A local volume can itself be a bind of any host path; its real source is an option.
      const volume = object(await json(`/volumes/${encodeURIComponent(name)}`));
      // A volume plugin can serve anything; only Docker's own driver can be checked.
      if (typeof volume.Driver === 'string' && volume.Driver !== 'local')
        return 'it mounts a volume of another driver';
      const options = object(volume.Options);
      const device = text(options.device);
      // Whatever the mount options say (bind, rbind), an absolute device is a host path.
      // A block device holds a whole host filesystem, Docker's storage possibly included.
      if (device?.startsWith('/dev/') === true) return 'it mounts a host device';
      // Only a plain bind (type none) makes the device a host path; `//server/share` is CIFS.
      const plainBind = (text(options.type) ?? 'none') === 'none';
      if (plainBind && device?.startsWith('/') === true && !device.startsWith('//'))
        sources.push(normal(device));
      // Other options (overlay layers, network shares) point somewhere this check cannot see.
      else if (Object.keys(options).length > 0)
        return 'it mounts a volume backed by storage Verity cannot check';
    }
    if (
      SAFE_MOUNTS.some((path) => target === path) ||
      SAFE_VOLUME.test(name) ||
      safeVolumes.has(name) ||
      // Project sandboxes receive their worktree as a subpath of Verity's data volume.
      (verityVolumes.has(name) && !(isProject && subpathVolumes.has(name))) ||
      sources.some((source) => safeVolumes.has(source)) ||
      sources.some((source) => SAFE_VOLUME.test(source))
    )
      return "it mounts the Safe's state or control volume";
    if ([target, ...sources].some((path) => path.endsWith('.sock')))
      return 'it holds a runtime socket';
    // A named volume's source is its own directory inside Docker's storage, which is fine;
    // only a host path chosen by the container's author can contain more than itself.
    const hostPaths = mount.Type === 'bind' ? sources : sources.slice(1);
    if (hostPaths.some((source) => guarded.some((path) => overlaps(source, path))))
      return "it mounts the host's root, Docker's storage or a runtime directory";
    // Host paths Verity's services keep their data in; project sandboxes get their worktree
    // from such a path and are exempt, as for Verity's volumes.
    if (
      hostPaths.some(
        (source) =>
          verityBinds.some((path) => overlaps(source, path)) && !(isProject && inWorktrees(source)),
      )
    )
      return "it mounts a host path one of Verity's services uses";
    // Writing elsewhere on the host (a cron entry, a unit, a setuid binary) makes a command
    // host root, so only the roots Verity keeps project worktrees in may be written.
    if (
      mount.RW !== false &&
      hostPaths.some(
        (source) => !writableRoots.some((root) => source === root || source.startsWith(`${root}/`)),
      )
    )
      return 'it can write a host path outside the project worktrees';
  }
  return undefined;
}

/**
 * Keeps the newest output of a multiplexed stream as it arrives. Frames are parsed
 * incrementally, so a long-running command cannot hold more than the tail in memory.
 */
export function createFrameTail(limit = EXEC_TAIL_BYTES) {
  let pending = Buffer.alloc(0);
  const kept: Buffer[] = [];
  let size = 0;
  let dropped = false;
  let overflow = false;
  return {
    push(chunk: Buffer): void {
      if (overflow) return;
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 8) {
        const length = pending.readUInt32BE(4);
        if (pending.length < 8 + length) break;
        const payload = pending.subarray(8, 8 + length);
        pending = pending.subarray(8 + length);
        kept.push(payload);
        size += payload.length;
        while (size > limit && kept.length > 1) {
          size -= kept.shift()!.length;
          dropped = true;
        }
      }
      if (pending.length > MAX_PENDING_BYTES) {
        // Frame sync is lost: no later output can be placed, and the kept output is no
        // longer the newest, so none of it is returned.
        overflow = true;
        pending = Buffer.alloc(0);
        kept.length = 0;
        size = 0;
      }
    },
    /** The kept output; `dropped` when older output had to go. */
    result(): { text: string; dropped: boolean } {
      const all = Buffer.concat(kept).toString('utf8');
      // Older output went: the first kept line may be the end of a longer one.
      const start = all.indexOf('\n');
      const text = !dropped ? all : start === -1 ? '' : all.slice(start + 1);
      return { text, dropped: dropped || overflow };
    },
  };
}

/** The Unix socket transport. Changing operations are not offered through an HTTP proxy. */
export function createDockerChangeTransport(baseUrl: string): DockerChangeTransport | undefined {
  if (!isUnixBaseUrl(baseUrl)) return undefined;
  const { socketPath, apiPrefix } = parseUnixBaseUrl(baseUrl.replace(/\/$/u, ''));
  return {
    post: (path, body, timeoutMs) => {
      if (!WRITE_PATH.test(path)) return Promise.reject(new Error('Unexpected Docker write path'));
      const payload = body === undefined ? undefined : JSON.stringify(body);
      return new Promise((resolve, reject) => {
        const req = httpRequest(
          {
            socketPath,
            path: `${apiPrefix}${path}`,
            method: 'POST',
            headers: payload === undefined ? {} : { 'Content-Type': 'application/json' },
            signal: AbortSignal.timeout(timeoutMs),
          },
          (res) => {
            const chunks: Buffer[] = [];
            let size = 0;
            res.on('data', (chunk: Buffer) => {
              size += chunk.length;
              if (size <= MAX_RESPONSE_BYTES) chunks.push(chunk);
            });
            res.on('end', () =>
              resolve({ status: res.statusCode ?? 500, bytes: Buffer.concat(chunks) }),
            );
            res.on('error', reject);
          },
        );
        req.on('error', reject);
        req.end(payload);
      });
    },
    execStart: (execId, signal, onChunk) => {
      if (!CONTAINER_ID.test(execId)) return Promise.reject(new Error('Unexpected exec ID'));
      return new Promise((resolve, reject) => {
        let settled = false;
        let stream: Readable | Duplex | undefined;
        const finish = (ended: boolean, broken = false): void => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', abort);
          stream?.destroy();
          resolve(broken ? { ended, broken } : { ended });
        };
        const abort = (): void => {
          if (stream === undefined) req.destroy();
          finish(false);
        };
        const read = (source: Readable | Duplex): void => {
          stream = source;
          source.on('data', (chunk: Buffer) => onChunk(chunk));
          let complete = false;
          source.once('end', () => {
            complete = true;
            finish(true);
          });
          // A close without an end is a connection the daemon dropped, not a finished command.
          source.once('close', () => finish(complete, !complete));
          source.once('error', () => finish(false, true));
        };
        const req = httpRequest({
          socketPath,
          path: `${apiPrefix}/exec/${execId}/start`,
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Connection: 'Upgrade', Upgrade: 'tcp' },
        });
        req.once('upgrade', (_res, socket, head) => {
          if (head.length > 0) onChunk(head);
          read(socket);
        });
        req.once('response', (res) => {
          if (res.statusCode !== 200) {
            res.resume();
            if (!settled) {
              settled = true;
              signal.removeEventListener('abort', abort);
              reject(new Error(`Docker refused exec start (status ${res.statusCode ?? 0})`));
            }
            return;
          }
          read(res);
        });
        req.once('error', (error) => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', abort);
          reject(error);
        });
        if (signal.aborted) abort();
        else signal.addEventListener('abort', abort, { once: true });
        req.end(JSON.stringify({ Detach: false, Tty: false }));
      });
    },
  };
}

const OUTCOMES = {
  restart_container: { path: 'restart?t=10', done: 'restarted', unchanged: 'restarted' },
  stop_container: { path: 'stop?t=10', done: 'stopped', unchanged: 'already_stopped' },
  start_container: { path: 'start', done: 'started', unchanged: 'already_running' },
} as const;

/** A read about something other than the named container: its 404 is not "no such container". */
function about<T extends (path: string) => Promise<unknown>>(read: T): T {
  return (async (path: string) => {
    try {
      return await read(path);
    } catch (error) {
      if (error instanceof DockerDiagnosticReadError)
        throw new ControlPlaneSessionToolError(
          `Docker refused to describe ${path.split('?')[0]} (${error.reason === 'too_large' ? 'answer too large' : `status ${error.reason}`}).`,
        );
      throw error;
    }
  }) as T;
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

function refused(status: number): ControlPlaneSessionToolError {
  return new ControlPlaneSessionToolError(`Docker refused the request (status ${status}).`);
}

/** The tool's reader, so the daemon's answers and failures are classified in one place. */
export type DockerChanges = (request: DockerChangeRequest, read: DockerRead) => Promise<unknown>;

export function createDockerChanges(deps: {
  transport: DockerChangeTransport | undefined;
  /** Host directories whose subpaths containers may write: the project worktree root. */
  writableBindRoots?: readonly (string | undefined)[];
  /** The daemon socket the Server itself uses, wherever it lies. */
  daemonSocket?: string | undefined;
  /** The Server's own container (ID, ID prefix or name), which must never be stopped. */
  selfContainer?: string | undefined;
  /** Pause between reads of an exec that has ended but is not yet reported finished. */
  settleMs?: number;
}): DockerChanges {
  const writableRoots = (deps.writableBindRoots ?? []).flatMap((root) =>
    root === undefined || root === '' ? [] : [normal(root)],
  );
  const protectedPaths =
    deps.daemonSocket === undefined || deps.daemonSocket === '' ? [] : [normal(deps.daemonSocket)];
  return async (request, read) => {
    const json = async (path: string): Promise<Json> =>
      object(JSON.parse((await read(path)).bytes.toString('utf8')));
    const transport = deps.transport;
    if (transport === undefined)
      throw new ControlPlaneSessionToolError(
        'Changing operations need the Docker socket; this Server reaches Docker through a proxy.',
      );
    const inspected = await json(`/containers/${encodeURIComponent(request.container)}/json`);
    const id = text(inspected.Id);
    if (id === null || !CONTAINER_ID.test(id))
      throw new ControlPlaneSessionToolError('Docker returned an answer Verity cannot read.');
    const name = text(inspected.Name)?.replace(/^\//u, '') ?? id.slice(0, 12);

    if (request.operation !== 'exec') {
      // Stopping the Server or the Safe stops Verity, which then cannot start them again.
      const self = deps.selfContainer?.trim() ?? '';
      const isSelf = self !== '' && (matchesId(id, self) || name === self.replace(/^\//u, ''));
      if (request.operation === 'stop_container' && (isSelf || holdsSafeMount(inspected)))
        throw new ControlPlaneSessionToolError(
          `Stopping ${name} would stop Verity itself, and nothing could start it again from here. Restart it instead.`,
        );
      const outcome = OUTCOMES[request.operation];
      // Stopping waits up to ten seconds for the process to exit, restarting up to that plus a start.
      const { status } = await transport
        .post(`/containers/${id}/${outcome.path}`, undefined, 60_000)
        .catch((error: unknown) => {
          throw new ControlPlaneSessionToolError(
            isTimeout(error)
              ? `Docker did not answer within 60 seconds; ${name} may still be changing. Check it with inspect_container.`
              : 'Docker could not be reached.',
          );
        });
      if (status === 304) return { container: name, id, outcome: outcome.unchanged };
      if (status !== 204) throw refused(status);
      return { container: name, id, outcome: outcome.done };
    }

    // A failed check refuses: these reads decide whether the command may run at all.
    const reason = await reachesSafe(
      inspected,
      about(json),
      async (path) => {
        const value: unknown = JSON.parse((await about(read)(path)).bytes.toString('utf8'));
        // An answer that is not a list cannot show which containers hold the Safe.
        if (!Array.isArray(value)) throw new Error('Unexpected container list');
        return value as unknown[];
      },
      writableRoots,
      protectedPaths,
      deps.selfContainer?.trim() ?? '',
    ).catch((error: unknown) => {
      if (error instanceof ControlPlaneSessionToolError) throw error;
      throw new ControlPlaneSessionToolError(
        `exec is refused: Verity could not check what ${name} can reach.`,
      );
    });
    if (reason !== undefined)
      throw new ControlPlaneSessionToolError(
        `exec is refused in ${name}: ${reason}, from where a command can reach stored secrets. Use the read operations, or a shell on the host.`,
      );
    if (object(inspected.State).Running !== true)
      throw new ControlPlaneSessionToolError(`${name} is not running.`);
    const created = await transport
      .post(
        `/containers/${id}/exec`,
        {
          AttachStdin: false,
          AttachStdout: true,
          AttachStderr: true,
          Tty: false,
          Privileged: false,
          Cmd: request.command,
        },
        10_000,
      )
      .catch(() => {
        throw new ControlPlaneSessionToolError('Docker could not be reached.');
      });
    if (created.status !== 201) throw refused(created.status);
    const execId = text(object(JSON.parse(created.bytes.toString('utf8'))).Id);
    if (execId === null || !CONTAINER_ID.test(execId))
      throw new ControlPlaneSessionToolError('Docker returned an answer Verity cannot read.');
    const tail = createFrameTail();
    const timeoutSeconds = request.timeoutSeconds ?? 30;
    const { ended, broken } = await transport
      .execStart(execId, AbortSignal.timeout(timeoutSeconds * 1000), (chunk) => tail.push(chunk))
      .catch((error: unknown) => {
        throw new ControlPlaneSessionToolError(
          `Docker did not start the command: ${error instanceof Error ? error.message : 'unknown failure'}.`,
        );
      });
    // The command has run: whatever happens from here, its output goes back, so the agent does
    // not ask to run a command twice that may not be safe to repeat.
    let state: Json | undefined;
    if (broken !== true) {
      try {
        const execState = about(json);
        state = await execState(`/exec/${execId}/json`);
        // The daemon can report an exec as running for a moment after its output has ended.
        for (let attempt = 0; ended && state.Running === true && attempt < 5; attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, deps.settleMs ?? 100));
          state = await execState(`/exec/${execId}/json`);
        }
      } catch {
        state = undefined;
      }
    }
    const collected = tail.result();
    // Cut off mid-line by the deadline or a broken connection, the last line may hold the
    // start of a credential too short for any pattern to recognise.
    const complete = ended && broken !== true;
    const whole = complete
      ? collected.text
      : collected.text.slice(0, collected.text.lastIndexOf('\n') + 1);
    const output = redact(whole);
    const kept = newestWholeLines(output);
    const running = state === undefined ? null : state.Running === true;
    return {
      container: name,
      id,
      command: redactArgv(request.command),
      exitCode: state === undefined || running === true ? null : count(state.ExitCode),
      running,
      // The daemon has no way to stop an exec; a timed-out command may still be running.
      timedOut: !ended && broken !== true,
      ...(ended || broken === true ? {} : { timeoutSeconds }),
      ...(broken === true ? { connectionBroken: true } : {}),
      ...(state === undefined ? { stateUnknown: true } : {}),
      truncated:
        collected.dropped || whole.length < collected.text.length || kept.length < output.length,
      output: kept,
    };
  };
}
