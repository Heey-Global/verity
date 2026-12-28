import { checkRemovalLock } from './worktree-removal.js';
import { serializePurgeList } from './checkout-purge.js';
import { retireVerified, verifiedFiles } from './checkout-retirement.js';
import { matchesBacklink, matchesPointer } from './checkout-paths.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdtemp, opendir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename, dirname, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { openBackupPath } from './backup/git.js';
import { regenerableOutput, sampleUsage } from './session-storage-usage.js';
import type { SessionStorageReport } from './session-storage.js';

export type Candidate = { root: string; path: string; project: string; id: string };
export type RemoteHead = ((project: string, branch: string) => Promise<string | undefined>) & {
  /** Whether a commit outlives its branch, through the default branch or a merged pull request. */
  published?: (project: string, sha: string) => Promise<boolean>;
};
export function changes(status: string) {
  const counts = { staged: 0, unstaged: 0, untracked: 0, ignored: 0 };
  for (const item of status.split('\0')) {
    if (!item) continue;
    if (item.startsWith('?? ')) counts.untracked++;
    else if (item.startsWith('!! ')) counts.ignored++;
    else {
      if (!/^[ MADTUC][ MADTUC] /.test(item)) throw new Error('Unsupported status');
      if (item[0] !== ' ') counts.staged++;
      if (item[1] !== ' ') counts.unstaged++;
    }
  }
  return counts;
}
async function bounded(root: string, path: string, limit = 4096) {
  const f = await openBackupPath(root, relative(root, path), false);
  try {
    const size = (await f.stat()).size;
    if (size > limit) throw new Error('Metadata limit');
    const buf = Buffer.alloc(size + 1);
    if ((await f.read(buf)).bytesRead !== size) throw new Error('Metadata changed');
    return buf.subarray(0, size);
  } finally {
    await f.close();
  }
}
async function absent(path: string) {
  return lstat(path).then(
    () => false,
    (e: NodeJS.ErrnoException) => e.code === 'ENOENT',
  );
}
async function assertIdle(admin: string) {
  // Not AUTO_MERGE: Git leaves it behind after a finished rebase. While a merge
  // is unresolved, one of these exists or the index shows the conflict.
  for (const marker of [
    'MERGE_HEAD',
    'MERGE_AUTOSTASH',
    'REBASE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'BISECT_START',
    'rebase-apply',
    'rebase-merge',
    'sequencer',
    'index.lock',
    'HEAD.lock',
  ]) {
    if (!(await absent(join(admin, marker)))) throw new Error('Git operation in progress');
  }
}

// Stashes belong to the clone, but each one names the branch it was taken from.
async function assertNoStash(root: string, common: string, branch: string | undefined) {
  if (await absent(join(common, 'logs', 'refs', 'stash'))) return;
  const log = await bounded(root, join(common, 'logs', 'refs', 'stash'), 1024 * 1024);
  const source = (branch ?? '(no branch)') + ':';
  for (const line of log.toString().split('\n')) {
    const message = line.slice(line.indexOf('\t') + 1);
    if (message.startsWith('WIP on ' + source) || message.startsWith('On ' + source))
      throw new Error('Stash present');
  }
}

// Written by Verity's own push gate; `agent-seed/hooks/pre-push` recreates them.
const PUSH_MARKERS = new Set([
  '.last-code-review-sha',
  '.last-code-review-run',
  '.last-server-review',
  '.local-checks-skip',
]);

/**
 * Entries that hold no work although no build recreates them: a link to another
 * checkout's packages, and the push markers. They are never deleted. A sandbox
 * ignores them through its own Git configuration, which is not read here, so
 * they can show up as untracked too.
 */
async function insignificant(root: string, name: string): Promise<boolean> {
  const path = join(root, name);
  if (basename(name) === 'node_modules' && !name.endsWith('/'))
    return (await lstat(path)).isSymbolicLink();
  if (dirname(name) === '.agents') return PUSH_MARKERS.has(basename(name));
  if (name !== '.agents/' || !(await lstat(path)).isDirectory()) return false;
  for await (const entry of await opendir(path))
    if (!entry.isFile() || !PUSH_MARKERS.has(entry.name)) return false;
  return true;
}

/**
 * Look through folders that are deleted without reading their files. A clone or
 * worktree inside one holds work of its own and is refused.
 *
 * @returns when anything in them last changed.
 */
export async function inspectRegenerable(
  paths: Iterable<string>,
  signal: AbortSignal,
): Promise<number> {
  // Build output can be large. The caller's time limit is what usually ends this.
  let remaining = 1_000_000;
  let changedAt = 0;
  const pending = [...paths];
  for (let path = pending.pop(); path !== undefined; path = pending.pop()) {
    const folder = await lstat(path);
    changedAt = Math.max(changedAt, folder.mtimeMs, folder.ctimeMs);
    if (!folder.isDirectory()) continue;
    // Packages come without their history, and an install replaces them whole.
    // Tools keep caches next to them, in folders that start with a dot.
    const packages =
      basename(path) === 'node_modules' ||
      (basename(path).startsWith('@') && basename(dirname(path)) === 'node_modules');
    for await (const entry of await opendir(path)) {
      signal.throwIfAborted();
      if (--remaining < 0) throw new Error('Directory budget');
      if (entry.name === '.git') throw new Error('Nested repository');
      const child = join(path, entry.name);
      if (entry.isDirectory()) {
        if (!packages || /^[.@]/.test(entry.name)) {
          pending.push(child);
          continue;
        }
        // Someone may have cloned a package here to work on it.
        if (!(await absent(join(child, '.git')))) throw new Error('Nested repository');
      }
      const stat = await lstat(child);
      changedAt = Math.max(changedAt, stat.mtimeMs, stat.ctimeMs);
    }
  }
  return changedAt;
}

export async function inspectCandidate(c: Candidate, remote: RemoteHead, signal: AbortSignal) {
  const { root, path } = c;
  const stats = await lstat(path, { bigint: true });
  if (
    !stats.isDirectory() ||
    dirname(path) !== join(root, '.verity-sessions') ||
    (await realpath(path)) !== path
  )
    throw new Error('Invalid candidate');
  const admin = checkRemovalLock(root, basename(path));
  const common = join(root, '.git');
  const read = async (p: string) => (await bounded(root, p)).toString().trim();
  const verifyRegistration = async () => {
    if (
      !matchesBacklink(await read(join(admin, 'gitdir')), root, path) ||
      (await read(join(admin, 'commondir'))) !== '../..'
    )
      throw new Error('Registration mismatch');
  };
  if (!matchesPointer(await read(join(path, '.git')), path, admin))
    throw new Error('Registration mismatch');
  await verifyRegistration();
  await assertIdle(admin);
  const head = await read(join(admin, 'HEAD'));
  // An agent's extra worktree often has no branch of its own.
  const detached = /^[a-f0-9]{40}$/.test(head);
  if (
    !detached &&
    (!/^ref: refs\/heads\/[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(head) || head.includes('..'))
  )
    throw new Error('Unsupported branch');
  const branch = detached ? undefined : head.slice('ref: refs/heads/'.length);
  const objects = join(common, 'objects');
  if (
    (await realpath(objects)) !== objects ||
    (await realpath(join(common, 'refs'))) !== join(common, 'refs') ||
    !(await absent(join(objects, 'info', 'alternates')))
  )
    throw new Error('Incomplete object store');
  const scratch = await mkdtemp(join(tmpdir(), 'checkout-review-'));
  try {
    // Never load repository configuration, filters, hooks or the original index for writing.
    const index = await bounded(root, join(admin, 'index'), 8 * 1024 * 1024);
    await writeFile(join(scratch, 'index'), index);
    await writeFile(join(scratch, 'HEAD'), head + '\n');
    await symlink(objects, join(scratch, 'objects'));
    await symlink(join(common, 'refs'), join(scratch, 'refs'));
    if (!(await absent(join(common, 'packed-refs'))))
      await writeFile(
        join(scratch, 'packed-refs'),
        await bounded(root, join(common, 'packed-refs'), 1024 * 1024),
      );
    // A shallow boundary only cuts history off: a commit counts as published when
    // a remote branch reaches it, and then everything below it is published too.
    if (!(await absent(join(common, 'shallow'))))
      await writeFile(
        join(scratch, 'shallow'),
        await bounded(root, join(common, 'shallow'), 1024 * 1024),
      );
    const git = async (...args: string[]) => {
      signal.throwIfAborted();
      return (
        await promisify(execFile)(
          '/usr/bin/git',
          [
            '--no-optional-locks',
            '--no-replace-objects',
            '-c',
            'core.hooksPath=/dev/null',
            '-c',
            'core.fsmonitor=false',
            '-c',
            'protocol.allow=never',
            ...args,
          ],
          {
            cwd: path,
            env: {
              GIT_DIR: scratch,
              GIT_WORK_TREE: path,
              GIT_CONFIG_NOSYSTEM: '1',
              GIT_CONFIG_GLOBAL: '/dev/null',
              GIT_NO_LAZY_FETCH: '1',
              GIT_TERMINAL_PROMPT: '0',
              LC_ALL: 'C',
            },
            signal,
            // Listing 25,000 files takes a few MiB, and a cold cache its time.
            timeout: 10_000,
            maxBuffer: 16 * 1024 * 1024,
          },
        )
      ).stdout;
    };
    const sha = (await git('rev-parse', '--verify', 'HEAD^{commit}')).trim();
    const reflogCommits = async (path: string, steps: boolean) => {
      if (await absent(path)) return new Set<string>();
      const entries = (await bounded(root, path, 1024 * 1024))
        .toString()
        .split('\n')
        .flatMap((line) => {
          const match = /^[a-f0-9]{40} ([a-f0-9]{40}) [^\t]*\t?(.*)$/.exec(line);
          return match ? [{ commit: match[1]!, message: match[2]! }] : [];
        });
      const rebase = (index: number) => !!entries[index]?.message.startsWith('rebase');
      return new Set(
        entries
          // The steps of a rebase lead to its result, which is what counts.
          .filter(
            ({ message }, index) =>
              steps || !rebase(index) || !rebase(index + 1) || message.includes('(finish)'),
          )
          .map(({ commit }) => commit),
      );
    };
    const flags = await git('ls-files', '-v', '--stage', '-z');
    if (flags.split('\0').some((s) => s && !/^H (?:100644|100755|120000) [a-f0-9]+ 0\t/.test(s)))
      throw new Error('Unsupported index');
    const raw = await git(
      'status',
      '--porcelain=v1',
      '--no-renames',
      '--untracked-files=all',
      // Name an ignored folder instead of listing every file in it.
      '--ignored=matching',
      '-z',
    );
    const metadata = '.verity-worktree.json';
    let sidecar: string | undefined;
    if (raw.includes('?? ' + metadata + '\0') || raw.includes('!! ' + metadata + '\0')) {
      const text = (await bounded(root, join(path, metadata))).toString();
      const facts = { adminName: basename(admin), headRef: head.slice(5) };
      const recorded = /"headSha":"([a-f0-9]{40})"/u.exec(text)?.[1];
      if (
        text === JSON.stringify(facts) + '\n' ||
        (recorded &&
          text === JSON.stringify({ ...facts, headSha: recorded }) + '\n' &&
          (recorded === sha ||
            (await git('merge-base', '--is-ancestor', recorded, sha).then(
              () => true,
              () => false,
            ))))
      )
        sidecar = text;
    }
    // What does not count as work. Only the regenerable part of it is ever deleted.
    const regenerable = new Set<string>();
    for (const line of raw.split('\0')) {
      const ignored = line.startsWith('!! ');
      if (!ignored && !line.startsWith('?? ')) continue;
      const name = line.slice(3);
      if ((ignored && regenerableOutput(name)) || (await insignificant(path, name)))
        regenerable.add(name);
    }
    const status = changes(
      raw
        .split('\0')
        .filter((v) => {
          if (sidecar !== undefined && (v === '?? ' + metadata || v === '!! ' + metadata))
            return false;
          return !/^(?:!!|\?\?) /.test(v) || !regenerable.has(v.slice(3));
        })
        .join('\0'),
    );

    const outside = Number((await git('rev-list', '--count', 'HEAD', '--not', '--remotes')).trim());
    if (!Number.isSafeInteger(outside) || outside < 0) throw new Error('Invalid history');
    const dirty = Object.values(status).some((n) => n > 0);
    // Local changes are reported as such, whatever else keeps the checkout.
    if (!dirty) await assertNoStash(root, common, branch);
    // The branch and its reflog stay in the clone. Commits made without a branch,
    // or on one deleted since, may be named only here and go with the registration.
    const visited = await reflogCommits(join(admin, 'logs', 'HEAD'), false);
    if (branch !== undefined)
      for (const commit of await reflogCommits(join(common, 'logs', 'refs', 'heads', branch), true))
        visited.delete(commit);
    if (!dirty && visited.size > 1000) throw new Error('Reflog limit');
    if (!dirty && visited.size) {
      const lost = await git(
        ...['rev-list', '--count', '--ignore-missing', ...visited],
        ...['--not', 'HEAD', '--branches', '--tags', '--remotes'],
      );
      if (lost.trim() !== '0') throw new Error('Unpublished commits');
    }
    signal.throwIfAborted();
    // An unreachable host confirms nothing, and must not outlast the inspection.
    const ask = <T>(work: () => Promise<T>) =>
      new Promise<T | undefined>((resolve) => {
        const abort = () => resolve(undefined);
        signal.addEventListener('abort', abort, { once: true });
        void work()
          .then(resolve, abort)
          .finally(() => signal.removeEventListener('abort', abort));
      });
    const confirmed =
      !dirty &&
      ((branch !== undefined && (await ask(() => remote(c.project, branch))) === sha) ||
        (!!remote.published && (await ask(() => remote.published!(c.project, sha))) === true));
    signal.throwIfAborted();
    const after = await lstat(path, { bigint: true });
    if (
      stats.ino !== after.ino ||
      stats.dev !== after.dev ||
      stats.ctimeNs !== after.ctimeNs ||
      (await realpath(path)) !== path
    )
      throw new Error('Changed checkout');
    const verifyMetadata = async () => {
      signal.throwIfAborted();
      if (detached) {
        if ((await read(join(admin, 'HEAD'))) !== head) throw new Error('Branch changed');
        if (!(await bounded(root, join(admin, 'index'), 8 * 1024 * 1024)).equals(index))
          throw new Error('Index changed');
        return;
      }
      const ref = head.slice(5);
      const loose = join(common, ref);
      let current: string | undefined;
      if (await absent(loose)) {
        const packed = await bounded(root, join(common, 'packed-refs'), 1024 * 1024);
        current = packed
          .toString()
          .split('\n')
          .find((line) => line.endsWith(' ' + ref))
          ?.split(' ')[0];
        if (!(await absent(loose))) throw new Error('Branch changed');
      } else current = await read(loose);
      if (current !== sha || (await read(join(admin, 'HEAD'))) !== head)
        throw new Error('Branch changed');
      if (!(await bounded(root, join(admin, 'index'), 8 * 1024 * 1024)).equals(index))
        throw new Error('Index changed');
      signal.throwIfAborted();
    };
    const tree = confirmed ? await git('ls-tree', '-rz', sha) : '';
    let changedAt = 0;
    if (confirmed) {
      // Only what could be retired; local work is reported whatever lies next to it.
      serializePurgeList([...regenerable]);
      changedAt = Math.max(
        await inspectRegenerable(
          [...regenerable].map((name) => join(path, name)),
          signal,
        ),
        await verifiedFiles(path, tree, admin, signal, sidecar, regenerable),
      );
      await verifyMetadata();
      if (
        (await git('rev-parse', '--verify', 'HEAD^{commit}')).trim() !== sha ||
        (await read(join(admin, 'HEAD'))) !== head
      )
        throw new Error('Branch changed');
    }
    await assertIdle(admin);
    const identity = [stats.dev, stats.ino, stats.ctimeNs].join('/');
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify([
          c.id,
          String(stats.dev),
          String(stats.ino),
          String(stats.ctimeNs),
          head,
          sha,
        ]),
      )
      .update(sidecar ?? '')
      .update(JSON.stringify([...regenerable].sort()))
      .update(index)
      .digest('hex');
    return {
      changedAt,
      retire: (authorize?: () => Promise<void>, copy?: string) =>
        retireVerified(
          c,
          tree,
          identity,
          async () => {
            await verifyMetadata();
            await assertIdle(admin);
            await authorize?.();
            await verifyRegistration();
            signal.throwIfAborted();
          },
          sidecar,
          regenerable,
          signal,
          copy,
        ),
      fingerprint,
      regenerable: regenerable.size,
      status,
      outside,
      group: dirty ? 'local' : confirmed ? 'pushed' : 'uncheckable',
      reason: dirty ? 'changes' : confirmed ? 'verified' : 'remote_unconfirmed',
    } as const;
  } finally {
    await rm(scratch, { force: true, recursive: true });
  }
}
export async function reviewItem(c: Candidate, remote: RemoteHead, signal: AbortSignal) {
  const result = await inspectCandidate(c, remote, signal).catch(() => undefined);
  // Size is information, not evidence: walking a large `node_modules` must not
  // use up the time the checks need.
  const usage = { blockers: [] } as unknown as SessionStorageReport;
  await sampleUsage([c.path], usage, 10000, AbortSignal.any([signal, AbortSignal.timeout(750)]));
  const sample = usage.samples?.get(c.path);
  return {
    id: c.id,
    bytes: sample?.complete ? sample.bytes : null,
    group: result?.group ?? 'uncheckable',
    reason: result?.reason ?? ('inspection_failed' as string),
    status: result?.status ?? null,
    regenerable: result?.regenerable ?? null,
    outsideKnownRemotes: result?.outside ?? null,
    fingerprint: result?.fingerprint ?? null,
  };
}
