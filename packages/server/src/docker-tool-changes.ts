import { request as httpRequest } from 'node:http';
import type { Duplex, Readable } from 'node:stream';
import { isUnixBaseUrl, parseUnixBaseUrl } from './docker.js';
import { count, newestWholeLines, object, redact, text, type Json } from './docker-tool-output.js';
import type { DockerToolRequest } from './docker-tool-request.js';
import type { DockerRead } from './runtime-diagnostics.js';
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

export type DockerChangeRequest = Extract<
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
  ): Promise<{ ended: boolean }>;
}

const CONTAINER_ID = /^[a-f0-9]{64}$/u;
const WRITE_PATH = /^\/containers\/[a-f0-9]{64}\/(?:restart\?t=10|stop\?t=10|start|exec)$/u;
const MAX_RESPONSE_BYTES = 64 * 1024;
/** A daemon frame is at most a few KiB; anything near this is not a frame. */
const MAX_PENDING_BYTES = 4 * 1024 * 1024;
const EXEC_TAIL_BYTES = 256 * 1024;
const SAFE_MOUNTS = new Set(['/var/lib/verity-agent-gateway', '/run/verity-agent-gateway']);
const SAFE_VOLUME = /agent-gateway-(?:state|control)(?:\/|$)/u;
const HOST_CAPABILITIES = new Set([
  'ALL',
  'SYS_ADMIN',
  'SYS_PTRACE',
  'SYS_MODULE',
  'DAC_READ_SEARCH',
]);

/**
 * Why `exec` in this container could reach stored secrets, or `undefined`. From the Safe's
 * volumes a process reads the master key or asks for values; from the Docker socket, the
 * host's root, Docker's own storage or host privileges it reaches those volumes anyway.
 */
function reachesSafe(inspected: Json): string | undefined {
  const host = object(inspected.HostConfig);
  if (host.Privileged === true) return 'it runs privileged';
  if (host.PidMode === 'host') return "it shares the host's processes";
  const caps = Array.isArray(host.CapAdd) ? host.CapAdd : [];
  if (caps.some((cap) => HOST_CAPABILITIES.has(String(cap).replace(/^CAP_/u, ''))))
    return 'it holds host capabilities';
  for (const entry of Array.isArray(inspected.Mounts) ? inspected.Mounts : []) {
    const mount = object(entry);
    const source = (text(mount.Source) ?? '').replace(/\/+$/u, '') || '/';
    const target = (text(mount.Destination) ?? '').replace(/\/+$/u, '');
    if (
      SAFE_MOUNTS.has(source) ||
      SAFE_MOUNTS.has(target) ||
      SAFE_VOLUME.test(source) ||
      SAFE_VOLUME.test(text(mount.Name) ?? '')
    )
      return "it mounts the Safe's state or control volume";
    if (source.endsWith('/docker.sock') || target.endsWith('/docker.sock'))
      return 'it holds the Docker socket';
    if (
      mount.Type === 'bind' &&
      (source === '/' || source === '/var/lib/docker' || source.startsWith('/var/lib/docker/'))
    )
      return "it mounts the host's root or Docker's storage";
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
        overflow = true;
        pending = Buffer.alloc(0);
      }
    },
    /** The kept output; `dropped` when older output had to go. */
    result(): { text: string; dropped: boolean } {
      const all = Buffer.concat(kept).toString('utf8');
      // Older output went: the first kept line may be the end of a longer one.
      const text = dropped ? all.slice(all.indexOf('\n') + 1) : all;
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
        const finish = (ended: boolean): void => {
          if (settled) return;
          settled = true;
          signal.removeEventListener('abort', abort);
          stream?.destroy();
          resolve({ ended });
        };
        const abort = (): void => {
          if (stream === undefined) req.destroy();
          finish(false);
        };
        const read = (source: Readable | Duplex): void => {
          stream = source;
          source.on('data', (chunk: Buffer) => onChunk(chunk));
          source.once('end', () => finish(true));
          source.once('close', () => finish(true));
          source.once('error', () => finish(false));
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
  /** Pause between reads of an exec that has ended but is not yet reported finished. */
  settleMs?: number;
}): DockerChanges {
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

    const reason = reachesSafe(inspected);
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
    const { ended } = await transport
      .execStart(execId, AbortSignal.timeout(timeoutSeconds * 1000), (chunk) => tail.push(chunk))
      .catch((error: unknown) => {
        throw new ControlPlaneSessionToolError(
          `Docker did not start the command: ${error instanceof Error ? error.message : 'unknown failure'}.`,
        );
      });
    let state = await json(`/exec/${execId}/json`);
    // The daemon can report an exec as running for a moment after its output has ended.
    for (let attempt = 0; ended && state.Running === true && attempt < 5; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, deps.settleMs ?? 100));
      state = await json(`/exec/${execId}/json`);
    }
    const running = state.Running === true;
    const collected = tail.result();
    const output = redact(collected.text);
    const kept = newestWholeLines(output);
    return {
      container: name,
      id,
      command: request.command.map(redact),
      exitCode: running ? null : count(state.ExitCode),
      running,
      // The daemon has no way to stop an exec; a timed-out command may still be running.
      timedOut: !ended,
      ...(ended ? {} : { timeoutSeconds }),
      truncated: collected.dropped || kept.length < output.length,
      output: kept,
    };
  };
}
