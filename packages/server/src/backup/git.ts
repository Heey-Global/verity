import { preservedCopies } from './preserved.js';
import { backupCommand, backupWork } from './priority.js';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import {
  chmod,
  lstat,
  link,
  mkdir,
  mkdtemp,
  open,
  rm,
  writeFile,
  type FileHandle,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { captureTree } from './filesystem.js';
import { validateBackupPath } from './format.js';
import { BackupFileChangedError } from './capture-errors.js';

export type GitCheckReason =
  'timeout' | 'signal' | 'missing' | 'not-executable' | 'connectivity' | 'process' | 'ok';
export interface FrozenGit {
  stagedBytes?: bigint;
  /** File contents alone: what deleting the files of the copy is certain to free. */
  contentBytes?: bigint;
  omitted?: { path: string; size: bigint; proof: string }[];
  check?: { reason: GitCheckReason; outputTruncated: boolean };
  directory: string;
  git: string;
  userFiles: string;
  status: 'validated' | 'not-validated' | 'alternates-dropped' | 'unstable';
  findings: string[];
  /** Original pointer contents are encrypted metadata, never used as Git configuration. */
  pointers: { path: string; target: string }[];
}

/** Walk from the trusted project root; neither a project nor a Git ancestor may be a link. */
export async function openBackupPath(
  root: string,
  path: string,
  directory: boolean,
): Promise<FileHandle> {
  validateBackupPath(path);
  const checkedOpen = async (path: string, directory: boolean): Promise<FileHandle> => {
    const before = await lstat(path, { bigint: true });
    if (directory ? !before.isDirectory() : !before.isFile())
      throw new Error('Backup path has an unsafe type');
    const file = await open(
      path,
      constants.O_RDONLY |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK |
        (directory ? constants.O_DIRECTORY : 0),
    );
    try {
      const after = await file.stat({ bigint: true });
      if (before.ino !== after.ino || before.dev !== after.dev || before.mode !== after.mode)
        throw new Error('Backup path changed while opening');
      return file;
    } catch (error) {
      await file.close();
      throw error;
    }
  };
  let parent = await checkedOpen(root, true);
  try {
    const parts = path.split('/');
    for (const [index, part] of parts.entries()) {
      const child = await checkedOpen(
        `/proc/self/fd/${parent.fd}/${part}`,
        index < parts.length - 1 || directory,
      );
      await parent.close();
      parent = child;
    }
    return parent;
  } catch (error) {
    await parent.close();
    throw error;
  }
}

/** Deliberately small parser: never ask Git to interpret the original configuration. */
export function sanitizedGitConfig(input: string): string | undefined {
  let section = '';
  const values = new Map<string, string>();
  for (const raw of input.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[')) {
      const match = /^\[([a-zA-Z]+)(?:\s+"[^"]*")?\]\s*(?:[#;].*)?$/.exec(line);
      if (!match) return undefined;
      section = match[1]!.toLowerCase();
      continue;
    }
    const match = /^([a-zA-Z][a-zA-Z0-9-]*)\s*(?:=\s*(.*))?$/.exec(line);
    if (!match) return undefined;
    const key = `${section}.${match[1]!.toLowerCase()}`;
    if (
      section === 'extensions' &&
      !['extensions.objectformat', 'extensions.worktreeconfig'].includes(key)
    )
      return undefined;
    if (
      ![
        'core.repositoryformatversion',
        'core.bare',
        'extensions.objectformat',
        'extensions.worktreeconfig',
      ].includes(key)
    )
      continue;
    const value = (match[2] ?? 'true').trim().toLowerCase();
    if (
      (key === 'core.repositoryformatversion' && !/^[01]$/.test(value)) ||
      (key === 'extensions.objectformat' && !/^(sha1|sha256)$/.test(value)) ||
      (['core.bare', 'extensions.worktreeconfig'].includes(key) && !/^(true|false)$/.test(value))
    )
      return undefined;
    values.set(key, value);
  }
  const output: string[] = [];
  for (const group of ['core', 'extensions']) {
    output.push(`[${group}]`);
    for (const [key, value] of values)
      if (key.startsWith(group + '.')) output.push(`\t${key.slice(group.length + 1)} = ${value}`);
  }
  return output.join('\n') + '\n';
}

/** Fixed executable, command allowlist, clean environment, bounded runtime and output. */
export async function runBackupGit(
  git: string,
  privateRoot: string,
  command: 'fsck' | 'repair',
  workTree?: string,
  worktrees: readonly string[] = [],
  signal?: AbortSignal,
  report?: (reason: GitCheckReason, outputTruncated: boolean) => void,
): Promise<boolean> {
  signal?.throwIfAborted();
  const hooks = join(privateRoot, 'empty-hooks');
  const work = workTree ?? join(privateRoot, 'empty-worktree');
  await mkdir(hooks, { recursive: true, mode: 0o700 });
  await mkdir(work, { recursive: true, mode: 0o700 });
  const settings = [
    `safe.directory=${git}`,
    `core.hooksPath=${hooks}`,
    'core.fsmonitor=false',
    'core.sshCommand=/bin/false',
    'credential.helper=',
    'core.askPass=/bin/false',
    'core.alternateRefsCommand=',
    'protocol.allow=never',
    'gc.auto=0',
    'maintenance.auto=false',
    'core.commitGraph=false',
    'core.multiPackIndex=false',
    'pack.useBitmaps=false',
  ];
  return new Promise<boolean>((done) => {
    const [commandPath, commandArgs] = backupCommand('/usr/bin/git', [
      ...settings.flatMap((setting) => ['-c', setting]),
      ...(command === 'fsck'
        ? ['fsck', '--connectivity-only']
        : ['worktree', 'repair', '--', ...worktrees]),
    ]);
    const child = spawn(commandPath, commandArgs, {
      // Git repair resolves the main worktree from cwd even with GIT_WORK_TREE set.
      // Restore callers provide the validated private staging worktree here.
      cwd: command === 'repair' ? work : privateRoot,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: privateRoot,
        LANG: 'C',
        GIT_DIR: git,
        GIT_WORK_TREE: work,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
        GIT_PAGER: 'cat',
        GIT_NO_REPLACE_OBJECTS: '1',
        GIT_OPTIONAL_LOCKS: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const abort = () => child.kill('SIGKILL');
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    // Drain both streams without retaining repository-controlled text. A verbose
    // fsck (e.g. dangling commits) is successful if Git exits successfully.
    const limit = 1024 * 1024;
    let output = 0;
    const drain = (bytes: Buffer) => {
      output = Math.min(limit + 1, output + bytes.length);
    };
    child.stdout.on('data', drain);
    child.stderr.on('data', drain);
    let failure: GitCheckReason | undefined;
    // The caller's signal enforces the earlier capture, restore or probe deadline.
    const timeout = setTimeout(() => {
      failure = 'timeout';
      child.kill('SIGKILL');
    }, 300_000);
    child.on('error', (error: NodeJS.ErrnoException) => {
      failure ??=
        error.code === 'ENOENT'
          ? 'missing'
          : error.code === 'EACCES'
            ? 'not-executable'
            : 'process';
    });
    // Even after a failed spawn or kill, wait for stdio to close before cleanup.
    child.on('close', (code) => {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      if (signal?.aborted) return done(false);
      const reason = failure ?? gitExit(code);
      report?.(reason, output > limit);
      done(reason === 'ok');
    });
  });
}

function gitExit(code: number | null): GitCheckReason {
  switch (code) {
    case 0:
      return 'ok';
    case null:
      return 'signal';
    case 126:
      return 'not-executable';
    case 127:
      return 'missing';
    default:
      // fsck returns a bitmask of object, reachability, pack and reference errors.
      return code > 0 && code < 64 ? 'connectivity' : 'process';
  }
}

const userContent = (path: string): boolean =>
  path.split('/').includes('hooks') ||
  /(^|\/)config(?:\.worktree)?$/.test(path) ||
  /(^|\/)objects\/info\/alternates$/.test(path);
const pointer = (path: string): boolean => /(^|\/)(gitdir|commondir)$/.test(path);
const maximumControlFile = 1024 * 1024;

// Tag failures only while reading the source, never while writing staging.
export class GitSourceError extends Error {
  constructor(readonly original: unknown) {
    super('Cannot read Git source');
  }
}
async function* gitSource<T>(source: AsyncIterable<T>, compact: boolean) {
  try {
    yield* source;
  } catch (error) {
    if (!compact) throw error;
    throw new GitSourceError(error);
  }
}

/** Call while holding the lifecycle barrier. Staging is outside every sandbox mount. */
export async function freezeGitDirectory(
  projectRoot: string,
  gitPath: string,
  stagingParent: string,
  allowedPaths?: readonly string[],
  signal?: AbortSignal,
  compact = false,
  charge?: (bytes: number) => Promise<void> | undefined,
  allowOmission = true,
): Promise<FrozenGit> {
  if (charge) await charge(5 * 4096);
  const directory = await mkdtemp(join(stagingParent, 'git-'));
  let source: FileHandle | undefined;
  const result: FrozenGit = {
    ...(compact ? { stagedBytes: 0n, contentBytes: 0n } : {}),
    directory,
    git: join(directory, 'git'),
    userFiles: join(directory, 'user-files'),
    status: 'validated',
    findings: [],
    pointers: [],
  };
  let changed = false;
  try {
    await chmod(directory, 0o700);
    await mkdir(result.userFiles, { mode: 0o700 });
    await mkdir(result.git, { mode: 0o700 });
    try {
      source = await openBackupPath(projectRoot, gitPath, true);
    } catch (error) {
      if (!compact) throw error;
      throw new GitSourceError(error);
    }
    for await (const entry of gitSource(
      captureTree(`/proc/self/fd/${source.fd}/.`, {
        prefix: 'git',
        ...(compact ? { gitHardlinks: 'freeze' as const } : {}),
        ...(allowOmission && compact && signal && gitPath.endsWith('/.git')
          ? {
              preserved: preservedCopies(source, signal, (path, size, proof) => {
                (result.omitted ??= []).push({ path: gitPath + '/' + path, size, proof });
              }),
            }
          : {}),
        compactRestore: compact,
        signal,
        excludeRegenerable: false,
        requireStableIdentity: true,
        onExcluded: () => {
          result.findings.push('control-socket');
          result.status = 'not-validated';
        },
      }),
      compact,
    )) {
      if (charge) await charge(4096);
      if (compact) result.stagedBytes = (result.stagedBytes ?? 0n) + 4096n;
      const path = entry.path.slice(4);
      if (entry.kind === 'symlink') {
        result.findings.push(`symlink:${path}`);
        result.status = 'not-validated';
        continue;
      }
      if (/^objects\/pack\/[^/]+\.bitmap$/.test(path)) continue;
      const relocated = path && userContent(path);
      const destination = path ? join(relocated ? result.userFiles : result.git, path) : result.git;
      if (entry.kind === 'directory') {
        await mkdir(destination, { recursive: true, mode: 0o700 });
        continue;
      }
      await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
      if (entry.stagedFrom) {
        try {
          await link(join(result.git, entry.stagedFrom), destination);
          continue;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (!code || !['EMLINK', 'EXDEV', 'EPERM', 'EOPNOTSUPP', 'ENOSYS'].includes(code))
            throw error;
          // Unsupported staging filesystem or link limit. Charge a full copy.
        }
      }
      const file = await open(destination, 'wx', 0o600);
      try {
        for await (const chunk of gitSource(
          typeof entry.source === 'function' ? entry.source(2) : entry.source,
          compact,
        )) {
          if (charge) await charge(chunk.byteLength);
          if (compact) {
            result.stagedBytes = (result.stagedBytes ?? 0n) + BigInt(chunk.byteLength);
            result.contentBytes = (result.contentBytes ?? 0n) + BigInt(chunk.byteLength);
          }
          const work = backupWork();
          if (work) await work.call('file', chunk, { fd: file.fd });
          else await file.writeFile(chunk);
        }
        await file.chmod(entry.mode);
      } finally {
        await file.close();
      }
      changed ||= entry.unstable?.() ?? false;
      if (/(^|\/)objects\/info\/alternates$/.test(path)) {
        if (result.status === 'validated') result.status = 'alternates-dropped';
        result.findings.push('alternates-dropped');
      }
      if (/(^|\/)config$/.test(path)) {
        const control = await open(destination, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          if ((await control.stat()).size > maximumControlFile) {
            result.status = 'not-validated';
            result.findings.push('config-size');
            continue;
          }
          const sanitized = sanitizedGitConfig(await control.readFile('utf8'));
          if (sanitized === undefined) {
            result.status = 'not-validated';
            result.findings.push('unsupported-config');
          } else await writeFile(join(result.git, path), sanitized, { mode: 0o600 });
        } finally {
          await control.close();
        }
      }
      if (pointer(path)) {
        let writing = false;
        const control = await open(destination, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          if ((await control.stat()).size > 4096) throw new Error('Oversized Git pointer');
          const target = (await control.readFile('utf8')).trim();
          if (!compact) result.pointers.push({ path, target });
          const absolute = resolve(projectRoot, gitPath, dirname(path), target);
          const local = relative(projectRoot, absolute);
          if (
            !target ||
            target.includes('\0') ||
            local === '..' ||
            local.startsWith('..' + sep) ||
            isAbsolute(local)
          )
            throw new Error('Git pointer outside project');
          if (
            allowedPaths &&
            !allowedPaths.some((allowed) => local === allowed || local.startsWith(allowed + '/'))
          )
            throw new Error('Git pointer outside project paths');
          const pinned = await openBackupPath(projectRoot, local, path.endsWith('commondir'));
          await pinned.close();

          const withinGit = relative(resolve(projectRoot, gitPath), absolute);
          if (
            path.endsWith('commondir') &&
            withinGit !== '..' &&
            !withinGit.startsWith('..' + sep) &&
            !isAbsolute(withinGit)
          ) {
            writing = true;
            await writeFile(
              destination,
              relative(dirname(destination), join(result.git, withinGit)) + '\n',
            );
          } else if (path.endsWith('gitdir')) {
            writing = true;
            // Worktree registration points to an empty private placeholder, never the live worktree.
            const placeholder = join(
              directory,
              'worktrees',
              String(result.pointers.length + (compact ? 1 : 0)),
            );
            await mkdir(placeholder, { recursive: true, mode: 0o700 });
            await writeFile(join(placeholder, '.git'), `gitdir: ${dirname(destination)}\n`);
            await writeFile(destination, join(placeholder, '.git') + '\n');
          } else throw new Error('Git common directory outside frozen repository');
          if (compact) result.pointers.push({ path, target });
        } catch (error) {
          if (compact && writing) throw error;
          result.status = 'not-validated';
          result.findings.push(`unsafe-pointer:${path}`);
        } finally {
          await control.close();
        }
      }
    }
    // Enumeration can stage the inventory on either side of the comparison.
    // Prove the bytes against the private copy before committing an omission.
    // If the inventory moved, was sanitized, or differs, repeat without skips.
    if (result.omitted && signal) {
      const staged = await openBackupPath(directory, 'git', true);
      let matched = true;
      try {
        for (const entry of result.omitted) {
          const verify = preservedCopies(staged, signal, () => {}, entry.proof);
          const copy = await openBackupPath(projectRoot, entry.path, true).catch(() => {
            signal.throwIfAborted();
            return undefined;
          });
          if (!copy) {
            matched = false;
            break;
          }
          try {
            matched = await verify(entry.path.slice(gitPath.length + 1), copy);
          } finally {
            await copy.close();
          }
          if (!matched) break;
        }
      } finally {
        await staged.close();
      }
      if (!matched) {
        await rm(directory, { recursive: true, force: true });
        return await freezeGitDirectory(
          projectRoot,
          gitPath,
          stagingParent,
          allowedPaths,
          signal,
          compact,
          charge,
          false,
        );
      }
    }
    if (changed) {
      result.status = 'unstable';
      result.findings.push('changed-during-freeze');
    }
    if (
      (result.status === 'validated' || result.status === 'alternates-dropped') &&
      !(await runBackupGit(
        result.git,
        directory,
        'fsck',
        undefined,
        [],
        signal,
        (reason, outputTruncated) => {
          result.check = { reason, outputTruncated };
        },
      ))
    ) {
      signal?.throwIfAborted();
      result.status =
        compact || result.status === 'alternates-dropped' ? 'not-validated' : 'unstable';
      result.findings.push(result.check?.reason ?? 'process');
    }
    return result;
  } catch (error) {
    const original = error instanceof GitSourceError ? error.original : error;
    if (
      (!compact || error instanceof GitSourceError) &&
      (original instanceof BackupFileChangedError ||
        (original as NodeJS.ErrnoException)?.code === 'ENOENT')
    ) {
      result.status = 'unstable';
      result.findings.push('changed-during-freeze');
      return result;
    }
    await rm(directory, { recursive: true, force: true });
    throw error;
  } finally {
    await source?.close();
  }
}

/** Re-freeze under the same lifecycle authority, never run Git against a live source. */
export async function captureFrozenGit(
  projectRoot: string,
  gitPath: string,
  stagingParent: string,
  underBarrier: <T>(action: () => Promise<T>) => Promise<T>,
): Promise<FrozenGit> {
  for (let attempt = 0; ; attempt++) {
    const frozen = await underBarrier(() =>
      freezeGitDirectory(projectRoot, gitPath, stagingParent),
    );
    if (frozen.status !== 'unstable' || attempt === 2) return frozen;
    await rm(frozen.directory, { recursive: true, force: true });
  }
}
