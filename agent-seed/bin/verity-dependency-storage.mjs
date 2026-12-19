import { performance } from 'node:perf_hooks';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import {
  constants,
  openSync,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readSync,
  readdirSync,
  writeFileSync,
  rmSync,
  renameSync,
  realpathSync,
  statfsSync,
} from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { capacityPreloadPath } from './verity-dependency-storage-preload.mjs';

// A complete 87k-entry inventory takes about 34 seconds on sandbox storage.
const INVENTORY_MILLISECONDS = 60_000;

// Every activated tree is a verbatim copy of a central installation. Without this
// record a later identity change could not tell such a copy from one carrying
// local edits once its central identity was retired, so each change kept another
// full copy of the dependencies in the worktree's Git directory.
const DEPENDENCY_CACHE_DIRECTORIES = ['.cache', '.vite', '.vite-temp', '.vitest-cache'];
export const PRESERVED_COPY_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
export const PRESERVED_DEPENDENCIES = 'verity-dependencies-preserved';

const ACTIVATION_RECORD = 'verity-dependencies-activation.json';
function activationPath(gitDir, scope) {
  const suffix = scope ? '.' + createHash('sha256').update(scope).digest('hex') : '';
  return join(gitDir, ACTIVATION_RECORD + suffix);
}
function treeKey(stat) {
  return `${stat.dev}:${stat.ino}`;
}
/** The filesystem's current status change time, read from a probe file. */
export function statusTime(gitDir) {
  const probe = join(gitDir, `${ACTIVATION_RECORD}.${randomUUID()}`);
  try {
    writeFileSync(probe, '');
    return lstatSync(probe, { bigint: true }).ctimeNs;
  } finally {
    rmSync(probe, { force: true });
  }
}
// Keep the same filename for older readers. Under the activation lock, publish
// every attempt's tree keys together before any of its destinations move.
export function recordActivationPin(path, trees) {
  const prior = lstatSync(path, { throwIfNoEntry: false })
    ? readSmallJson(path, 1024 * 1024)?.trees
    : [];
  if (!Array.isArray(prior)) throw new Error('Cannot extend unreadable activation pin');
  writeActivationPin(path, [...prior, ...trees]);
}

function writeActivationPin(path, trees) {
  const unique = new Map(trees.map((tree) => [JSON.stringify(tree), tree]));
  const data = JSON.stringify({ trees: [...unique.values()] });
  if (Buffer.byteLength(data) > 1024 * 1024) throw new Error('Activation pin limit reached');
  const temporary = path + '.' + randomUUID();
  writeFileSync(temporary, data, { flag: 'wx', flush: true });
  try {
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

function destinationAbsent(root, path) {
  if (typeof path !== 'string') return false;
  const parts = path.split('/');
  if (parts.at(-1) !== 'node_modules' || parts.some((p) => !p || p === '.' || p === '..'))
    return false;
  let parent = root;
  for (const part of parts) {
    parent = join(parent, part);
    const stat = lstatSync(parent, { throwIfNoEntry: false });
    if (!stat) return true;
    if (!stat.isDirectory()) return false;
  }
  return false;
}

export async function recordActivation(
  gitDir,
  root,
  placed,
  trees,
  copyAdmission,
  scope,
  identity,
) {
  if (placed === undefined) throw new Error('activation time is unknown');
  // Activation's own writes must have status change times strictly before the
  // record's; a timestamp granularity coarser than this only keeps copies.
  await delay(25);
  const record = activationPath(gitDir, scope);
  // A workspace dropped from the new lockfile can still have local packages.
  // Transfer its reference before replacing the only journal that names it.
  const hadRecord = lstatSync(record, { throwIfNoEntry: false });
  const prior = readSmallJson(record, 1024 * 1024);
  if (
    hadRecord &&
    (![2, 3].includes(prior?.version) || typeof prior?.trees?.node_modules?.key !== 'string')
  )
    throw recoveryInspectionError(record);
  const replaced = new Set([...trees.keys()].map((path) => relative(root, path)));
  const omitted = Object.entries(prior?.trees ?? {}).filter(
    ([path]) => !replaced.has(path) && !destinationAbsent(root, path),
  );
  if (omitted.length) {
    const id = validDependencyIdentity(prior.identity);
    if (!id) throw new Error('Keeping legacy journal for unresolved workspace dependencies');
    const suffix = createHash('sha256')
      .update(scope ?? '')
      .digest('hex');
    const pin = join(gitDir, `verity-dependency-pending-${id}-${suffix}`);
    const pending = omitted.map(([destination, entry]) => ({ destination, key: entry?.key }));
    recordActivationPin(pin, pending);
  }
  const temporary = `${record}.${randomUUID()}`;
  try {
    // Stored as well: a later chmod or chown of the record moves its own status
    // time forward, which must never move the cutoff past an edit.
    writeFileSync(temporary, '');
    const at = lstatSync(temporary, { bigint: true }).ctimeNs;
    writeFileSync(
      temporary,
      JSON.stringify({
        version: 3,
        scope: scope ?? '',
        identity,
        copyAdmission,
        at: String(at),
        placed: String(placed),
        trees: Object.fromEntries(
          [...trees].map(([tree, files]) => [
            relative(root, tree),
            { key: treeKey(lstatSync(tree, { bigint: true })), files },
          ]),
        ),
      }),
    );
    renameSync(temporary, record);
    writeFileSync(temporary, JSON.stringify({ copyAdmission }), { flag: 'wx' });
    renameSync(temporary, join(gitDir, 'verity-dependencies-copy-observation.json'));
  } finally {
    rmSync(temporary, { force: true });
  }
}
/** The recorded identity and time of `directory`'s activation, if it is the very
 *  tree that was activated; undefined for unknown, unreadable or replaced trees. */
export function activationRecord(gitDir, root, directory, scope) {
  try {
    const path = activationPath(gitDir, scope);
    const marker = lstatSync(path, { bigint: true });
    const content = JSON.parse(readFileSync(path, 'utf8'));
    const treePath = relative(root, directory);
    const entry = [2, 3].includes(content?.version) ? content.trees?.[treePath] : undefined;
    const recorded = entry?.key;
    if (typeof entry?.files !== 'string') return undefined;
    const time = (value) =>
      typeof value === 'string' && /^[1-9][0-9]*$/u.test(value) ? BigInt(value) : undefined;
    const at = time(content?.at);
    const placed = time(content?.placed);
    if (at === undefined || placed === undefined) return undefined;
    const top = lstatSync(directory, { bigint: true });
    // Status times are compared only within one filesystem: another one may keep
    // coarser timestamps or a different clock.
    if (!marker.isFile() || marker.dev !== top.dev) return undefined;
    if (!top.isDirectory() || recorded !== treeKey(top)) return undefined;
    const cutoff = at < marker.ctimeNs ? at : marker.ctimeNs;
    // A clock that is still behind the record would date later edits before it.
    if (statusTime(gitDir) <= cutoff) return undefined;
    // Below the roots, a change while activation finished must count as an edit.
    const below = placed < cutoff ? placed : cutoff;
    const rootModules = join(root, 'node_modules');
    const rootStat =
      content.version === 2
        ? lstatSync(rootModules, { bigint: true, throwIfNoEntry: false })
        : undefined;
    // Older records lack an inventory identity, but the root receipt still
    // identifies it if the root is the very tree from this activation.
    const identity =
      rootStat?.isDirectory() && content.trees.node_modules?.key === treeKey(rootStat)
        ? dependencyReceipt(rootModules)
        : validDependencyIdentity(content.identity);
    return {
      version: content.version,
      treePath,
      identity,
      key: recorded,
      files: entry.files,
      ctimeNs: cutoff,
      below,
    };
  } catch {
    return undefined;
  }
}
/** True only when no entry changed status since the record: any write, chmod,
 *  link, creation, removal or rename sets a status change time that file tools
 *  cannot set back. Only a host clock stepped backwards and then forward again
 *  past the record could hide a change. */
export function unchangedSince(directory, record, includeTop) {
  try {
    const top = lstatSync(directory, { bigint: true });
    if (!top.isDirectory() || treeKey(top) !== record.key) return false;
    if (record.version === 2 && includeTop && top.ctimeNs >= record.ctimeNs) return false;
    return dependencyFingerprint(directory, record.version, record) === record.files;
  } catch {
    return false;
  }
}

// Include directory and link identities so a cache-only root change can be
// ignored without overlooking a removed package directory or command link.
export function dependencyFingerprint(directory, version = 3, record, progress) {
  const report = progress?.file;
  const top = lstatSync(directory, { bigint: true });
  const files = version === 3 ? [JSON.stringify(['', String(top.ino), String(top.mode)])] : [];
  const pending = readdirSync(directory).map((entry) => join(directory, entry));
  while (pending.length) {
    const current = pending.pop();
    const stat = lstatSync(current, { bigint: true });
    report?.();
    const name = relative(directory, current);
    if (stat.dev !== top.dev) throw new Error('Dependency entry is on another filesystem');
    if (version === 3 && stat.isDirectory() && DEPENDENCY_CACHE_DIRECTORIES.includes(name))
      continue;
    if (record && stat.ctimeNs >= record.below && !stat.isDirectory()) {
      // Linking a read-only file can move ctime without changing its bytes.
      if (!stat.isFile() || stat.mode & 0o222n || stat.mtimeNs >= record.below) return;
    }
    if (version === 3) files.push(JSON.stringify([name, String(stat.ino), String(stat.mode)]));
    else if (stat.isFile()) files.push(name + '\0' + stat.ino);
    if (stat.isDirectory())
      for (const entry of readdirSync(current)) pending.push(join(current, entry));
  }
  return createHash('sha256').update(files.sort().join('\n')).digest('hex');
}

function directoryEntries(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isDirectory() || realpathSync(path) !== path)
    throw new Error('Unsafe dependency recovery directory: ' + path);
  return readdirSync(path, { withFileTypes: true });
}

function readSmallJson(path, limit = 4096) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) return;
    const buffer = Buffer.alloc(limit + 1);
    const size = readSync(fd, buffer, 0, buffer.length, 0);
    if (size <= limit) return JSON.parse(buffer.subarray(0, size).toString('utf8'));
  } catch (error) {
    if (!(error instanceof SyntaxError) && error.code !== 'ENOENT') throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function validDependencyIdentity(identity) {
  if (typeof identity === 'string' && /^[a-f0-9]{64}$/u.test(identity)) return identity;
}

export function dependencyReceipt(tree) {
  return validDependencyIdentity(readSmallJson(join(tree, '.verity-install.json'))?.identity);
}

function recoveryInspectionError(path, cause) {
  return new Error(
    `Cannot inspect recovery copies in ${path}. In that worktree, restore read access to the recovery directory and its receipts, keeping the original contents in a real directory. Then retry. No recovery data was deleted.`,
    { cause },
  );
}

function preservedCopies(gitDir, includeLinks = false) {
  const path = join(gitDir, PRESERVED_DEPENDENCIES);
  try {
    return directoryEntries(path)
      .filter(
        (entry) =>
          (entry.isDirectory() || (includeLinks && entry.isSymbolicLink())) &&
          PRESERVED_COPY_ID.test(entry.name),
      )
      .map((entry) => entry.name);
  } catch (error) {
    throw recoveryInspectionError(path, error);
  }
}

// A journal alone does not pin an inventory once all recorded destinations
// are gone. Legacy scope hashes and unknown host layouts remain protective.
function destinationsGone(common, gitDir, path, record) {
  const scope = record?.scope ?? (basename(path) === ACTIVATION_RECORD ? '' : undefined);
  if (typeof scope !== 'string' || activationPath(gitDir, scope) !== path) return false;
  let checkout = dirname(gitDir);
  if (dirname(gitDir) === join(common, 'worktrees')) {
    const marker = join(gitDir, 'gitdir');
    if (!lstatSync(marker, { throwIfNoEntry: false })?.isFile()) return false;
    const target = readFileSync(marker, 'utf8').trim();
    if (basename(target) !== '.git' || basename(dirname(dirname(target))) !== '.verity-sessions')
      return false;
    checkout = join(dirname(common), '.verity-sessions', basename(dirname(target)));
  }
  if (
    !lstatSync(checkout, { throwIfNoEntry: false })?.isDirectory() ||
    realpathSync(checkout) !== checkout
  )
    return false;
  const trees = Object.keys(record?.trees ?? {});
  if (!trees.includes('node_modules')) return false;
  return trees.every((tree) => {
    const parts = [...(scope ? scope.split('/') : []), ...tree.split('/')];
    if (
      parts.at(-1) !== 'node_modules' ||
      parts.some((part) => !part || part === '.' || part === '..')
    )
      return false;
    let parent = checkout;
    for (const part of parts) {
      parent = join(parent, part);
      const stat = lstatSync(parent, { throwIfNoEntry: false });
      if (!stat) return true;
      if (!stat.isDirectory()) return false;
    }
    return false;
  });
}

export function protectedDependencyIdentities(common, scan) {
  const worktrees = join(common, 'worktrees');
  const gitDirs = directoryEntries(worktrees)
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(worktrees, entry.name));
  const modules = join(dirname(common), '.verity-repositories');
  for (const session of directoryEntries(modules)) {
    if (!session.isDirectory() || !/^[0-9a-f]{20}$/u.test(session.name)) continue;
    const directory = join(modules, session.name);
    for (const module of directoryEntries(directory)) {
      if (module.isDirectory() && /^[0-9a-f]{20}$/u.test(module.name))
        gitDirs.push(join(directory, module.name, '.git'));
    }
  }
  const identities = new Map();
  const protectLegacy = (path) => {
    const journal = lstatSync(path, { bigint: true });
    const cache = join(common, 'verity-dependencies');
    for (const candidate of directoryEntries(cache)) {
      if (!validDependencyIdentity(candidate.name)) continue;
      // A generation created after the journal cannot be its original.
      // Unknown birth times, different devices and ties stay protected.
      const directory = join(cache, candidate.name);
      const stat = lstatSync(directory, { bigint: true });
      if (stat.isDirectory() && stat.dev === journal.dev && stat.birthtimeNs > journal.ctimeNs) {
        const receipt = readSmallJson(join(directory, 'node_modules', '.verity-install.json'));
        if (receipt?.identity === candidate.name && typeof receipt.generation === 'string')
          continue;
      }
      identities.set(candidate.name, path);
    }
  };
  const installed = scan?.installed ?? new Map();
  const invalid = scan?.invalid ?? new Map();
  if (!scan) installationReferences(common, installed, invalid);
  for (const gitDir of gitDirs) {
    for (const entry of directoryEntries(gitDir)) {
      const pending = /^verity-dependency-pending-([a-f0-9]{64})-[a-f0-9]{64}$/u.exec(entry.name);
      if (pending) identities.set(pending[1], join(gitDir, entry.name));
      if (entry.name === ACTIVATION_RECORD) {
        const path = join(gitDir, entry.name);
        const record = readSmallJson(path, 1024 * 1024);
        if (destinationsGone(common, gitDir, path, record)) continue;
        const key = record?.trees?.node_modules?.key;
        const id =
          validDependencyIdentity(record?.identity) ??
          (record?.version === 2 ? installed.get(key) : undefined);
        if (
          record?.version === 2 &&
          !id &&
          Object.keys(record.trees ?? {}).some((tree) => tree !== 'node_modules')
        ) {
          protectLegacy(path);
          continue;
        }
        if (
          ![2, 3].includes(record?.version) ||
          typeof key !== 'string' ||
          (record.version === 3 && !id) ||
          (!id && installed.has(key) && !installed.get(key))
        )
          throw recoveryInspectionError(path);
        if (record.version === 3 && id) invalid.delete(key);
        // A missing or replaced receipt must not hide an ordinary installation.
        // Workspace-local trees rely on this record even without a root tree.
        if (
          id &&
          ((installed.has(key) && installed.get(key) !== id) ||
            Object.keys(record.trees ?? {}).some((tree) => tree !== 'node_modules'))
        )
          identities.set(id, path);
      }
      if (!/^verity-dependencies-activation\.json\.[a-f0-9]{64}$/u.test(entry.name)) continue;
      const path = join(gitDir, entry.name);
      const legacy = readSmallJson(path, 1024 * 1024);
      if (destinationsGone(common, gitDir, path, legacy)) continue;
      if (
        legacy?.version === 2 &&
        typeof legacy.trees?.node_modules?.key === 'string' &&
        !legacy.identity
      ) {
        // Legacy scope hashes cannot be reversed. Preserve possible references
        // without refusing admission of a different, capacity-checked identity.
        protectLegacy(path);
        continue;
      }
      const identity = validDependencyIdentity(legacy?.identity);
      if (!identity) throw recoveryInspectionError(path);
      identities.set(identity, path);
    }
    for (const id of preservedCopies(gitDir)) {
      const copy = join(gitDir, PRESERVED_DEPENDENCIES, id);
      try {
        const activation = validDependencyIdentity(readPreservedActivation(copy)?.identity);
        let receipt;
        try {
          receipt = dependencyReceipt(copy);
        } catch (error) {
          if (!activation || !['ELOOP', 'EACCES', 'EPERM'].includes(error.code)) throw error;
        }
        if (receipt && !identities.has(receipt)) identities.set(receipt, copy);
        if (activation && !identities.has(activation)) identities.set(activation, copy);
      } catch (error) {
        // An unreadable legacy receipt may be the only reference to an inventory.
        throw recoveryInspectionError(copy, error);
      }
    }
  }
  for (const path of invalid.values())
    throw new Error('Unreadable installation receipt at ' + path);
  return identities;
}

function preservedActivationPath(copy) {
  return join(dirname(copy) + '-activation', basename(copy) + '.json');
}

function readPreservedActivation(copy) {
  const marker = preservedActivationPath(copy);
  const directory = dirname(marker);
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isDirectory() || realpathSync(directory) !== directory)
    throw new Error('Unsafe recovery activation evidence directory: ' + directory);
  return readSmallJson(marker);
}

export function forgetPreservedActivation(copy) {
  const marker = preservedActivationPath(copy);
  try {
    if (lstatSync(dirname(marker), { throwIfNoEntry: false })?.isDirectory())
      rmSync(marker, { force: true });
  } catch (error) {
    console.warn('Could not remove recovery activation evidence: ' + error.message);
  }
}

export function recordPreservedActivation(copy, record) {
  if (!record) return;
  const marker = preservedActivationPath(copy);
  mkdirSync(dirname(marker), { recursive: true, mode: 0o700 });
  if (realpathSync(dirname(marker)) !== dirname(marker))
    throw new Error('Unsafe recovery evidence directory');
  writeFileSync(
    marker,
    JSON.stringify({
      ...record,
      ctimeNs: String(record.ctimeNs),
      below: String(record.below),
    }),
    { flag: 'wx', mode: 0o600 },
  );
}

function preservedChangeStatus(copy) {
  try {
    const record = readPreservedActivation(copy);
    if (record?.version !== 3 || !/^[a-f0-9]{64}$/u.test(record.files))
      return 'unknown (no activation evidence)';
    if (statusTime(dirname(dirname(copy))) <= BigInt(record.ctimeNs))
      return 'unknown (filesystem clock behind activation)';
    record.below = BigInt(record.below);
    if (treeKey(lstatSync(copy, { bigint: true })) !== record.key)
      return 'unknown (copy identity changed)';
    return dependencyFingerprint(copy, record.version, record) === record.files
      ? 'no package changes detected'
      : 'package changes detected';
  } catch {
    return 'unknown (could not verify activation evidence)';
  }
}

export function showDependencyRecovery(gitDir) {
  const ids = preservedCopies(gitDir, true).sort();
  for (const id of ids) {
    const copy = join(gitDir, PRESERVED_DEPENDENCIES, id);
    if (lstatSync(copy).isSymbolicLink()) {
      console.log(id + ': symbolic link; target is outside recovery accounting');
      continue;
    }
    let size;
    try {
      size = measureTrees([copy], { phase: 'recovery copy' }).allocatedBytes + ' allocated bytes';
    } catch (error) {
      size = 'size unavailable (' + error.message + ')';
      process.exitCode = 1;
    }
    console.log(id + ': ' + size + '; ' + preservedChangeStatus(copy));
  }
  if (!ids.length) console.log('No dependency recovery copies.');
}

// Mountinfo detects bind mounts as well as mounts on another device.
export function dependencyTreeMount(tree, mountinfo) {
  for (const row of mountinfo.split('\n')) {
    const target = row
      .split(' ')[4]
      ?.replace(/\\([0-7]{3})/gu, (_, octal) => String.fromCharCode(Number.parseInt(octal, 8)));
    if (target === tree || target?.startsWith(tree + '/')) return target;
  }
}

export function assertNoDependencyMounts(tree) {
  if (process.platform !== 'linux') return;
  const canonical = join(realpathSync(dirname(tree)), basename(tree));
  const mount = dependencyTreeMount(canonical, readFileSync('/proc/self/mountinfo', 'utf8'));
  if (mount) throw new Error('Dependency tree contains a mount: ' + mount);
}

export function discardDependencyRecovery(gitDir, id) {
  if (!PRESERVED_COPY_ID.test(id) || !preservedCopies(gitDir, true).includes(id))
    throw new Error('Dependency recovery copy not found: ' + id);
  const copy = join(gitDir, PRESERVED_DEPENDENCIES, id);
  if (lstatSync(copy).isSymbolicLink()) rmSync(copy);
  else {
    assertNoDependencyMounts(copy);
    rmSync(copy, { recursive: true });
  }
  forgetPreservedActivation(copy);
  console.log('Discarded dependency recovery copy ' + id + '.');
}

let inventoryTimeout;
function inventoryTimeoutCommand() {
  if (inventoryTimeout) return inventoryTimeout;
  // Ubuntu 26.04 uses uutils for timeout; its SIGKILL does not kill descendants.
  for (const command of ['/usr/bin/gnutimeout', '/usr/bin/timeout']) {
    const version = spawnSync(command, ['--version'], {
      encoding: 'utf8',
      timeout: 1000,
      killSignal: 'SIGKILL',
      maxBuffer: 4096,
    });
    if (
      !version.error &&
      version.status === 0 &&
      /^timeout \(GNU coreutils\)/u.test(version.stdout)
    ) {
      inventoryTimeout = command;
      return command;
    }
  }
  throw new Error(
    'Dependency capacity inventory requires GNU timeout; no additional copy admitted.',
  );
}

/** Bound both the work and its allocation estimate; links never authorize a target walk. */
export function measureTrees(trees, limits = {}) {
  const started = Date.now();
  // GNU timeout owns the worker's process group, including find. Its watchdog
  // still runs if the worker cannot process its own cleanup timer.
  const result = spawnSync(
    inventoryTimeoutCommand(),
    [
      '--signal=KILL',
      '--kill-after=1s',
      `${((limits.milliseconds ?? INVENTORY_MILLISECONDS) + 1000) / 1000}s`,
      process.execPath,
      fileURLToPath(import.meta.url),
      '--measure-trees',
    ],
    {
      input: JSON.stringify({ trees, limits, started }),
      encoding: 'utf8',
      maxBuffer: 64 * 1024,
    },
  );
  if (result.error || result.status !== 0)
    throw new Error(
      result.stderr?.trim() ||
        `Dependency capacity inventory is incomplete during ${limits.phase ?? 'dependency trees'}: measurement process failed (${result.error?.code ?? result.signal ?? result.status}); no additional copy admitted.`,
    );
  const measured = JSON.parse(result.stdout);
  if (![measured.bytes, measured.inodes, measured.allocatedBytes].every(Number.isSafeInteger))
    throw new Error('Dependency capacity inventory returned invalid accounting.');
  return measured;
}

async function scanTrees(trees, limits, started) {
  const maximum = limits.entries ?? 250_000;
  const milliseconds = limits.milliseconds ?? INVENTORY_MILLISECONDS;
  const phase = limits.phase ?? 'dependency trees';
  let entries = 0;
  let bytes = 0;
  let allocatedBytes = 0;
  const seen = new Set();
  const incomplete = (reason) =>
    new Error(
      `Dependency capacity inventory is incomplete during ${phase}: ${reason} after ${entries} entries and ${Date.now() - started} ms; no additional copy admitted.`,
    );
  for (const tree of trees) {
    if (realpathSync(dirname(tree)) !== dirname(tree))
      throw new Error('Dependency capacity inventory has a symlinked parent.');
    const device = lstatSync(tree).dev;
    const remaining = milliseconds - (Date.now() - started);
    if (remaining <= 0) throw incomplete(`time limit ${milliseconds} ms reached`);
    // GNU find collects metadata in its native traversal. Per-file Node calls
    // exceed the same deadline on sandbox filesystems even for a complete cache.
    // No names enter the protocol, so newlines in package paths are harmless.
    await new Promise((resolve, reject) => {
      const scanner = spawn('/usr/bin/find', ['-P', tree, '-xdev', '-printf', '%D %i %s %b %y\n'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let diagnostic = '';
      scanner.stderr.setEncoding('utf8');
      scanner.stderr.on('data', (chunk) => {
        diagnostic = (diagnostic + chunk).slice(0, 4096);
      });
      let pending = '';
      let failure;
      const stop = (error) => {
        failure ??= error;
        scanner.kill('SIGKILL');
      };
      const timer = setTimeout(
        () => stop(incomplete(`time limit ${milliseconds} ms reached`)),
        remaining,
      );
      scanner.stdout.setEncoding('utf8');
      scanner.stdout.on('data', (chunk) => {
        if (failure) return;
        try {
          const lines = (pending + chunk).split('\n');
          pending = lines.pop();
          for (const line of lines) {
            if (++entries > maximum) throw incomplete(`entry limit ${maximum} exceeded`);
            if (Date.now() - started > milliseconds)
              throw incomplete(`time limit ${milliseconds} ms reached`);
            const match = /^(\d+) (\d+) (\d+) (\d+) ([fdl])$/u.exec(line);
            if (!match)
              throw new Error('Dependency capacity inventory contains an unsupported entry.');
            const [entryDevice, inode, size, blocks] = match.slice(1, 5).map(Number);
            if (![entryDevice, inode, size, blocks].every(Number.isSafeInteger))
              throw new Error(
                'Dependency capacity inventory has an unknown file identity or size.',
              );
            if (entryDevice !== device)
              throw new Error('Dependency capacity inventory crosses a filesystem.');
            // Copying sparse files need not preserve their holes; account for their full size.
            bytes += Math.max(4096, blocks * 512, Math.ceil(size / 4096) * 4096);
            const key = `${entryDevice}:${inode}`;
            if (!seen.has(key)) allocatedBytes += blocks * 512;
            seen.add(key);
            if (!Number.isSafeInteger(bytes) || !Number.isSafeInteger(allocatedBytes))
              throw new Error('Dependency capacity inventory exceeds safe accounting limits.');
            // A lower bound suffices to refuse recovery growth. Successful
            // admission still requires every entry to be measured and validated.
            if (limits.recoveryBudget && allocatedBytes > limits.recoveryBudget.remaining)
              throw recoveryBudgetError(allocatedBytes, limits.recoveryBudget, true);
          }
          if (pending.length > 128) throw incomplete('metadata record exceeds 128 bytes');
        } catch (error) {
          stop(error);
        }
      });
      scanner.stdout.on('error', () => stop(incomplete('metadata output failed')));
      scanner.on('error', (error) => {
        failure ??= incomplete(`metadata traversal failed (${error.code})`);
      });
      scanner.on('close', (code, signal) => {
        clearTimeout(timer);
        if (failure) reject(failure);
        else if (code !== 0 || pending)
          reject(
            incomplete(
              `metadata traversal failed (${signal ?? code})${diagnostic ? `: ${diagnostic.trim()}` : ''}`,
            ),
          );
        else resolve();
      });
    });
  }
  if (Date.now() - started > milliseconds)
    throw incomplete(`time limit ${milliseconds} ms reached`);
  return { bytes, inodes: entries, allocatedBytes };
}

export class DependencyStorageReserveError extends Error {}

const PREPARATION_HISTORY = 'preparation-history.json';
const PREPARATION_HISTORY_KEPT = 5;
const PREPARATION_HISTORY_MAX_AGE_MS = 90 * 24 * 60 * 60_000;

function preparationHistory(cacheRoot, now) {
  try {
    const input = readFileSync(join(cacheRoot, PREPARATION_HISTORY), 'utf8');
    if (input.length > 16_384) return [];
    const history = JSON.parse(input);
    if (history?.version !== 1 || !Array.isArray(history.preparations)) return [];
    return history.preparations.filter(
      (entry) =>
        [entry?.at, entry?.bytes, entry?.inodes].every(
          (value) => Number.isSafeInteger(value) && value > 0,
        ) &&
        entry.at <= now + 60_000 &&
        entry.at >= now - PREPARATION_HISTORY_MAX_AGE_MS,
    );
  } catch {
    return [];
  }
}

/**
 * What the next central preparation of this project is expected to add: the
 * largest of its recent preparations, staging tree and npm cache included, plus
 * half again for dependencies that grew since. Zeros when no valid, recent
 * measurement exists; the capacity broker then reserves its own conservative
 * fallback, as it does for a helper without measurements.
 */
export function preparationEstimate(cacheRoot, now = Date.now()) {
  const history = preparationHistory(cacheRoot, now).slice(-PREPARATION_HISTORY_KEPT);
  if (history.length === 0) return { bytes: 0, inodes: 0 };
  const estimate = {
    bytes: Math.ceil(Math.max(...history.map((entry) => entry.bytes)) * 1.5),
    inodes: Math.ceil(Math.max(...history.map((entry) => entry.inodes)) * 1.5),
  };
  return Number.isSafeInteger(estimate.bytes) && Number.isSafeInteger(estimate.inodes)
    ? estimate
    : { bytes: 0, inodes: 0 };
}

/** Records one finished preparation's measured staging tree. Best effort: a
 * history that cannot be written only costs the next preparation the fallback. */
export function recordPreparation(cacheRoot, measured, now = Date.now()) {
  if (
    ![measured?.bytes, measured?.inodes].every((value) => Number.isSafeInteger(value) && value > 0)
  )
    return;
  const file = join(cacheRoot, PREPARATION_HISTORY);
  const temporary = `${file}.${randomUUID()}`;
  try {
    const preparations = [
      ...preparationHistory(cacheRoot, now),
      { at: now, bytes: measured.bytes, inodes: measured.inodes },
    ].slice(-PREPARATION_HISTORY_KEPT);
    writeFileSync(temporary, JSON.stringify({ version: 1, preparations }));
    renameSync(temporary, file);
  } catch {
    // The estimate is an optimization; preparation itself already succeeded.
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** A conservative full-copy bound; sharing may use less, never more by design. */
export function admitCopy(
  destination,
  growth,
  environment = process.env,
  disk = statfsSync(destination),
) {
  const positive = (name, fallback) => {
    const value = environment[name];
    if (value === undefined) return fallback;
    if (!/^[1-9][0-9]{0,11}$/u.test(value) || !Number.isSafeInteger(Number(value)))
      throw new Error(`Invalid ${name}`);
    return Number(value);
  };
  const reserveBytes = positive('VERITY_BUILD_FREE_GIB', 10) * 1024 ** 3;
  const reserveInodes = positive('VERITY_BUILD_FREE_INODES', 1_000_000);
  const availableBytes = disk.bavail * disk.bsize;
  const freeInodes = disk.ffree;
  if (
    ![availableBytes, freeInodes, growth.bytes, growth.inodes, reserveBytes].every(
      Number.isSafeInteger,
    ) ||
    availableBytes < 0 ||
    freeInodes < 0 ||
    growth.bytes < 0 ||
    growth.inodes < 0
  )
    throw new Error('Dependency capacity is unknown; no additional copy admitted.');
  if (availableBytes < growth.bytes + reserveBytes || freeInodes < growth.inodes + reserveInodes)
    throw new DependencyStorageReserveError(
      `Dependency capacity admission rejected: ${availableBytes} available bytes and ${freeInodes} free inodes; requires ${growth.bytes} additional bytes and ${growth.inodes} inodes plus ${reserveBytes} bytes and ${reserveInodes} inodes reserve. Existing installations and recovery copies are preserved.`,
    );
  return {
    availableBytes,
    freeInodes,
    reserveBytes,
    reserveInodes,
    observedAt: new Date().toISOString(),
  };
}

/** Check every actual copy destination, including private trees on other mounts.
 * Charging the full bound to each filesystem is conservative when trees split
 * across devices, without mistaking free space beside Git metadata for theirs. */
export function admitCopyDestinations(
  destinations,
  growth,
  environment = process.env,
  sample = statfsSync,
) {
  if (destinations.length === 0)
    throw new Error('Dependency copy destinations are unknown; no additional copy admitted.');
  const admissions = destinations.map((path) => admitCopy(path, growth, environment, sample(path)));
  return {
    ...admissions[0],
    availableBytes: Math.min(...admissions.map((entry) => entry.availableBytes)),
    freeInodes: Math.min(...admissions.map((entry) => entry.freeInodes)),
  };
}

function recoveryBudgetError(held, { added, budget }, lowerBound = false) {
  return new Error(
    `Dependency recovery budget exceeded: ${lowerBound ? 'at least ' : ''}${held} retained bytes plus ${added} newly preserved bytes exceed the ${budget}-byte measured installation allowance. Run verity dependencies recovery to inspect the copies and verity dependencies recovery discard <id> to explicitly discard a selected copy. No recovery data was deleted.`,
  );
}

/** At most one measured full installation may accumulate in recovery before replacement pauses.
 * A supplied footprint must measure replacementTrees under the caller's installation locks.
 */
export function recoveryBudget(gitDir, replacementTrees, newlyPreservedTrees, footprint) {
  if (newlyPreservedTrees.length === 0) return;
  const preserved = join(gitDir, 'verity-dependencies-preserved');
  const exists = lstatSync(preserved, { throwIfNoEntry: false });
  if (exists && (!exists.isDirectory() || realpathSync(preserved) !== preserved))
    throw new Error('Dependency recovery directory is unsafe; no replacement admitted.');
  const added = measureTrees(newlyPreservedTrees, { phase: 'new recovery trees' }).allocatedBytes;
  const replacement = (footprint ?? measureTrees(replacementTrees, { phase: 'replacement trees' }))
    .bytes;
  const budget = Math.max(replacement, added);
  // Determine the allowance before traversing recovery: a history larger than
  // one installation can exceed the traversal limits before its final size is known.
  const recovery = { added, budget, remaining: budget - added };
  // The container directory is bookkeeping, not retained installation content.
  const held = exists
    ? measureTrees(
        readdirSync(preserved).map((name) => join(preserved, name)),
        { phase: 'retained recovery trees', recoveryBudget: recovery },
      ).allocatedBytes
    : 0;
  if (held > recovery.remaining) throw recoveryBudgetError(held, recovery);
}

const LEASE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u;
const LEASE_ROOT = '/run/verity-capacity-leases';

// Explanations the Server composes from amounts and fixed text (see
// dependency-capacity-route.ts). Any other response body stays unprinted.
const SERVER_REASON =
  /^(?:(?:Dependency capacity|Build storage admission|Storage reservation)[^\n]*|unauthorized|invalid dependency capacity request|session not found in this project)$/u;
const bounded = (text) => {
  const clean = String(text)
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
    .trim();
  return clean.length > 400 ? `${clean.slice(0, 399)}…` : clean;
};
function serverReason(data) {
  try {
    const reason = JSON.parse(data)?.error;
    return typeof reason === 'string' && SERVER_REASON.test(reason) ? bounded(reason) : undefined;
  } catch {
    return undefined;
  }
}

/** Bounded machine authorization; never print capabilities or unrecognized broker bodies. */
export async function dependencyStorageRequest(body, environment = process.env) {
  const memory = environment.VERITY_PROJECT_MEMORY_URL ?? '';
  if (!/\/internal\/project\/memory$/u.test(memory))
    throw new Error(
      'Dependency capacity requires the project broker; restore sandbox provisioning.',
    );
  let url;
  let capability;
  try {
    url = new URL(memory.replace(/\/internal\/project\/memory$/u, '/internal/dependency-storage'));
    capability = readFileSync(
      environment.VERITY_GH_BROKER_CAPABILITY_FILE ?? '/run/verity/gh-token-capability',
      'utf8',
    ).trim();
  } catch {
    throw new Error('Dependency capacity broker configuration is unavailable.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !capability)
    throw new Error('Dependency capacity broker configuration is invalid.');
  const payload = JSON.stringify({ ...body, version: 1, sessionId: environment.VERITY_SESSION_ID });
  return new Promise((resolve, reject) => {
    let timer;
    const fail = (message, Failure = Error) => {
      clearTimeout(timer);
      reject(new Failure(message));
    };
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${capability}`,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
        },
      },
      (response) => {
        let data = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          data += chunk;
          if (data.length > 16_384) request.destroy();
        });
        response.on('aborted', () => fail('Dependency capacity broker response was interrupted.'));
        response.on('error', () => fail('Dependency capacity broker response failed.'));
        response.on('end', () => {
          clearTimeout(timer);
          if ((response.statusCode ?? 500) >= 400 || (response.statusCode ?? 0) < 200) {
            const reason = serverReason(data);
            return fail(
              `Dependency capacity broker refused admission (HTTP ${response.statusCode ?? 500})${reason ? `: ${reason}` : '.'}`,
              /^Build storage admission rejected: available \d+ GiB and \d+ free inodes; requires \d+ GiB estimated growth plus \d+ GiB reserve and \d+ free inodes\./u.test(
                reason ?? '',
              )
                ? DependencyStorageReserveError
                : Error,
            );
          }
          try {
            resolve(JSON.parse(data));
          } catch {
            fail('Dependency capacity broker returned an invalid response.');
          }
        });
      },
    );
    request.on('error', () => fail('Dependency capacity broker request failed.'));
    timer = setTimeout(() => {
      fail('Dependency capacity broker request timed out after 30 seconds.');
      request.destroy();
    }, 30_000);
    request.end(payload);
  });
}

/** flock changes the shared open-file description, which survives in children. */
export async function flockCapacityDescriptor(fd) {
  const code = await new Promise((resolve, reject) => {
    const child = spawn('flock', ['--shared', '--nonblock', '4'], {
      stdio: ['ignore', 'ignore', 'ignore', 'ignore', fd],
    });
    child.once('error', () => reject(new Error('Dependency capacity holder could not start.')));
    child.once('close', resolve);
  });
  if (code !== 0) throw new Error('Dependency capacity holder is unavailable.');
}

/** Whether `uid` is how this process sees files of the broker's root.
 *  The agent sandbox may run in a user namespace that maps only the agent's own
 *  id (gVisor hosts use mount isolation instead of Landlock). There every file of
 *  an unmapped owner, root included, appears as the overflow id. Files the agent
 *  creates always carry its own mapped id, so it cannot forge that owner, and the
 *  lease directory is a read-only view of the broker's. Where root is mapped,
 *  only uid 0 counts. Unreadable mappings trust uid 0 alone. */
export function rootOwned(uid, system = {}) {
  if (uid === 0) return true;
  try {
    const map = system.uidMap ?? readFileSync('/proc/self/uid_map', 'utf8');
    const ranges = map
      .trim()
      .split('\n')
      .map((line) => line.trim().split(/\s+/u).map(Number));
    if (
      ranges.length === 0 ||
      !ranges.every((range) => range.length === 3 && range.every(Number.isSafeInteger))
    )
      return false;
    if (ranges.some(([inside, , count]) => inside <= 0 && 0 < inside + count)) return false;
    const overflow = Number(
      system.overflowUid ?? readFileSync('/proc/sys/kernel/overflowuid', 'utf8').trim(),
    );
    return (
      Number.isSafeInteger(overflow) &&
      uid === overflow &&
      !ranges.some(([inside, , count]) => inside <= overflow && overflow < inside + count)
    );
  } catch {
    return false;
  }
}

export async function holdCapacityLock(path, system = {}) {
  const root = system.root ?? LEASE_ROOT;
  const trusted = (uid) => (system.rootOwned ?? rootOwned)(uid, system);
  const id = path.slice(root.length + 1, -5);
  if (!LEASE_ID.test(id) || path !== `${root}/${id}.lock`)
    throw new Error('Dependency capacity lock path is invalid.');
  let resolved;
  try {
    resolved = realpathSync(root);
  } catch (error) {
    throw new Error(
      `Dependency capacity lock directory is not visible to this session (${error.code ?? 'unreadable'}).`,
      { cause: error },
    );
  }
  if (resolved !== root) throw new Error('Dependency capacity lock directory is unsafe.');
  const parent = lstatSync(root);
  if (!parent.isDirectory() || !trusted(parent.uid) || parent.mode & 0o022)
    throw new Error(
      `Dependency capacity lock directory is untrusted (owner ${parent.uid}, mode ${(parent.mode & 0o7777).toString(8)}).`,
    );
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const expected = lstatSync(path);
    const actual = fstatSync(fd);
    if (
      !actual.isFile() ||
      !trusted(actual.uid) ||
      actual.mode & 0o022 ||
      expected.dev !== actual.dev ||
      expected.ino !== actual.ino
    )
      throw new Error(
        `Dependency capacity lock identity is untrusted (owner ${actual.uid}, mode ${(actual.mode & 0o7777).toString(8)}).`,
      );
    await flockCapacityDescriptor(fd);
    const after = lstatSync(path);
    if (after.dev !== actual.dev || after.ino !== actual.ino)
      throw new Error('Dependency capacity lock changed before admission.');
    return { fd, close: () => closeSync(fd) };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

/** Names why admission failed without echoing anything that could carry a
 *  credential: this module's own messages and filesystem error codes only. */
export function admissionFailureReason(error) {
  if (!(error instanceof Error)) return undefined;
  if (/^Dependency capacity /u.test(error.message))
    return bounded(error.message.replace(/\.$/u, ''));
  if (typeof error.code === 'string' && /^E[A-Z0-9]+$/u.test(error.code))
    return bounded(
      `${typeof error.syscall === 'string' ? `${error.syscall} ` : ''}${error.code}${typeof error.path === 'string' && error.path.startsWith(`${LEASE_ROOT}/`) ? ` on ${error.path}` : ''}`,
    );
  return undefined;
}

/** A lease is mandatory for managed sessions; standalone tools retain local checks. */
export async function beginCapacityLease(kind, growth, options = {}) {
  const environment = options.environment ?? process.env;
  if (!environment.VERITY_SESSION_ID) return { fd: undefined, release: async () => {} };
  const id = randomUUID();
  const request = options.request ?? ((body) => dependencyStorageRequest(body, environment));
  const path = `${LEASE_ROOT}/${id}.lock`;
  const validate = (reply, states) => {
    if (
      reply?.version !== 1 ||
      reply.id !== id ||
      !LEASE_ID.test(reply.id) ||
      reply.lockPath !== path ||
      reply.admitted !== true ||
      !states.includes(reply.state)
    )
      throw new Error('Dependency capacity lease was not admitted by the current broker.');
    return reply;
  };
  // Set only when the broker refused to create this reservation at all.
  let refused = false;
  const transition = async (action, body, states) => {
    let reply;
    try {
      reply = await request({ version: 1, id, action, ...body });
    } catch (error) {
      // This error type only carries the admission check's refusal, which the
      // broker raises before persisting a fresh reservation; nothing to settle.
      if (action === 'reserve' && error instanceof DependencyStorageReserveError) {
        refused = true;
        throw error;
      }
      // Lost replies must consult the same id, never reserve a second allowance.
      // When that cannot prove admission either, a Server refusal stays the
      // reason; after a lost reply, the status answer explains more.
      let status;
      try {
        status = await request({ version: 1, id, action: 'status' });
      } catch {
        throw error;
      }
      try {
        return validate(status, states);
      } catch (rejection) {
        throw error instanceof Error && /refused admission \(HTTP /u.test(error.message)
          ? error
          : rejection;
      }
    }
    return validate(reply, states);
  };
  let holder;
  const settle = async () => {
    try {
      const reply = await request({ version: 1, id, action: 'settle' });
      if (reply?.version === 1 && reply.id === id && reply.state === 'settled') return;
    } catch {
      // A failed request cannot prove retirement.
    }
    console.warn('Dependency capacity settlement is pending broker reconciliation.');
  };
  try {
    await transition('reserve', { kind, bytes: growth.bytes, inodes: growth.inodes }, ['reserved']);
    holder = await (options.hold ?? holdCapacityLock)(path);
    await transition('start', {}, ['started']);
    let released = false;
    return {
      fd: holder.fd,
      id,
      async release() {
        if (released) return;
        released = true;
        holder.close();
        await settle();
      },
    };
  } catch (error) {
    holder?.close();
    if (!refused) await settle();
    const reason = admissionFailureReason(error);
    // No cause: Node prints it for uncaught errors, and an unrecognized failure
    // may carry broker text or credentials that the reason deliberately omits.
    const Failure =
      error instanceof DependencyStorageReserveError ? DependencyStorageReserveError : Error;
    // eslint-disable-next-line preserve-caught-error
    throw new Failure(
      `Dependency capacity admission failed${reason ? ` (${reason})` : ''}; no additional dependency work started.`,
    );
  }
}

export function capacityChildOptions(lockFd, lease, environment) {
  return {
    stdio:
      lease?.fd === undefined
        ? ['inherit', 'inherit', 'inherit', lockFd]
        : ['inherit', 'inherit', 'inherit', lockFd ?? 'ignore', lease.fd],
    env:
      lease?.fd === undefined
        ? environment
        : {
            ...environment,
            VERITY_DEPENDENCY_STORAGE_FD: '4',
            VERITY_DEPENDENCY_STORAGE_LEASE_ID: lease.id,
            VERITY_DEPENDENCY_PREPARATION_FD: lockFd === undefined ? undefined : '3',
            NODE_OPTIONS:
              `${environment.NODE_OPTIONS ?? ''} --import=${JSON.stringify(capacityPreloadPath)}`.trim(),
          },
  };
}

// The blocking caller keeps activation state synchronous; the measurement child
// can consume and stop find's stream while its parent waits for the full result.
if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === '--measure-trees') {
  try {
    const { trees, limits, started } = JSON.parse(readFileSync(0, 'utf8'));
    console.log(JSON.stringify(await scanTrees(trees, limits, started)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

// An ordinary installation can outlive both rolling slots. Only the server
// can confirm that a comparison survives withdrawal of its central tree.
function installationReferences(common, installed, invalid) {
  const root = dirname(common);
  const references = new Map();
  let visited = 0;
  function inspect(path, session) {
    if (++visited > 4096) throw new Error('Dependency reference scan limit reached');
    const tree = join(path, 'node_modules');
    const stat = lstatSync(tree, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink()) return;
    if (!stat.isDirectory() || realpathSync(tree) !== tree)
      throw new Error('Unsafe installation root');
    const receipt = join(tree, '.verity-install.json');
    const key = treeKey(lstatSync(tree, { bigint: true }));
    if (!lstatSync(receipt, { throwIfNoEntry: false })) {
      installed?.set(key, null);
      return;
    }
    const id = dependencyReceipt(tree);
    installed?.set(key, id);
    if (!id) {
      // Only a matching activation journal can account for an invalid receipt.
      // A second scan must include its pins even if the first scan saw a valid receipt.
      invalid.set(key, receipt);
      return;
    }
    if (!references.has(id)) references.set(id, []);
    references.get(id).push(session);
  }
  for (const entry of directoryEntries(join(root, '.verity-sessions'))) {
    if (entry.isSymbolicLink()) throw new Error('Unsafe session directory');
    if (entry.isDirectory()) inspect(join(root, '.verity-sessions', entry.name), entry.name);
  }
  const modules = join(root, '.verity-repositories');
  for (const session of directoryEntries(modules)) {
    if (!/^[a-f0-9]{20}$/u.test(session.name)) continue;
    if (!session.isDirectory()) throw new Error('Unsafe module parent');
    const parent = join(modules, session.name);
    for (const entry of directoryEntries(parent)) {
      if (!/^[a-f0-9]{20}$/u.test(entry.name)) continue;
      if (!entry.isDirectory()) throw new Error('Unsafe module directory');
      inspect(join(parent, entry.name), null);
    }
  }
  return references;
}

export async function pinnedInstallations(
  common,
  candidates,
  deadline = performance.now() + 55_000,
) {
  const pins = new Set();
  const installed = new Map();
  const invalid = new Map();
  const references = installationReferences(common, installed, invalid);
  // The receipt may have disappeared since the caller's previous scan.
  for (const identity of protectedDependencyIdentities(common, { installed, invalid }).keys())
    pins.add(identity);
  // Vary the starting point so a slow first session cannot monopolize every pass.
  const entries = [...references];
  const start = entries.length ? randomInt(entries.length) : 0;
  for (let index = 0; index < entries.length; index++) {
    const [identity, sessions] = entries[(start + index) % entries.length];
    if (pins.has(identity)) continue;
    if (!candidates.includes(identity)) continue;
    pins.add(identity);
    if (performance.now() + 30_000 > deadline) {
      console.warn(
        'Comparison time budget exhausted. Keeping the referenced dependency inventory.',
      );
      continue;
    }
    if (!process.env.VERITY_SESSION_ID || sessions.includes(null) || sessions.length > 128)
      continue;
    try {
      const result = await dependencyStorageRequest({
        action: 'inventory-check',
        id: randomUUID(),
        identity,
        sessions,
      });
      if (result?.proofVersion === 1 && result.retire === true) pins.delete(identity);
    } catch {
      console.warn('Comparison proof unavailable. Keeping the referenced dependency inventory.');
    }
  }
  return pins;
}

export async function witnessInstallation(identity, ticket) {
  if (!process.env.VERITY_SESSION_ID) return;
  try {
    const id = ticket ?? randomUUID();
    const result = await dependencyStorageRequest({
      action: ticket ? 'inventory-witness' : 'inventory-begin',
      id,
      identity,
    });
    if (result?.proofVersion === 1) return id;
  } catch {
    // Older servers have no witness endpoint. Retirement remains disabled.
  }
  console.warn('Dependency comparison proof unavailable. The installation remains protected.');
}

// A pending marker survives a crash between destination renames. Only a
// successful activation of the same scope may reconcile its destinations.
export function reconcileActivationPins(gitDir, scope, root, recorded) {
  const suffix = '-' + createHash('sha256').update(scope).digest('hex');
  const pending = directoryEntries(gitDir).filter(
    (entry) =>
      entry.isFile() &&
      /^verity-dependency-pending-[a-f0-9]{64}-[a-f0-9]{64}$/u.test(entry.name) &&
      entry.name.endsWith(suffix),
  );
  if (!pending.length) return;
  const replaced = new Set([...recorded.keys()].map((path) => relative(root, path)));
  const kept = new Set(
    preservedCopies(gitDir).map((id) =>
      treeKey(lstatSync(join(gitDir, PRESERVED_DEPENDENCIES, id), { bigint: true })),
    ),
  );
  for (const entry of pending) {
    const path = join(gitDir, entry.name);
    const trees = readSmallJson(path, 1024 * 1024)?.trees;
    if (!Array.isArray(trees) || !trees.length) continue;
    const unresolved = trees.filter(
      (tree) =>
        typeof tree?.key !== 'string' ||
        kept.has(tree.key) ||
        (!replaced.has(tree.destination) && !destinationAbsent(root, tree.destination)),
    );
    if (!unresolved.length) rmSync(path);
    else if (unresolved.length !== trees.length) writeActivationPin(path, unresolved);
  }
}

// Advisory only. A progress record never grants access to the inventory.
const IDLE_MS = 90_000;
const LIMIT_MS = 30 * 60_000;
const REPORT_MS = 30_000;
const SAMPLE_MS = 10_000;
function removeProgress(path) {
  try {
    rmSync(path, { force: true });
  } catch {
    // An orphaned record cannot extend a wait without fresh advances.
  }
}
const phases = ['preparing', 'sealing', 'comparing', 'activating'];
export function dependencyProgress(path, now = Date.now) {
  const run = randomUUID();
  let phase;
  let files = 0;
  let last;
  function publish() {
    last = now();
    const temporary = path + '.' + run;
    try {
      writeFileSync(temporary, JSON.stringify({ run, phase, files, at: last }), {
        flag: 'wx',
        mode: 0o600,
      });
      renameSync(temporary, path);
    } catch {
      // A reporting failure must not invalidate an installation.
      removeProgress(temporary);
    }
  }
  return {
    begin(next) {
      if (phase === next) return;
      phase = next;
      files = 0;
      publish();
    },
    file() {
      files++;
      if (now() - last >= SAMPLE_MS) publish();
    },
    clear() {
      removeProgress(path);
    },
  };
}

function readProgress(path, now) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 256) return;
    const data = Buffer.alloc(256);
    const size = readSync(fd, data);
    const { run, phase, files, at } = JSON.parse(data.toString('utf8', 0, size));
    if (
      typeof run === 'string' &&
      PRESERVED_COPY_ID.test(run) &&
      phases.includes(phase) &&
      Number.isSafeInteger(files) &&
      files >= 0 &&
      Number.isSafeInteger(at) &&
      at <= now &&
      now - at < IDLE_MS
    )
      return { run, phase, files, at };
  } catch {
    // Older helpers and interrupted writes provide no evidence of progress.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export async function waitForDependencyProgress(
  path,
  operation,
  acquire,
  checkCancellation,
  clock = performance,
  now = Date.now,
  log = console.log,
) {
  const start = clock.now();
  let previous = readProgress(path, now());
  let elapsed = 0;
  let lastAdvance = 0;
  let nextReport = REPORT_MS;
  const summary = () =>
    previous
      ? previous.phase +
        ', ' +
        previous.files +
        (previous.phase === 'activating' ? ' file operations' : ' files')
      : 'progress unavailable';
  log('Waiting for ' + operation + ' (90 seconds without progress, 30 minutes maximum)…');
  while (elapsed < LIMIT_MS) {
    checkCancellation();
    const slice = Math.min(SAMPLE_MS, LIMIT_MS - elapsed, IDLE_MS - (elapsed - lastAdvance));
    const status = await acquire(['-w', String(slice / 1000)]);
    if (status !== 75) return status;
    // Exit 75 means flock exhausted this entire slice.
    elapsed = Math.max(elapsed + slice, clock.now() - start);
    const current = readProgress(path, now());
    // A competing waiter may acquire the lock first. A new run establishes
    // a baseline, but only subsequent work by that owner extends the wait.
    if (current && (!previous || (current.run !== previous.run && current.at > previous.at))) {
      previous = current;
    } else if (
      current &&
      current.run === previous.run &&
      current.at > previous.at &&
      (phases.indexOf(current.phase) > phases.indexOf(previous.phase) ||
        (current.phase === previous.phase && current.files > previous.files))
    ) {
      previous = current;
      lastAdvance = elapsed;
    }
    if (elapsed >= nextReport) {
      log('Waiting for ' + operation + ' (' + Math.floor(elapsed / 1000) + 's, ' + summary() + ')');
      nextReport += REPORT_MS;
    }
    if (elapsed - lastAdvance >= IDLE_MS || elapsed >= LIMIT_MS) break;
  }
  const reason = elapsed >= LIMIT_MS ? '30 minutes total' : '90 seconds without progress';
  throw new Error(
    'Timed out after ' +
      reason +
      ' waiting for ' +
      operation +
      '. Last observation: ' +
      summary() +
      '. Retry after the active operation finishes.',
  );
}
