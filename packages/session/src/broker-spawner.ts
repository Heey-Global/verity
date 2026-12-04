import { gitAuthorFromEnv, UNSIGNED_COMMITS_ENV } from './git-author.js';
import { StderrTail } from './stderr-tail.js';
import { createConnection, type Socket } from 'node:net';
import { constants as osConstants } from 'node:os';
import { StringDecoder } from 'node:string_decoder';
import type { SpawnedProcess, Spawner } from './backend-contract.js';

const PROTOCOL_VERSION = 1;
const STDOUT_HIGH_WATER_BYTES = 1024 * 1024;
const MAX_BROKER_FRAME_BYTES = 8 * 1024 * 1024;
const STDIN_CHUNK_BYTES = 64 * 1024;

/**
 * The only part of {@link SpawnOptions.env} that crosses to the broker. The
 * broker builds the child environment from its OWN process env by allowlist, so
 * without this frame field Verity's per-turn runtime context — carried faithfully
 * from the Conductor through the supervisor client and re-validated by the runner
 * worker — was dropped at the last hop and never reached the agent. In-Sandbox
 * helpers such as `verity-code-review` read it to start a reviewer on this turn's
 * backend, so losing it silently mis-selected the reviewer.
 *
 * Forwarding the WHOLE environment would hand the broker (and through it the
 * agent) the caller's ambient env, which is exactly what the process split
 * exists to prevent — so only this context crosses, and the broker re-checks that for
 * itself rather than trusting the frame. The same keys are named in
 * `runner-worker-entry.ts` (guarding the request file) and in the broker; the
 * drift test in `broker-spawner.test.ts` keeps the three lists in step.
 */
/**
 * The turn's badge: a per-turn credential the Server minted (32 random bytes,
 * base64url) that in-Sandbox helpers present instead of the container-wide
 * capability, so a Server route learns which turn — and whose — is calling from
 * the shared project container. It crosses to the broker as its own frame field,
 * never inside `sessionEnv`, because an older broker rejects unknown
 * `sessionEnv` keys but ignores unknown fields. The name avoids TOKEN/KEY/SECRET,
 * which some agent CLIs strip from the environment of the commands they run.
 */
export const TURN_CAPABILITY_ENV = 'VERITY_TURN_CAPABILITY';
const TURN_CAPABILITY_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

export const SESSION_RUNTIME_ENV_KEYS = [
  'VERITY_SESSION_BACKEND',
  'VERITY_SESSION_MODEL',
  'VERITY_SESSION_ID',
  // Which of the person's AI accounts the turn runs on (ADR 0023 §3a). A Sandbox
  // toolkit that predates it rejects the key, so such a turn fails rather than
  // running on the default account.
  'VERITY_SESSION_ACCOUNT',
] as const;

function sessionRuntimeEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const forwarded: Record<string, string> = {};
  for (const key of SESSION_RUNTIME_ENV_KEYS) {
    const value = env[key];
    if (typeof value === 'string' && value.length > 0) forwarded[key] = value;
  }
  return forwarded;
}

class AsyncTextQueue implements AsyncIterable<string> {
  private readonly values: string[] = [];
  private readonly waiters: Array<(value: IteratorResult<string>) => void> = [];
  private ended = false;
  private queuedBytes = 0;

  constructor(
    private readonly pause: () => void,
    private readonly resume: () => void,
  ) {}

  push(value: string): boolean {
    if (this.ended) return false;
    const waiter = this.waiters.shift();
    if (waiter) waiter({ done: false, value });
    else {
      this.values.push(value);
      this.queuedBytes += Buffer.byteLength(value);
      if (this.queuedBytes >= STDOUT_HIGH_WATER_BYTES) this.pause();
    }
    return this.queuedBytes < STDOUT_HIGH_WATER_BYTES;
  }

  end(): void {
    if (this.ended) return;
    this.ended = true;
    for (const waiter of this.waiters.splice(0)) waiter({ done: true, value: undefined });
  }

  [Symbol.asyncIterator](): AsyncIterator<string> {
    return {
      next: async () => {
        const value = this.values.shift();
        if (value !== undefined) {
          this.queuedBytes -= Buffer.byteLength(value);
          if (this.queuedBytes < STDOUT_HIGH_WATER_BYTES / 2) this.resume();
          return { done: false, value };
        }
        if (this.ended) return { done: true, value: undefined };
        return await new Promise<IteratorResult<string>>((resolve) => this.waiters.push(resolve));
      },
    };
  }
}

function send(socket: Socket, frame: object): boolean {
  if (socket.destroyed || !socket.writable) return false;
  socket.write(`${JSON.stringify(frame)}\n`);
  return true;
}

function sendStdin(socket: Socket, data: string): boolean {
  // ACP writes can contain a full image. Slice the UTF-8 bytes before base64
  // encoding so the broker cap applies to each envelope and Unicode survives.
  const bytes = Buffer.from(data, 'utf8');
  for (let offset = 0; offset < bytes.length; offset += STDIN_CHUNK_BYTES) {
    if (
      !send(socket, {
        protocolVersion: PROTOCOL_VERSION,
        kind: 'stdin',
        data: bytes.subarray(offset, offset + STDIN_CHUNK_BYTES).toString('base64'),
      })
    )
      return false;
  }
  return !socket.destroyed && socket.writable;
}

async function requireBrokerIsolation(
  socketPath: string,
  planning: boolean,
  gatewayToolsOnly: boolean,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const peer = createConnection(socketPath);
    let buffered = '';
    const timer = setTimeout(
      () => finish(new Error('Agent security capability check timed out')),
      10_000,
    );
    const finish = (error?: Error): void => {
      clearTimeout(timer);
      peer.destroy();
      if (error) reject(error);
      else resolve();
    };
    peer.once('error', finish);
    peer.once('connect', () => send(peer, { protocolVersion: PROTOCOL_VERSION, kind: 'status' }));
    peer.on('data', (chunk: Buffer) => {
      buffered += chunk.toString('utf8');
      if (Buffer.byteLength(buffered) > 8192)
        return finish(new Error('Invalid broker capabilities'));
      if (!buffered.includes('\n')) return;
      try {
        const status = JSON.parse(buffered.split('\n')[0]!) as Record<string, unknown>;
        if (
          status['ok'] !== true ||
          status['managedAgentConfig'] !== true ||
          (planning && status['planningIsolation'] !== true) ||
          (gatewayToolsOnly && status['gatewayToolsOnlyVersion'] !== 1)
        ) {
          return finish(
            new Error(
              'Agent configuration or planning isolation is unavailable; update the Sandbox toolkit',
            ),
          );
        }
        finish();
      } catch {
        finish(new Error('Invalid broker capabilities'));
      }
    });
    peer.once('end', () =>
      finish(new Error('Broker did not report required security capabilities')),
    );
  });
}

export function createBrokerSpawner(
  socketPath: string,
  requireManagedConfiguration = false,
): Spawner {
  const spawner: Spawner = (command, args, options): SpawnedProcess => {
    const socket = createConnection(socketPath);
    let processBuffered = (): void => undefined;
    const stdout = new AsyncTextQueue(
      () => socket.pause(),
      () => {
        socket.resume();
        queueMicrotask(processBuffered);
      },
    );
    const stderrTail = new StderrTail();
    let exitDetails: { code: number | null; signal: NodeJS.Signals | null } | undefined;
    const stdoutDecoder = new StringDecoder('utf8');
    let pid: number | undefined;
    let spawned = false;
    let settled = false;
    let buffered = '';
    let pendingSignal: 'SIGTERM' | 'SIGKILL' | undefined;
    const pendingInput: string[] = options.stdin === undefined ? [] : [options.stdin];
    let stdinClosed = options.keepStdinOpen !== true;
    let resolveExited: (code: number) => void = () => undefined;
    const exited = new Promise<number>((resolve) => (resolveExited = resolve));
    const settle = (code: number): void => {
      if (settled) return;
      settled = true;
      const stdoutTail = stdoutDecoder.end();
      if (stdoutTail !== '') stdout.push(stdoutTail);
      stdout.end();
      socket.destroy();
      resolveExited(code);
    };
    const flushInput = (): void => {
      if (!spawned || settled) return;
      for (const data of pendingInput.splice(0)) {
        if (!sendStdin(socket, data)) return;
      }
      if (stdinClosed) send(socket, { protocolVersion: PROTOCOL_VERSION, kind: 'close-stdin' });
      if (pendingSignal !== undefined) {
        send(socket, { protocolVersion: PROTOCOL_VERSION, kind: 'signal', signal: pendingSignal });
      }
    };

    socket.once('connect', () => {
      void (async () => {
        if (
          requireManagedConfiguration ||
          options.planning === true ||
          options.gatewayToolsOnly === true
        ) {
          try {
            await requireBrokerIsolation(
              socketPath,
              options.planning === true,
              options.gatewayToolsOnly === true,
            );
          } catch (error) {
            stderrTail.push(String(error));
            settle(1);
            return;
          }
        }
        if (settled) return;
        const sessionEnv = sessionRuntimeEnv(options.env);
        const turnCapability = options.env?.[TURN_CAPABILITY_ENV];
        const gitAuthor = gitAuthorFromEnv(options.env);
        send(socket, {
          protocolVersion: PROTOCOL_VERSION,
          kind: 'spawn-agent',
          command,
          args,
          cwd: options.cwd,
          ...(options.planning === true ? { planning: true } : {}),
          ...(options.gatewayToolsOnly === true
            ? {
                gatewayToolsOnly: true,
                ...(options.gatewayToolsModel !== undefined
                  ? { gatewayToolsModel: options.gatewayToolsModel }
                  : {}),
              }
            : {}),
          ...(Object.keys(sessionEnv).length > 0 ? { sessionEnv } : {}),
          ...(typeof turnCapability === 'string' && TURN_CAPABILITY_PATTERN.test(turnCapability)
            ? { turnCapability }
            : {}),
          // The turn's author, as its own field for the same reason as the badge.
          ...(gitAuthor === undefined ? {} : { gitAuthor }),
          ...(options.env?.[UNSIGNED_COMMITS_ENV] === '1' ? { signCommits: false } : {}),
        });
      })();
    });
    processBuffered = (): void => {
      if (Buffer.byteLength(buffered) > MAX_BROKER_FRAME_BYTES && !buffered.includes('\n')) {
        stderrTail.clear();
        stderrTail.push('spawn broker frame exceeded the size limit');
        settle(1);
        return;
      }
      for (;;) {
        if (settled) break;
        const newline = buffered.indexOf('\n');
        if (newline < 0) break;
        const line = buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        if (Buffer.byteLength(line) > MAX_BROKER_FRAME_BYTES) {
          stderrTail.clear();
          stderrTail.push('spawn broker frame exceeded the size limit');
          settle(1);
          break;
        }
        let frame: Record<string, unknown>;
        try {
          frame = JSON.parse(line) as Record<string, unknown>;
        } catch {
          stderrTail.clear();
          stderrTail.push('spawn broker returned malformed JSON');
          settle(1);
          break;
        }
        if (frame.ok !== true) {
          const error = typeof frame.error === 'string' ? frame.error : 'spawn broker failed';
          stderrTail.push(`${stderrTail.text() ? '\n' : ''}${error}`);
          settle(1);
        } else if (frame.kind === 'spawned') {
          spawned = true;
          pid = typeof frame.pid === 'number' ? frame.pid : undefined;
          flushInput();
        } else if (frame.kind === 'stdout' && typeof frame.data === 'string') {
          const decoded = stdoutDecoder.write(Buffer.from(frame.data, 'base64'));
          if (decoded !== '' && !stdout.push(decoded)) break;
        } else if (frame.kind === 'stderr' && typeof frame.data === 'string') {
          stderrTail.push(Buffer.from(frame.data, 'base64'));
        } else if (frame.kind === 'exit') {
          exitDetails = {
            code: typeof frame.code === 'number' ? frame.code : null,
            signal: typeof frame.signal === 'string' ? (frame.signal as NodeJS.Signals) : null,
          };
          const signalNumber =
            typeof frame.signal === 'string'
              ? (osConstants.signals as Record<string, number>)[frame.signal]
              : undefined;
          settle(typeof frame.code === 'number' ? frame.code : 128 + (signalNumber ?? 0));
        }
      }
    };
    socket.on('data', (chunk) => {
      if (settled) return;
      buffered += chunk.toString('utf8');
      processBuffered();
    });
    socket.once('error', (error) => {
      stderrTail.push(`${stderrTail.text() ? '\n' : ''}${error.message}`);
      settle(1);
    });
    socket.once('close', () => {
      if (!settled) {
        if (Buffer.byteLength(buffered) > MAX_BROKER_FRAME_BYTES) {
          stderrTail.clear();
          stderrTail.push('spawn broker frame exceeded the size limit');
        }
        settle(1);
      }
    });

    return {
      stdout,
      get pid() {
        return pid;
      },
      exited,
      stderr: () => stderrTail.text(),
      exitDetails: () => exitDetails,
      kill: (signal = 'SIGTERM') => {
        if (signal !== 'SIGTERM' && signal !== 'SIGKILL') return;
        if (!spawned) pendingSignal = signal;
        else send(socket, { protocolVersion: PROTOCOL_VERSION, kind: 'signal', signal });
      },
      writeStdin: (data) => {
        if (stdinClosed || settled) return false;
        if (!spawned) pendingInput.push(data);
        else return sendStdin(socket, data);
        return true;
      },
      closeStdin: () => {
        if (stdinClosed) return;
        stdinClosed = true;
        if (spawned) send(socket, { protocolVersion: PROTOCOL_VERSION, kind: 'close-stdin' });
      },
    };
  };
  return spawner;
}
