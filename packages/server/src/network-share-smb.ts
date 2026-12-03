// SMB3 access to a network share through Samba's `smbclient`. Every session
// demands transport encryption (`--client-protection=encrypt`), so a server
// that cannot encrypt is refused rather than spoken to in the clear. The
// password reaches smbclient through its environment, never its arguments.
import { normalizeNetworkSharePath } from '@verity/store';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable, Writable } from 'node:stream';

import { reserveNetworkShareStaging } from './network-share-staging-space.js';
import {
  LOCKED_DELETE_CONFLICT,
  lockedSmbDelete,
  type LockedSmbDelete,
} from './network-share-locked-delete.js';

export const NETWORK_SHARE_MAX_FILE_BYTES = 10_000_000;
export const DEFAULT_TIMEOUT_MS = 30_000;
// The agent's tool call travels through the internal MCP proxy, which gives up
// after INTERNAL_MCP_TIMEOUT_MS. The size probe and the transfer together must
// finish first, or the agent sees a failure for a file that still arrives.
// 4 minutes carry 100 MB at about 420 kB/s.
export const DOWNLOAD_TIMEOUT_MS = 240_000;
const STATUS = /\b(NT_STATUS_[A-Z0-9_]+)\b/;

export interface SmbTarget {
  host: string;
  port: number | null;
  share: string;
  username: string;
  password: Buffer;
}

export interface NetworkShareEntry {
  name: string;
  kind: 'folder' | 'file';
  size: number;
}

export interface NetworkShareFileInfo {
  kind: 'folder' | 'file';
  size: number;
  /** A content version for writes or a metadata version for stat. */
  version: string;
}

export type NetworkShareErrorCode =
  | 'unreachable'
  | 'sign_in_failed'
  | 'encryption_unavailable'
  | 'share_not_found'
  | 'not_found'
  | 'already_exists'
  | 'access_denied'
  | 'conflict'
  | 'too_large'
  | 'not_a_file'
  | 'not_a_folder'
  | 'not_empty'
  | 'timeout'
  | 'restore_failed'
  | 'interrupted'
  | 'failed';

const MESSAGES: Record<NetworkShareErrorCode, string> = {
  unreachable:
    'The Verity server cannot reach the NAS. Check the address and that it is on the same network or VPN.',
  sign_in_failed: 'The NAS rejected the username or password.',
  encryption_unavailable:
    'The NAS does not offer SMB3 encryption. Enable SMB3 and encryption on the NAS.',
  share_not_found: 'The NAS has no shared folder with this name.',
  not_found: 'No such file or folder.',
  already_exists: 'A file or folder with this name already exists.',
  access_denied: 'The NAS account may not do this here.',
  conflict: 'The file changed on the share since it was read. Read it again before changing it.',
  too_large: `Files on network shares are limited to ${NETWORK_SHARE_MAX_FILE_BYTES / 1_000_000} MB.`,
  not_a_file: 'This is a folder, not a file.',
  not_a_folder: 'This is a file, not a folder.',
  not_empty:
    'The folder is not empty. Use recursive deletion to delete a folder with its contents.',
  timeout: 'The NAS did not answer in time.',
  restore_failed:
    'The file could not be put back automatically. The previous version is kept next to it under a hidden .verity-….old name.',
  interrupted:
    'The connection to the NAS dropped during the change. The file may be missing from its name; its previous version is then kept next to it under a hidden .verity-….old name. Check the folder before changing it again.',
  failed: 'The network share operation failed.',
};

export class NetworkShareError extends Error {
  constructor(
    readonly code: NetworkShareErrorCode,
    /** The raw NT status, for logs only; never shown to agents. */
    readonly status?: string,
    message = MESSAGES[code],
  ) {
    super(message);
    this.name = 'NetworkShareError';
  }

  /** For a session that ended early: how many commands of its batch had completed. */
  completed?: number;
}

function errorFor(status: string): NetworkShareError {
  const code: NetworkShareErrorCode =
    status === 'NT_STATUS_LOGON_FAILURE' ||
    status === 'NT_STATUS_WRONG_PASSWORD' ||
    status === 'NT_STATUS_ACCOUNT_DISABLED'
      ? 'sign_in_failed'
      : status === 'NT_STATUS_BAD_NETWORK_NAME'
        ? 'share_not_found'
        : status === 'NT_STATUS_OBJECT_NAME_NOT_FOUND' ||
            status === 'NT_STATUS_OBJECT_PATH_NOT_FOUND' ||
            status === 'NT_STATUS_NO_SUCH_FILE' ||
            status === 'NT_STATUS_NOT_FOUND'
          ? 'not_found'
          : status === 'NT_STATUS_OBJECT_NAME_COLLISION'
            ? 'already_exists'
            : status === 'NT_STATUS_ACCESS_DENIED' || status === 'NT_STATUS_MEDIA_WRITE_PROTECTED'
              ? 'access_denied'
              : status === 'NT_STATUS_FILE_IS_A_DIRECTORY'
                ? 'not_a_file'
                : status === 'NT_STATUS_NOT_A_DIRECTORY'
                  ? 'not_a_folder'
                  : status === 'NT_STATUS_DIRECTORY_NOT_EMPTY'
                    ? 'not_empty'
                    : status === 'NT_STATUS_HOST_UNREACHABLE' ||
                        status === 'NT_STATUS_CONNECTION_REFUSED' ||
                        status === 'NT_STATUS_IO_TIMEOUT' ||
                        status === 'NT_STATUS_UNSUCCESSFUL' ||
                        status === 'NT_STATUS_NETWORK_UNREACHABLE' ||
                        status === 'NT_STATUS_CONNECTION_RESET' ||
                        status === 'NT_STATUS_CONNECTION_DISCONNECTED' ||
                        status === 'NT_STATUS_INVALID_NETWORK_RESPONSE'
                      ? 'unreachable'
                      : status === 'NT_STATUS_NOT_SUPPORTED' ||
                          status === 'NT_STATUS_ACCESS_DENIED_ENCRYPTION' ||
                          status === 'NT_STATUS_INVALID_PARAMETER_MIX'
                        ? 'encryption_unavailable'
                        : 'failed';
  return new NetworkShareError(code, status);
}

/** The smbclient form of a share path: `\`-separated, quoted. Names never contain `"` or newlines. */
function remote(path: string): string {
  if (/["\r\n]/.test(path)) throw new NetworkShareError('failed');
  return `"\\${path.split('/').filter(Boolean).join('\\')}"`;
}

export interface SmbClientOptions {
  /** The smbclient binary; tests point it at a Samba build of their own. */
  binary?: string;
  /** Extra environment, for library paths of a non-system Samba. */
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
  /** Timeout for a binary download; separate because transfers run far longer. */
  downloadTimeoutMs?: number;
  lockedDelete?: LockedSmbDelete;
}

/**
 * Runs one smbclient process with `commands` on stdin and returns each
 * command's output. smbclient flushes output only as it reads further input,
 * so the commands go in as one batch; a lookup of a name that cannot exist
 * follows each command, and its error line marks where that output ends.
 * With `-E` every message, NT status errors included, is on stderr.
 */
async function runBatch(
  target: SmbTarget,
  commands: readonly string[],
  options: SmbClientOptions,
  configDir: string,
  /** A local download to keep under the file limit while it is written. */
  download?: { path: string; maxBytes: number; hardLimit?: boolean | undefined },
  signal?: AbortSignal,
  transfer = false,
): Promise<string[]> {
  signal?.throwIfAborted();
  const mark = `.verity-mark-${randomUUID()}`;
  const input = commands
    .map((command, index) => `${command}\nallinfo "\\${mark}-${index}"\n`)
    .join('');
  const args = [
    '--configfile',
    join(configDir, 'smb.conf'),
    `//${target.host}/${target.share}`,
    ...(target.port === null ? [] : ['--port', String(target.port)]),
    '--client-protection=encrypt',
    '-E',
  ];
  const { output, timedOut, tooLarge } = await new Promise<{
    output: string;
    timedOut: boolean;
    tooLarge: boolean;
  }>((resolve, reject) => {
    let child: ChildProcessByStdio<Writable, null, Readable>;
    const binary = options.binary ?? 'smbclient';
    const hardLimit = download?.hardLimit === true;
    try {
      child = spawn(
        hardLimit ? 'prlimit' : binary,
        hardLimit
          ? [
              `--fsize=${download.maxBytes}:${download.maxBytes}`,
              // SIGXFSZ dumps core by default, and smbclient's memory holds the
              // share password; no core file may carry it to disk.
              '--core=0:0',
              '--',
              binary,
              ...args,
            ]
          : args,
        {
          env: {
            PATH: process.env.PATH,
            // smbclient reads path names and prints listings in a UTF-8 locale.
            LC_ALL: 'C.UTF-8',
            ...options.env,
            USER: target.username,
            PASSWD: target.password.toString('utf8'),
          },
          stdio: ['pipe', 'ignore', 'pipe'],
        },
      );
    } catch {
      // Node names the offending environment value in its message; that
      // value can be the password, so none of it may reach a log.
      reject(new NetworkShareError('failed', 'spawn'));
      return;
    }
    const abort = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', abort, { once: true });
    // A listener added to an already aborted signal never fires.
    if (signal?.aborted) abort();
    let text = '';
    let timedOut = false;
    let tooLarge = false;
    const wallTimeout = transfer
      ? options.downloadTimeoutMs
      : hardLimit
        ? (options.downloadTimeoutMs ?? DOWNLOAD_TIMEOUT_MS)
        : (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const timer =
      wallTimeout === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            child.kill('SIGKILL');
          }, wallTimeout);
    // The size checked before a download is only the server's word; a file
    // that grows meanwhile must not fill the server's disk.
    const watchdog =
      download === undefined
        ? undefined
        : setInterval(() => {
            void stat(download.path)
              .then((info) => {
                if (info.size <= download.maxBytes) return;
                tooLarge = true;
                child.kill('SIGKILL');
              })
              .catch(() => undefined);
          }, 100);
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      text += chunk;
    });
    child.on('error', (error: NodeJS.ErrnoException) => {
      signal?.removeEventListener('abort', abort);
      clearTimeout(timer);
      clearInterval(watchdog);
      reject(
        hardLimit && error.code === 'ENOENT'
          ? new NetworkShareError(
              'failed',
              'spawn',
              'Network share downloads require util-linux prlimit.',
            )
          : new NetworkShareError('failed', 'spawn'),
      );
    });
    child.on('close', (_code, exitSignal) => {
      signal?.removeEventListener('abort', abort);
      clearTimeout(timer);
      clearInterval(watchdog);
      // Under prlimit, a missing smbclient is reported by prlimit, not as ENOENT.
      if (hardLimit && /^prlimit: failed to execute/mu.test(text)) {
        reject(new NetworkShareError('failed', 'spawn'));
        return;
      }
      resolve({ output: text, timedOut, tooLarge: tooLarge || exitSignal === 'SIGXFSZ' });
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(`${input}quit\n`);
  });
  signal?.throwIfAborted();
  const outputs: string[] = [];
  let current: string[] = [];
  for (const line of output.split('\n')) {
    if (line.includes(mark)) {
      outputs.push(current.join('\n'));
      current = [];
    } else current.push(line);
  }
  if (tooLarge || timedOut || outputs.length < commands.length) {
    // The session ended early: no connection, sign-in or encryption, or a
    // timeout. smbclient reports a server without encryption in words, not as
    // an NT status. Only what followed the last completed command explains the
    // end; the markers before it carry their own not-found status.
    const ending = current.join('\n');
    const status = STATUS.exec(ending)?.[1];
    const error = tooLarge
      ? // Transfers and checksums have no fixed limit: growth past the checked
        // size means the file changed underneath.
        new NetworkShareError(transfer ? 'conflict' : 'too_large')
      : timedOut
        ? new NetworkShareError('timeout')
        : /doesn't support SMB3 encryption|encryption required/i.test(ending)
          ? new NetworkShareError('encryption_unavailable')
          : status
            ? errorFor(status)
            : new NetworkShareError('unreachable');
    error.completed = outputs.length;
    throw error;
  }
  return outputs;
}

/** The NT status a command's output reports, if any. */
function statusOf(output: string | undefined): NetworkShareError | undefined {
  if (output === undefined) return undefined;
  // A listed file may be named like a status; only smbclient's own messages count.
  const messages = output
    .split('\n')
    .filter((line) => !LS_LINE.test(line))
    .join('\n');
  const status = STATUS.exec(messages)?.[1];
  return status ? errorFor(status) : undefined;
}

function succeeded(output: string | undefined): string {
  const error = statusOf(output);
  if (error) throw error;
  return output ?? '';
}

const LS_LINE = /^ {2}(.+?)\s+([A-Z]*)\s+(\d+)\s+\w{3} \w{3} [ \d]\d \d\d:\d\d:\d\d \d{4}$/;

export function parseListing(output: string, requireComplete = false): NetworkShareEntry[] {
  const entries: NetworkShareEntry[] = [];
  for (const line of output.split('\n')) {
    const match = LS_LINE.exec(line);
    if (!match) {
      if (
        requireComplete &&
        line !== '' &&
        !/^\t\t\d+ blocks of size \d+\. \d+ blocks available$/.test(line)
      )
        throw new NetworkShareError(
          'failed',
          undefined,
          'The NAS returned a directory entry Verity could not parse safely.',
        );
      continue;
    }
    const [, name, attributes, size] = match;
    if (name === '.' || name === '..') continue;
    // Hidden and system entries (#recycle, @eaDir, desktop.ini) are NAS plumbing.
    if (!requireComplete && (attributes!.includes('H') || attributes!.includes('S'))) continue;
    entries.push({
      name: name!,
      kind: attributes!.includes('D') ? 'folder' : 'file',
      size: Number(size),
    });
  }
  return entries.sort((a, b) =>
    a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'folder' ? -1 : 1,
  );
}

export function parseInfo(output: string): { kind: 'folder' | 'file'; size: number } {
  const attributes = Number.parseInt(/^attributes:.*\((\w+)\)/m.exec(output)?.[1] ?? '0', 16);
  const kind = (attributes & 0x10) !== 0 ? 'folder' : 'file';
  const stream = /^stream: \[::\$DATA\], (\d+) bytes/m.exec(output)?.[1];
  // A file without a reported data stream has an unknown size: treat it as
  // too large rather than download something unbounded.
  const size = stream !== undefined ? Number(stream) : kind === 'folder' ? 0 : Infinity;
  return { kind, size };
}

function scopedSmbRun(run: Run, signal?: AbortSignal): Run {
  return signal
    ? (target, commands, download, maxBytes, _signal, hardLimit, transfer) =>
        run(target, commands, download, maxBytes, signal, hardLimit, transfer)
    : run;
}

type Run = (
  target: SmbTarget,
  commands: readonly string[],
  download?: string,
  maxBytes?: number,
  signal?: AbortSignal,
  /** Also cap the written file size in the kernel (RLIMIT_FSIZE via prlimit). */
  hardLimit?: boolean,
  transfer?: boolean,
) => Promise<string[]>;

/**
 * Recovery for a change that moves a file aside under the hidden `previous`
 * name. `recover` puts it back (and drops an upload under `temporary`) and
 * throws the error that tells the agent where the original is.
 */
function asideRecovery(
  run: Run,
  target: SmbTarget,
  path: string,
  previous: string,
  temporary?: string,
): (error: unknown, mayHaveMoved: boolean) => Promise<never> {
  /**
   * `aside` means the server confirmed the original is still under its hidden
   * name; `unknown` means the server could not be reached to ask, so the
   * caller's own error stands.
   */
  const restore = async (): Promise<'restored' | 'aside' | 'unknown'> => {
    const results = await run(target, [
      `rename ${remote(previous)} ${remote(path)}`,
      ...(temporary === undefined ? [] : [`del ${remote(temporary)}`]),
    ]).catch(() => undefined);
    if (results === undefined) return 'unknown';
    const error = statusOf(results[0]);
    // Not found: nothing was moved aside, the original never left its name.
    return error === undefined || error.code === 'not_found' ? 'restored' : 'aside';
  };
  /**
   * If the server cannot be asked and the original may already be under its
   * hidden name, say so instead of a plain connection error that would invite
   * writing a fresh file over the gap.
   */
  return async (error, mayHaveMoved) => {
    const outcome = await restore();
    if (outcome === 'aside') throw new NetworkShareError('restore_failed');
    if (outcome === 'unknown' && mayHaveMoved) throw new NetworkShareError('interrupted');
    throw error;
  };
}

/**
 * Moves the file at `path` aside under `previous` and checks that the moved
 * bytes are `expectedVersion`. Moving is atomic, so whatever another writer
 * saved before that moment is what gets compared. On any mismatch or failure
 * the file is put back and the matching error thrown.
 */
async function moveAsideMatching(
  run: Run,
  target: SmbTarget,
  dir: string,
  path: string,
  previous: string,
  expectedVersion: string,
  recover: (error: unknown, mayHaveMoved: boolean) => Promise<never>,
): Promise<void> {
  const replacedCopy = join(dir, 'replaced');
  let moved: string[];
  try {
    moved = await run(
      target,
      [`rename ${remote(path)} ${remote(previous)}`, `get ${remote(previous)} "${replacedCopy}"`],
      replacedCopy,
    );
  } catch (error) {
    // A failure may have cut the rename short after it took effect; the
    // restore finds out which.
    return recover(error, true);
  }
  const [moveAside, download] = moved;
  const failure = statusOf(moveAside) ?? statusOf(download);
  // A copy that cannot be read, or grew past the limit, proves nothing:
  // never let it pass as some version of the original.
  const copy =
    failure === undefined
      ? await stat(replacedCopy)
          .then((info) =>
            info.size > NETWORK_SHARE_MAX_FILE_BYTES ? undefined : readFile(replacedCopy),
          )
          .catch(() => undefined)
      : undefined;
  const replaced = copy === undefined ? undefined : contentVersion(copy);
  if (failure !== undefined || replaced !== expectedVersion)
    return recover(failure ?? new NetworkShareError('conflict'), statusOf(moveAside) === undefined);
}

const METADATA_PREFIX = 'meta:';
export function isNetworkShareMetadataVersion(version: string | undefined): version is string {
  return version?.startsWith(METADATA_PREFIX) === true;
}

export type ApprovedSmbFile = { digest: string; size: number };
const MAX_DELETE_ENTRIES = 500;
/**
 * Verified deletion hashes every byte before the card, again after approval
 * and under the delete lock. The post-approval pass must finish inside the
 * gateway's window, and the deletion inside the grant lock's lease.
 */
export const MAX_VERIFIED_DELETE_BYTES = 256 * 1024 * 1024;
const tooLargeToVerify = () =>
  new NetworkShareError(
    'failed',
    undefined,
    'Verified deletion supports at most 256 MB of file contents in one request. Delete large files or subfolders separately.',
  );

type DeleteInventory = { digest: string; files: number; folders: number; bytes: number };

function metadata(output: string): NetworkShareFileInfo & { created: string } {
  const info = parseInfo(output);
  const created = /^create_time:[ \t]*(.+)$/m.exec(output)?.[1];
  const written = /^write_time:[ \t]*(.+)$/m.exec(output)?.[1];
  const attributes = /^attributes:.*\(([0-9a-f]+)\)/im.exec(output)?.[1];
  if (
    !created ||
    !written ||
    attributes === undefined ||
    (Number.parseInt(attributes, 16) & 0x400) !== 0 ||
    !Number.isSafeInteger(info.size)
  )
    throw new NetworkShareError(
      'failed',
      undefined,
      'The NAS did not provide supported item metadata.',
    );
  // Access and change timestamps can be updated by inspecting or renaming an item.
  const version =
    METADATA_PREFIX +
    contentVersion(Buffer.from(JSON.stringify([info.kind, info.size, created, written])));
  return { ...info, version, created };
}

async function itemMetadata(run: Run, target: SmbTarget, path: string) {
  return metadata(succeeded((await run(target, [`allinfo ${remote(path)}`]))[0]));
}

/**
 * SMB servers can resolve server-side links without reporting reparse points.
 * Only the deployment administrator can attest to the server's link policy.
 */
function requireNoLinkTraversal(target: SmbTarget, configured?: string): void {
  let shares: unknown;
  try {
    shares = JSON.parse(configured ?? '[]');
  } catch {
    shares = [];
  }
  if (
    !Array.isArray(shares) ||
    !shares.some(
      (entry: unknown) =>
        Array.isArray(entry) &&
        entry.length === 3 &&
        entry[0] === target.host &&
        entry[1] === (target.port ?? 445) &&
        entry[2] === target.share,
    )
  )
    throw new NetworkShareError(
      'access_denied',
      undefined,
      'Recursive deletion requires an SMB share explicitly configured as not following links.',
    );
}

/**
 * smbclient has no escape for a quoted local path; every caller passes a
 * server-made staging path or a descriptor path, so refuse anything else.
 */
function quotedLocal(path: string): string {
  if (!path.startsWith('/') || /["\\\0\r\n]/u.test(path))
    throw new NetworkShareError('failed', undefined, 'Unsupported local staging path.');
  return `"${path}"`;
}

async function remoteDigest(
  run: Run,
  target: SmbTarget,
  path: string,
  dir: string,
  size: number,
): Promise<string> {
  const reservation = await reserveNetworkShareStaging(
    dir,
    BigInt(Math.max(size + 1, 4096)),
    2_000_000_000n,
  );
  const local = join(dir, 'digest');
  try {
    succeeded(
      (
        await run(
          target,
          [`get ${remote(path)} "${local}"`],
          local,
          Math.max(size + 1, 4096),
          undefined,
          true,
        )
      )[0],
    );
    if ((await stat(local)).size !== size) throw new NetworkShareError('conflict');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(local) as AsyncIterable<Buffer>) hash.update(chunk);
    return hash.digest('hex');
  } finally {
    try {
      await rm(local, { force: true });
    } finally {
      reservation.release();
    }
  }
}

async function deleteInventory(
  run: Run,
  target: SmbTarget,
  root: string,
  dir: string,
  original = root,
) {
  const entries = [{ name: '', digest: '', ...(await itemMetadata(run, target, root)) }];
  if (entries[0]!.kind !== 'folder') throw new NetworkShareError('not_a_folder');
  let files = 0;
  let bytes = 0;
  let listedBytes = 0;
  for (const entry of entries) {
    if (entry.kind === 'file') {
      files++;
      bytes += entry.size;
      entry.digest = await remoteDigest(run, target, `${root}/${entry.name}`, dir, entry.size);
      continue;
    }
    const parent = entry.name ? `${root}/${entry.name}` : root;
    const listing = succeeded((await run(target, [`ls ${remote(`${parent}/*`)}`]))[0]);
    const children = parseListing(listing, true);
    if (entries.length + children.length > MAX_DELETE_ENTRIES)
      throw new NetworkShareError(
        'failed',
        undefined,
        'Recursive deletion supports at most 500 entries, including the target folder.',
      );
    const paths = children.map(({ name }) => {
      const path = `${parent}/${name}`;
      const logicalPath = original + path.slice(root.length);
      if (/[\\/]/u.test(name) || normalizeNetworkSharePath(logicalPath) !== logicalPath)
        throw new NetworkShareError(
          'failed',
          undefined,
          'The folder contains a name that cannot be changed through Verity.',
        );
      return path;
    });
    if (new Set(paths.map((path) => path.toLowerCase())).size !== paths.length)
      throw new NetworkShareError('conflict');
    if (paths.length === 0) continue;
    const outputs = await run(
      target,
      paths.map((path) => `allinfo ${remote(path)}`),
    );
    for (const [index, path] of paths.entries()) {
      const info = metadata(succeeded(outputs[index]));
      if (info.kind !== children[index]!.kind) throw new NetworkShareError('conflict');
      if (info.kind === 'file') listedBytes += info.size;
      // Refuse before hashing anything that could not finish in time.
      if (listedBytes > MAX_VERIFIED_DELETE_BYTES) throw tooLargeToVerify();
      entries.push({ name: path.slice(root.length + 1), digest: '', ...info });
    }
  }
  const digest = createHash('sha256')
    .update(
      JSON.stringify(entries.map(({ name, version, digest }) => [name, version, digest]).sort()),
    )
    .digest('hex');
  const summary: DeleteInventory = { digest, files, folders: entries.length - files - 1, bytes };
  return { entries, summary };
}

/** Network share operations against one target, each step one encrypted smbclient run. */
export class SmbClient {
  constructor(private readonly options: SmbClientOptions = {}) {}

  private async batches<T>(work: (run: Run, dir: string) => Promise<T>): Promise<T> {
    const dir = await mkdtemp(join(tmpdir(), 'verity-smb-'));
    try {
      // A configuration of our own: no system smb.conf may weaken the encryption demand.
      await writeFile(join(dir, 'smb.conf'), '[global]\n  client min protocol = SMB3\n', {
        mode: 0o600,
      });
      return await work(
        (
          target,
          commands,
          download,
          maxBytes = NETWORK_SHARE_MAX_FILE_BYTES,
          signal,
          hardLimit,
          transfer,
        ) =>
          runBatch(
            target,
            commands,
            this.options,
            dir,
            download === undefined
              ? undefined
              : {
                  path: download,
                  maxBytes,
                  hardLimit,
                },
            signal,
            transfer,
          ),
        dir,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Connects and lists the share root: proves address, sign-in and encryption. */
  async test(target: SmbTarget): Promise<void> {
    await this.batches(async (run) => {
      succeeded((await run(target, ['ls "\\*"']))[0]);
    });
  }

  async list(target: SmbTarget, path: string): Promise<NetworkShareEntry[]> {
    return this.batches(async (run) => {
      if (path === '') return parseListing(succeeded((await run(target, ['ls "\\*"']))[0]));
      const [info, listing] = await run(target, [
        `allinfo ${remote(path)}`,
        `ls ${remote(`${path}/*`)}`,
      ]);
      if (parseInfo(succeeded(info)).kind !== 'folder') throw new NetworkShareError('not_found');
      return parseListing(succeeded(listing));
    });
  }

  async info(target: SmbTarget, path: string): Promise<{ kind: 'folder' | 'file'; size: number }> {
    return this.batches(async (run) =>
      parseInfo(succeeded((await run(target, [`allinfo ${remote(path)}`]))[0])),
    );
  }

  async read(target: SmbTarget, path: string): Promise<{ content: Buffer; version: string }> {
    return this.batches(async (run, dir) => {
      const info = parseInfo(succeeded((await run(target, [`allinfo ${remote(path)}`]))[0]));
      if (info.kind !== 'file') throw new NetworkShareError('not_a_file');
      if (info.size > NETWORK_SHARE_MAX_FILE_BYTES) throw new NetworkShareError('too_large');
      const local = join(dir, 'download');
      succeeded((await run(target, [`get ${remote(path)} "${local}"`], local))[0]);
      if ((await stat(local)).size > NETWORK_SHARE_MAX_FILE_BYTES)
        throw new NetworkShareError('too_large');
      const content = await readFile(local);
      return { content, version: contentVersion(content) };
    });
  }

  /** Downloads into a server-owned staging file without buffering its contents. */
  async download(
    target: SmbTarget,
    path: string,
    local: string,
    signal?: AbortSignal,
    reserve?: (size: number) => Promise<void>,
  ): Promise<number> {
    return this.batches(async (run) => {
      const info = parseInfo(
        succeeded(
          (await run(target, [`allinfo ${remote(path)}`], undefined, undefined, signal))[0],
        ),
      );
      if (info.kind !== 'file') throw new NetworkShareError('not_a_file');
      if (!Number.isSafeInteger(info.size)) throw new NetworkShareError('failed');
      await reserve?.(info.size);
      succeeded(
        (
          await run(
            target,
            [`get ${remote(path)} "${local}"`],
            local,
            Math.max(info.size + 1, 4096),
            signal,
            true,
            true,
          )
        )[0],
      );
      const { size } = await stat(local);
      if (size !== info.size)
        throw new NetworkShareError(
          'conflict',
          undefined,
          'The file changed on the share during the download; try again once it is complete.',
        );
      return size;
    });
  }

  async upload(
    target: SmbTarget,
    path: string,
    local: string,
    size: number,
    authorizePublication: () => Promise<void>,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.batches(async (run) => {
      const temporary = sibling(path, 'tmp');
      try {
        succeeded(
          (
            await run(
              target,
              [`put ${quotedLocal(local)} ${remote(temporary)}`],
              undefined,
              undefined,
              signal,
              false,
              true,
            )
          )[0],
        );
        const staged = await expectKind(run, target, temporary, 'file');
        if (staged.size !== size) throw new NetworkShareError('conflict');
        await authorizePublication();
        signal?.throwIfAborted();
        const published = await run(target, [`rename ${remote(temporary)} ${remote(path)}`]).catch(
          () => {
            throw new NetworkShareError(
              'interrupted',
              undefined,
              'The NAS connection was interrupted while publishing the upload. Check the destination before retrying.',
            );
          },
        );
        succeeded(published[0]);
      } finally {
        await run(target, [`del ${remote(temporary)}`]).catch(() => undefined);
      }
    });
  }

  /**
   * Creates a file that must not exist yet. The content lands under a temporary
   * name first; the rename that publishes it fails if the name is taken, so an
   * existing file is never replaced. A failed run removes the temporary file.
   */
  async create(target: SmbTarget, path: string, content: Buffer): Promise<NetworkShareFileInfo> {
    if (content.byteLength > NETWORK_SHARE_MAX_FILE_BYTES) throw new NetworkShareError('too_large');
    return this.batches(async (run, dir) => {
      const local = join(dir, 'upload');
      await writeFile(local, content, { mode: 0o600 });
      const temporary = sibling(path, 'tmp');
      // Publish only a complete upload: smbclient carries on after a failed
      // command, so a partial `put` must not reach the rename in one batch.
      const discard = () => run(target, [`del ${remote(temporary)}`]).catch(() => undefined);
      try {
        const [upload] = await run(target, [`put ${quotedLocal(local)} ${remote(temporary)}`]);
        const uploadError = statusOf(upload);
        if (uploadError) throw uploadError;
        const [publish] = await run(target, [`rename ${remote(temporary)} ${remote(path)}`]);
        const publishError = statusOf(publish);
        if (publishError) throw publishError;
      } catch (error) {
        await discard();
        throw error;
      }
      return { kind: 'file', size: content.byteLength, version: contentVersion(content) };
    });
  }

  /**
   * Replaces a file whose content is still the one with `expectedVersion`.
   *
   * 1. Upload the new content under a temporary name and move the current file
   *    aside under a second hidden name. Moving is atomic, so whatever another
   *    writer saved before that moment is what was moved.
   * 2. Download the moved file and compare its bytes with the expected version.
   * 3. Only on a match publish the new content; the rename fails rather than
   *    replace a file someone created in the meantime. Otherwise put the moved
   *    file back.
   *
   * Every failure, including a dropped connection, tries to put the original
   * back. If that is impossible because a new file now holds the name, the
   * original stays under its hidden `.old` name and the error says so.
   */
  async update(
    target: SmbTarget,
    path: string,
    content: Buffer,
    expectedVersion: string,
  ): Promise<NetworkShareFileInfo> {
    if (content.byteLength > NETWORK_SHARE_MAX_FILE_BYTES) throw new NetworkShareError('too_large');
    return this.batches(async (run, dir) => {
      const current = parseInfo(succeeded((await run(target, [`allinfo ${remote(path)}`]))[0]));
      if (current.kind !== 'file') throw new NetworkShareError('not_a_file');
      // The original is downloaded for the comparison; keep that bounded too.
      if (current.size > NETWORK_SHARE_MAX_FILE_BYTES) throw new NetworkShareError('too_large');
      const local = join(dir, 'upload');
      await writeFile(local, content, { mode: 0o600 });
      const temporary = sibling(path, 'tmp');
      const previous = sibling(path, 'old');
      const recover = asideRecovery(run, target, path, previous, temporary);
      // Upload first and check it: a write that cannot land must not move the
      // original aside (smbclient carries on after a failed command).
      try {
        const [upload] = await run(target, [`put ${quotedLocal(local)} ${remote(temporary)}`]);
        const uploadError = statusOf(upload);
        if (uploadError) throw uploadError;
      } catch (error) {
        await run(target, [`del ${remote(temporary)}`]).catch(() => undefined);
        throw error;
      }
      await moveAsideMatching(run, target, dir, path, previous, expectedVersion, recover);
      let published: string[];
      try {
        published = await run(target, [`rename ${remote(temporary)} ${remote(path)}`]);
      } catch (error) {
        return recover(error, true);
      }
      const publishError = statusOf(published[0]);
      if (publishError?.code === 'already_exists') {
        // Someone created the file while it was moved aside: theirs stays, and
        // the original stays hidden next to it rather than being lost.
        await run(target, [`del ${remote(temporary)}`]).catch(() => undefined);
        throw new NetworkShareError('restore_failed');
      }
      if (publishError) return recover(publishError, true);
      await run(target, [`del ${remote(previous)}`]).catch(() => undefined);
      return { kind: 'file', size: content.byteLength, version: contentVersion(content) };
    });
  }

  /** Creates a folder; fails if the name is taken. */
  async createFolder(target: SmbTarget, path: string): Promise<void> {
    await this.batches(async (run) => {
      succeeded((await run(target, [`mkdir ${remote(path)}`]))[0]);
    });
  }

  /**
   * Renames or moves a file or folder within the share. `kind` is what the
   * approval named; the item is checked to be of that kind just before the
   * rename, in a separate step. SMB refuses a target name that exists, so
   * nothing is replaced.
   */
  async rename(
    target: SmbTarget,
    kind: 'file' | 'folder',
    from: string,
    to: string,
  ): Promise<void> {
    await this.batches(async (run) => {
      await expectKind(run, target, from, kind);
      succeeded((await run(target, [`rename ${remote(from)} ${remote(to)}`]))[0]);
    });
  }

  async stat(target: SmbTarget, path: string): Promise<NetworkShareFileInfo> {
    return this.batches(async (run) => {
      const { kind, size, version } = await itemMetadata(run, target, path);
      return { kind, size, version };
    });
  }

  private requireRecursiveDelete(target: SmbTarget): void {
    if (!this.options.lockedDelete && target.port !== null && target.port !== 445)
      throw new NetworkShareError('failed', undefined, 'Recursive deletion requires SMB port 445.');
    requireNoLinkTraversal(
      target,
      this.options.env?.VERITY_SMB_NO_LINK_SHARES ?? process.env.VERITY_SMB_NO_LINK_SHARES,
    );
  }

  async inspectDeleteTree(
    target: SmbTarget,
    path: string,
    signal?: AbortSignal,
  ): Promise<DeleteInventory> {
    this.requireRecursiveDelete(target);
    return this.batches(
      async (run, dir) =>
        (await deleteInventory(scopedSmbRun(run, signal), target, path, dir)).summary,
    );
  }

  async deleteTree(
    target: SmbTarget,
    path: string,
    digest: string,
    signal?: AbortSignal,
    authorize?: () => Promise<void>,
  ): Promise<void> {
    this.requireRecursiveDelete(target);
    await this.batches(async (run, dir) => {
      const scoped = scopedSmbRun(run, signal);
      const guard = async () => {
        signal?.throwIfAborted();
        await authorize?.();
        signal?.throwIfAborted();
      };
      const conflict = new NetworkShareError(
        'conflict',
        undefined,
        'The folder changed since approval. Ask again.',
      );
      if ((await deleteInventory(scoped, target, path, dir)).summary.digest !== digest)
        throw conflict;
      const previous = sibling(path, 'old');
      const recover = asideRecovery(run, target, path, previous);
      let removed = 0;
      let deleting = false;
      let moved = false;
      try {
        await guard();
        moved = true;
        const renameError = statusOf(
          (await run(target, [`rename ${remote(path)} ${remote(previous)}`]))[0],
        );
        if (renameError) {
          moved = false;
          throw renameError;
        }
        const inventory = await deleteInventory(scoped, target, previous, dir, path);
        if (inventory.summary.digest !== digest) throw conflict;
        for (const entry of inventory.entries.reverse()) {
          const item = entry.name ? `${previous}/${entry.name}` : previous;
          const unchanged = async () => {
            const current = await itemMetadata(scoped, target, item);
            // Deleting children changes the parent folder's last write timestamp.
            if (
              current.kind !== entry.kind ||
              (entry.kind === 'file'
                ? current.version !== entry.version
                : current.created !== entry.created)
            )
              throw conflict;
          };
          await unchanged();
          await guard();
          deleting = true;
          // Files are bound by content under the lock; folders by identity,
          // checked again while the lock keeps the path on that folder.
          await (this.options.lockedDelete ?? lockedSmbDelete)(
            target,
            item,
            entry.kind === 'file' ? entry.size : 0,
            entry.kind === 'file' ? entry.digest : null,
            entry.kind === 'file'
              ? guard
              : async () => {
                  await unchanged();
                  await guard();
                },
            signal,
          );
          removed++;
        }
      } catch (error) {
        const cause = deleting
          ? new NetworkShareError(
              'failed',
              undefined,
              `Recursive deletion stopped after confirming ${removed} removals. Check the folder for remaining items before asking again.`,
            )
          : error;
        if (!moved) throw cause;
        try {
          return await recover(cause, true);
        } catch (recoveryError) {
          if (recoveryError === cause) throw cause;
          throw new NetworkShareError(
            'interrupted',
            undefined,
            `Recursive deletion confirmed ${removed} removals. Remaining items may be under ${JSON.stringify(previous)}. Check the original and staged paths before retrying.`,
          );
        }
      }
    });
  }

  async inspectDeleteFile(
    target: SmbTarget,
    path: string,
    version: string,
    signal?: AbortSignal,
  ): Promise<ApprovedSmbFile> {
    this.requireRecursiveDelete(target);
    return this.batches(async (run, dir) => {
      const scoped = scopedSmbRun(run, signal);
      const info = await itemMetadata(scoped, target, path);
      if (info.kind !== 'file' || info.version !== version) throw new NetworkShareError('conflict');
      if (info.size > MAX_VERIFIED_DELETE_BYTES) throw tooLargeToVerify();
      return { digest: await remoteDigest(scoped, target, path, dir, info.size), size: info.size };
    });
  }

  async deleteVerifiedFile(
    target: SmbTarget,
    path: string,
    approved: ApprovedSmbFile,
    authorize: () => Promise<void>,
    signal?: AbortSignal,
  ): Promise<void> {
    this.requireRecursiveDelete(target);
    try {
      await (this.options.lockedDelete ?? lockedSmbDelete)(
        target,
        path,
        approved.size,
        approved.digest,
        authorize,
        signal,
      );
    } catch (error) {
      if (signal?.aborted || !(error instanceof Error) || error instanceof NetworkShareError)
        throw error;
      throw new NetworkShareError(
        error.message === LOCKED_DELETE_CONFLICT ? 'conflict' : 'failed',
        undefined,
        error.message,
      );
    }
  }

  /**
   * Deletes the file only if its version still matches. Check the version
   * after moving the file aside so an intervening replacement can be restored.
   */
  async deleteFile(target: SmbTarget, path: string, expectedVersion: string): Promise<void> {
    await this.batches(async (run, dir) => {
      if (isNetworkShareMetadataVersion(expectedVersion)) throw new NetworkShareError('conflict');
      const current = await expectKind(run, target, path, 'file');
      if (current.size > NETWORK_SHARE_MAX_FILE_BYTES) throw new NetworkShareError('too_large');
      const previous = sibling(path, 'old');
      const recover = asideRecovery(run, target, path, previous);
      await moveAsideMatching(run, target, dir, path, previous, expectedVersion, recover);
      let removed: string[];
      try {
        removed = await run(target, [`del ${remote(previous)}`]);
      } catch (error) {
        // The connection may have dropped after the delete took effect. Ask
        // whether the hidden copy is still there before putting it back, or the
        // restore would find nothing and report a delete that happened as failed.
        const left = await run(target, [`allinfo ${remote(previous)}`]).catch(() => undefined);
        if (left === undefined) throw new NetworkShareError('interrupted');
        const status = statusOf(left[0]);
        if (status?.code === 'not_found') return;
        // Any other answer leaves open whether the copy is still there.
        if (status !== undefined) throw new NetworkShareError('interrupted');
        return recover(error, true);
      }
      const removeError = statusOf(removed[0]);
      if (removeError) return recover(removeError, true);
    });
  }

  /** Deletes an empty folder; SMB refuses one with contents. */
  async deleteFolder(target: SmbTarget, path: string): Promise<void> {
    await this.batches(async (run) => {
      await expectKind(run, target, path, 'folder');
      succeeded((await run(target, [`rmdir ${remote(path)}`]))[0]);
    });
  }
}

/** Looks `path` up and refuses anything but `kind`. */
async function expectKind(
  run: Run,
  target: SmbTarget,
  path: string,
  kind: 'file' | 'folder',
): Promise<{ kind: 'folder' | 'file'; size: number }> {
  const info = parseInfo(succeeded((await run(target, [`allinfo ${remote(path)}`]))[0]));
  if (info.kind !== kind)
    throw new NetworkShareError(kind === 'file' ? 'not_a_file' : 'not_a_folder');
  return info;
}

/** A file's version: a digest of its exact bytes, so any change shows. */
export function contentVersion(content: Buffer): string {
  return createHash('sha256').update(content).digest('base64url').slice(0, 32);
}

/**
 * A hidden name next to `path` for a temporary upload or the replaced or
 * deleted original. It keeps the file's own name, so the copy can be told
 * apart in a folder listing or a NAS recycle bin.
 */
function sibling(path: string, kind: 'tmp' | 'old'): string {
  const segments = path.split('/');
  // NAS file systems limit names to 255 UTF-8 bytes; the prefix, random part
  // and kind take 49. Cut whole characters, never half of one.
  let name = '';
  let bytes = 0;
  for (const character of segments.at(-1) ?? '') {
    bytes += Buffer.byteLength(character);
    if (bytes > 200) break;
    name += character;
  }
  return [...segments.slice(0, -1), `.verity-${randomUUID()}.${name}.${kind}`].join('/');
}

/** What the routes and agent tools need from an SMB client; tests substitute a fake. */
export type NetworkShareClient = Pick<
  SmbClient,
  | 'test'
  | 'list'
  | 'info'
  | 'read'
  | 'create'
  | 'update'
  | 'createFolder'
  | 'rename'
  | 'deleteFile'
  | 'deleteFolder'
> &
  Partial<
    Pick<
      SmbClient,
      | 'download'
      | 'upload'
      | 'stat'
      | 'inspectDeleteTree'
      | 'deleteTree'
      | 'inspectDeleteFile'
      | 'deleteVerifiedFile'
    >
  >;
