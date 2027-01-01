import { execFile, fork, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

/**
 * Starts frequent short commands from a small helper process.
 *
 * Node starts a process with `fork`, which runs synchronously on the main thread
 * and copies the page tables of the whole Server. Its cost grows with the
 * Server's memory, so at a few hundred `docker exec` calls a minute a large
 * Server on a busy host spends most of its time starting commands and answers
 * nothing else. The helper stays small, so each start is cheap and happens
 * outside the Server's event loop.
 *
 * The contract is `execFile`'s: the same result, and a rejection carrying `code`,
 * `signal`, `killed`, `stdout` and `stderr`.
 */
export interface LaunchOptions {
  env?: NodeJS.ProcessEnv | undefined;
  timeout?: number | undefined;
  maxBuffer?: number | undefined;
}

export interface LaunchRequest {
  id: number;
  command: string;
  args: string[];
  options: LaunchOptions;
}

export type LaunchReply =
  | { ready: true }
  | { id: number; stdout: string; stderr: string }
  | { id: number; error: { message: string; stdout: string; stderr: string } };

interface LaunchResult {
  stdout: string;
  stderr: string;
}

interface Pending {
  request: LaunchRequest;
  resolve: (result: LaunchResult) => void;
  reject: (error: Error) => void;
}

/** After a helper that never became ready, commands start directly for this long. */
const RETRY_MS = 60_000;

const execFileAsync = promisify(execFile);
const startDirectly = (
  command: string,
  args: string[],
  options: LaunchOptions,
): Promise<LaunchResult> => execFileAsync(command, args, { ...options, encoding: 'utf8' });

function forkHelper(): ChildProcess {
  // Compiled code runs the built helper; development and tests run its source.
  const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
  return fork(fileURLToPath(new URL(`./exec-launcher-main.${extension}`, import.meta.url)), [], {
    // Without the Server's own flags: the helper needs neither its heap nor a debugger.
    execArgv: ['--max-old-space-size=128'],
    // Keeps options that are present but undefined, which execFile tells apart.
    serialization: 'advanced',
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
}

export class ExecLauncher {
  private readonly fork: () => ChildProcess;
  private readonly now: () => number;
  private helper: { child: ChildProcess; ready: boolean } | undefined;
  private readonly pending = new Map<number, Pending>();
  private nextId = 0;
  private directUntil = 0;

  constructor(options: { fork?: () => ChildProcess; now?: () => number } = {}) {
    this.fork = options.fork ?? forkHelper;
    this.now = options.now ?? Date.now;
  }

  run(
    command: string,
    args: readonly string[],
    options: LaunchOptions = {},
  ): Promise<LaunchResult> {
    const helper = this.helper ?? this.start();
    if (!helper) return startDirectly(command, [...args], options);
    return new Promise((resolve, reject) => {
      const request: LaunchRequest = {
        id: ++this.nextId,
        command,
        args: [...args],
        // The helper's environment is a snapshot from its own start.
        options: { ...options, env: { ...(options.env ?? process.env) } },
      };
      this.pending.set(request.id, { request, resolve, reject });
      // Only work in progress keeps the Server's event loop alive.
      helper.child.ref();
      helper.child.channel?.ref();
      if (helper.ready) this.send(helper.child, request);
    });
  }

  private start(): { child: ChildProcess; ready: boolean } | undefined {
    if (this.now() < this.directUntil) return undefined;
    let child: ChildProcess;
    try {
      child = this.fork();
    } catch {
      this.directUntil = this.now() + RETRY_MS;
      return undefined;
    }
    const helper = { child, ready: false };
    this.helper = helper;
    child.on('message', (message: LaunchReply) => {
      if ('ready' in message) {
        helper.ready = true;
        for (const { request } of this.pending.values()) this.send(child, request);
      } else this.settle(message);
    });
    const ended = (): void => this.ended(helper);
    child.once('error', ended);
    child.once('exit', ended);
    child.once('disconnect', ended);
    return helper;
  }

  private send(child: ChildProcess, request: LaunchRequest): void {
    child.send(request, (error) => {
      if (!error) return;
      const entry = this.take(request.id);
      entry?.reject(new Error('The command could not be handed to its launcher', { cause: error }));
    });
  }

  private settle(message: Exclude<LaunchReply, { ready: true }>): void {
    const entry = this.take(message.id);
    if (!entry) return;
    if ('error' in message) entry.reject(Object.assign(new Error(), message.error));
    else entry.resolve({ stdout: message.stdout, stderr: message.stderr });
  }

  private take(id: number): Pending | undefined {
    const entry = this.pending.get(id);
    this.pending.delete(id);
    if (this.pending.size === 0 && this.helper) {
      this.helper.child.unref();
      this.helper.child.channel?.unref();
    }
    return entry;
  }

  private ended(helper: { child: ChildProcess; ready: boolean }): void {
    if (this.helper !== helper) return;
    this.helper = undefined;
    helper.child.kill('SIGKILL');
    const entries = [...this.pending.values()];
    this.pending.clear();
    if (!helper.ready) this.directUntil = this.now() + RETRY_MS;
    for (const { request, resolve, reject } of entries) {
      // Nothing was handed over before the helper was ready, so these never ran.
      if (!helper.ready)
        startDirectly(request.command, request.args, request.options).then(resolve, reject);
      // These may have run. Repeating a merge or a start is worse than reporting it.
      else
        reject(
          Object.assign(new Error('The command launcher ended before the command did'), {
            code: 'LAUNCHER_EXIT',
            stdout: '',
            stderr: '',
          }),
        );
    }
  }

  close(): void {
    if (this.helper?.child.connected) this.helper.child.disconnect();
  }
}

const launcher = new ExecLauncher();

/** `execFile` as a promise, started outside the Server's own process. */
export const launchExecFile = launcher.run.bind(launcher);
