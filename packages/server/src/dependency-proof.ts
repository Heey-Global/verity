import {
  ArchivePathError,
  archiveWitness,
  declaredBins,
  linkKey,
  readArchive,
  recordAssessment,
  recoveryScope,
  type RemovalHold,
} from './recovery-witness.js';
import { createHash } from 'node:crypto';
import { constants, watch, type FSWatcher, type BigIntStats } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { lstat, open, opendir, readFile, readlink, realpath } from 'node:fs/promises';
import { basename, join, dirname, relative, resolve, isAbsolute } from 'node:path';
import { readBoundedJson } from './dependency-recovery.js';
import { atomicJson, dependencyTreeMount } from './preserved-dependencies.js';

export type ProofConfig = { directory: string; mode: 'observe' | 'enforce' };
export type ProofRequest = {
  identity: string;
  id: string;
  action: 'inventory-begin' | 'inventory-witness' | 'inventory-check';
  sessions?: string[];
};
type ProofUsage = { allocated: number; linked: number; entries: number; complete: boolean };
export function usage(): ProofUsage {
  return { allocated: 0, linked: 0, entries: 0, complete: false };
}
const identityPattern = /^[a-f0-9]{64}$/u;
function requireProof(condition: unknown): asserts condition {
  if (!condition) throw new Error('Dependency comparison evidence unavailable or changed');
}
class LinkPathError extends Error {}
function requireLinkPath(condition: unknown): asserts condition {
  if (!condition) throw new LinkPathError('Dependency comparison evidence unavailable or changed');
}
function key(...fields: string[]) {
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

// Walk through pinned parent descriptors. A rename or symlink swap by a
// concurrent publisher must never redirect server reads outside the inventory.
async function pinned<T>(
  path: string,
  directory: boolean,
  use: (fdPath: string, handle: import('node:fs/promises').FileHandle) => Promise<T>,
) {
  const file = await open(
    path,
    constants.O_RDONLY |
      constants.O_NOFOLLOW |
      constants.O_NONBLOCK |
      (directory ? constants.O_DIRECTORY : 0),
  );
  try {
    const before = await file.stat({ bigint: true });
    requireProof(directory ? before.isDirectory() : before.isFile());
    const result = await use('/proc/self/fd/' + file.fd, file);
    const after = await file.stat({ bigint: true });
    requireProof(before.ctimeNs === after.ctimeNs);
    return result;
  } finally {
    await file.close();
  }
}
async function receipt(tree: string) {
  return pinned(tree, true, async (parent) => {
    requireProof((await realpath(parent)) === tree);
    return pinned(join(parent, '.verity-install.json'), false, async (_, file) => {
      requireProof((await file.stat()).size <= 4096);
      const buffer = Buffer.alloc(4097);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      requireProof(bytesRead <= 4096);
      const data = JSON.parse(buffer.toString('utf8', 0, bytesRead)) as {
        identity: string;
        generation: string;
      };
      requireProof(
        typeof data.identity === 'string' &&
          identityPattern.test(data.identity) &&
          typeof data.generation === 'string' &&
          /^[a-f0-9-]{36}$/u.test(data.generation),
      );
      return data;
    });
  });
}
async function installation(tree: string, identity: string, originalPath = tree) {
  const stat = await lstat(tree, { bigint: true });
  requireProof(stat.isDirectory() && stat.birthtimeNs > 0n);
  const data = await receipt(tree);
  requireProof(data.identity === identity);
  return key(
    originalPath,
    identity,
    data.generation,
    String(stat.dev),
    String(stat.ino),
    String(stat.birthtimeNs),
  );
}

// Frame names, modes, link targets and content hashes independently, including
// dotfiles. Avoid comparing inode numbers across copies or ignoring extra files.
async function fingerprint(
  tree: string,
  signal: AbortSignal,
  meter: ProofUsage,
  central: boolean,
  observe?: (name: string, stat: BigIntStats) => void,
  shadow?: {
    logical: string;
    workspaces?: Map<string, string>;
    existing?: Set<string>;
    bins?: Map<string, string | null>;
    recorded?: Set<string>;
  },
) {
  requireProof(!dependencyTreeMount(tree, await readFile('/proc/self/mountinfo', 'utf8')));
  const hash = createHash('sha256');
  const comparison = shadow?.bins || shadow?.recorded ? createHash('sha256') : undefined;
  const added: string[] = [];
  function frame(value: string, extra = false) {
    hash.update(value);
    if (!extra) comparison?.update(value);
  }
  const modes = createHash('sha256');
  const seen = new Set<string>();
  const buffer = Buffer.alloc(64 * 1024);
  let bytes = 0;
  async function visit(path: string, name: string, depth: number): Promise<void> {
    signal.throwIfAborted();
    requireProof(depth <= 96 && ++meter.entries <= 400000);
    const stat = await lstat(path, { bigint: true });
    observe?.(name, stat);
    if (shadow?.existing && name.startsWith('.bin/') && shadow.existing.size < 100000)
      shadow.existing.add(name);
    const inode = stat.dev + ':' + stat.ino;
    if (!seen.has(inode)) {
      seen.add(inode);
      const size = Number(stat.blocks) * 512;
      if (!stat.isDirectory() && stat.nlink > 1n) meter.linked += size;
      else meter.allocated += size;
    }
    const mode = Number(stat.mode & 0o7777n);
    modes.update(JSON.stringify([name, mode]));
    if (stat.isDirectory()) {
      frame(JSON.stringify(['d', name, central ? mode | 0o700 : mode]));
      await pinned(path, true, async (parent) => {
        if (!name) requireProof((await realpath(parent)) === tree);
        const names: Buffer[] = [];
        for await (const item of await opendir(parent)) {
          signal.throwIfAborted();
          requireProof(names.length < 100000 && !item.name.includes('\uFFFD'));
          names.push(Buffer.from(item.name));
        }
        for (const raw of names.sort((a, b) => a.compare(b))) {
          const entry = raw.toString();
          requireProof(Buffer.from(entry).equals(raw) && entry !== '.verity-private');
          await visit(join(parent, entry), join(name, entry), depth + 1);
        }
      });
    } else if (stat.isSymbolicLink()) {
      const raw = await readlink(path, { encoding: 'buffer' });
      const target = raw.toString();
      requireLinkPath(!isAbsolute(target) && Buffer.from(target).equals(raw));
      const logical = shadow?.logical ?? tree;
      const destination = resolve(logical, dirname(name), target);
      const local = relative(logical, destination);
      if (local === '..' || local.startsWith('../')) {
        const workspace = relative(dirname(logical), destination);
        const executable = /(?:^|\/)\.bin\/[^/]+$/u.test(name);
        const source = /^(apps|packages)\/[^/]+/u.exec(workspace)?.[0];
        requireLinkPath(
          source && (executable ? workspace.startsWith(source + '/') : workspace === source),
        );
        const workspaceRoot = join(dirname(logical), source);
        if (logical === tree) requireLinkPath((await realpath(workspaceRoot)) === workspaceRoot);
        requireLinkPath(target === relative(dirname(join(logical, name)), destination));
        if (!executable && shadow?.workspaces && shadow.workspaces.size < 128)
          shadow.workspaces.set(name, workspace);
        const extra =
          executable &&
          shadow &&
          (shadow.bins?.get(name) === target || shadow.recorded?.has(linkKey(name, target)));
        if (extra) added.push(linkKey(name, target));
        frame(JSON.stringify(['workspace', name, workspace]), !!extra);
      } else frame(JSON.stringify(['link', name, target]));
    } else {
      requireProof(stat.isFile() && (!central || (mode & 0o222) === 0));
      const digest = createHash('sha256');
      await pinned(path, false, async (_, file) => {
        for (;;) {
          signal.throwIfAborted();
          const { bytesRead } = await file.read(buffer, 0, buffer.length, null);
          if (!bytesRead) break;
          bytes += bytesRead;
          digest.update(buffer.subarray(0, bytesRead));
        }
      });
      // Copy fallback grants owner write access. Match the activation
      // permission transformation without accepting other permission changes.
      frame(JSON.stringify(['f', name, mode | 0o200, digest.digest('hex')]));
    }
    const latest = await lstat(path, { bigint: true });
    requireProof(
      stat.ino === latest.ino && stat.dev === latest.dev && stat.ctimeNs === latest.ctimeNs,
    );
  }
  await visit(tree, '', 0);
  signal.throwIfAborted();
  meter.complete = true;
  return {
    comparison: comparison?.digest('hex'),
    added,
    digest: hash.digest('hex'),
    modes: modes.digest('hex'),
    bytes,
  };
}

/** Whether a proof file exists for this tree; any other failure throws. */
export async function proofExists(config: ProofConfig, root: string, tree: string) {
  requireProof((await realpath(config.directory)) === config.directory);
  try {
    await lstat(location(config, root, tree));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}
function location(config: ProofConfig, root: string, tree: string) {
  requireProof(
    isAbsolute(config.directory) &&
      !resolve(config.directory).startsWith(root + '/') &&
      resolve(config.directory) !== root,
  );
  return join(config.directory, key(root, tree) + '.json');
}
export async function readProof(config: ProofConfig, root: string, tree: string, identity: string) {
  requireProof((await realpath(config.directory)) === config.directory);
  const data = (await readBoundedJson(location(config, root, tree), 4096)) as {
    version: number;
    binding: string;
    digest: string;
    modes: string;
    checked?: boolean;
  };
  requireProof(
    data.version === 1 &&
      data.binding === (await installation(tree, identity)) &&
      identityPattern.test(data.digest) &&
      identityPattern.test(data.modes),
  );
  return data;
}

const writing = new Set<string>();
const pending = new Map<
  string,
  {
    id: string;
    after: bigint;
    original: string;
    digest: string;
    bins: Map<string, string | null>;
    expires: number;
  }
>();
export async function witness(
  config: ProofConfig,
  root: string,
  path: string,
  request: ProofRequest,
  signal: AbortSignal,
  authorized: () => Promise<boolean>,
) {
  const { identity } = request;
  signal.throwIfAborted();
  requireProof(identityPattern.test(identity));
  requireProof(!writing.has(root));
  writing.add(root);
  try {
    if (request.action === 'inventory-check') {
      requireProof(config.mode === 'enforce' && request.sessions?.length);
      const approvals = [];
      for (const session of request.sessions) {
        signal.throwIfAborted();
        requireProof(/^[a-zA-Z0-9_-]+$/u.test(session));
        const tree = join(root, '.verity-sessions', session, 'node_modules');
        const proof = await readProof(config, root, tree, identity);
        // Sharing can change the exact modes of fallback copies after activation.
        // Keep the central comparison available whenever the witness is stale.
        const current = await fingerprint(tree, signal, usage(), false);
        requireProof(current.digest === proof.digest && current.modes === proof.modes);
        requireProof(proof.binding === (await installation(tree, identity)));
        if (!proof.checked) approvals.push({ file: location(config, root, tree), proof });
      }
      requireProof(await authorized());
      for (const { file, proof } of approvals) {
        signal.throwIfAborted();
        await atomicJson(file, { ...proof, checked: true });
      }
      return { proofVersion: 1, retire: true };
    }
    const tree = join(path, 'node_modules');
    const shared = join(root, '.git', 'verity-dependencies', identity, 'node_modules');
    const original = await installation(shared, identity);
    await pinned(dirname(shared), true, async (parent) => {
      requireProof((await realpath(parent)) === dirname(shared));
      for (const [name, value] of [
        ['receipt.json', identity],
        ['sealed', 'v1'],
      ] as const) {
        await pinned(join(parent, name), false, async (_, file) => {
          const buffer = Buffer.alloc(65);
          const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
          requireProof(buffer.toString('utf8', 0, bytesRead) === value);
        });
      }
    });
    const file = location(config, root, tree);
    if (request.action === 'inventory-begin') {
      pending.delete(tree);
      for (const [name, item] of pending) if (item.expires < Date.now()) pending.delete(name);
      requireProof(pending.size < 256);
      // The broker derives the digest from the published tree. No caller
      // supplies hashes, filesystem paths or authority to adopt legacy copies.
      const workspaces = new Map<string, string>(),
        existing = new Set<string>();
      const { digest } = await fingerprint(shared, signal, usage(), true, undefined, {
        logical: shared,
        workspaces,
        existing,
      });
      const bins =
        workspaces.size < 128 && existing.size < 100000
          ? await declaredBins(shared, workspaces, existing, signal).catch(
              () => new Map<string, string | null>(),
            )
          : new Map<string, string | null>();
      requireProof(original === (await installation(shared, identity)) && (await authorized()));
      signal.throwIfAborted();
      pending.set(tree, {
        id: request.id,
        original,
        bins,
        digest,
        after: BigInt(Date.now() + 1) * 1000000n,
        expires: Date.now() + 600000,
      });
      return { proofVersion: 1 };
    }
    // An acknowledgement cannot certify an already installed legacy tree, even
    // if its receipt is rewritten to name a newly prepared central generation.
    const ticket = pending.get(tree);
    requireProof(
      ticket &&
        ticket.id === request.id &&
        ticket.original === original &&
        ticket.expires > Date.now(),
    );
    pending.delete(tree);
    const binding = await installation(tree, identity);
    requireProof((await lstat(tree, { bigint: true })).birthtimeNs > ticket.after);
    requireProof((await receipt(tree)).generation === (await receipt(shared)).generation);
    const activated = await fingerprint(tree, signal, usage(), false, undefined, {
      logical: tree,
      bins: ticket.bins,
    });
    requireProof(binding === (await installation(tree, identity)) && (await authorized()));
    // The relaxed comparison is diagnostic only. A workspace addition must still
    // fail the strict check below and can never authorize retirement.
    if (activated.comparison === ticket.digest) {
      signal.throwIfAborted();
      await archiveWitness(config.directory, key(root, tree), {
        version: 1,
        binding,
        original: ticket.digest,
        digest: activated.digest,
        modes: activated.modes,
        links: activated.added,
      }).catch(() => undefined);
    }
    requireProof(
      activated.digest === ticket.digest && binding === (await installation(tree, identity)),
    );
    requireProof(await authorized());
    signal.throwIfAborted();
    await atomicJson(file, { version: 1, binding, digest: ticket.digest, modes: activated.modes });
    return { proofVersion: 1 };
  } finally {
    writing.delete(root);
  }
}

export async function verifyProof(
  config: ProofConfig,
  root: string,
  tree: string,
  identity: string,
  signal: AbortSignal,
  meter: ProofUsage,
  confirm?: () => Promise<void>,
) {
  let proof;
  try {
    proof = await readProof(config, root, tree, identity);
    requireProof(config.mode === 'observe' || proof.checked === true);
  } catch (error) {
    await sampleUnresolved(tree, signal, meter);
    throw error;
  }
  const watchers: FSWatcher[] = [];
  const entries = new Map<string, string>();
  let changed = false;
  const invalidate = () => {
    changed = true;
  };
  const stamp = (stat: BigIntStats) => [stat.dev, stat.ino, stat.ctimeNs].join(':');
  try {
    const local = await fingerprint(tree, signal, meter, false, (name, stat) => {
      const path = join(tree, name);
      entries.set(path, stamp(stat));
      // Never downgrade to a partial watch set when the host limit is reached.
      if (stat.isDirectory())
        watchers.push(watch(path, { persistent: false }, invalidate).on('error', invalidate));
    });
    if (local.digest !== proof.digest || local.modes !== proof.modes)
      throw new Error('Dependency contents changed');
    await confirm?.();
    for (const [path, observed] of entries) {
      signal.throwIfAborted();
      requireProof(!changed && stamp(await lstat(path, { bigint: true })) === observed);
    }
    requireProof(proof.binding === (await installation(tree, identity)));
    requireProof(!dependencyTreeMount(tree, await readFile('/proc/self/mountinfo', 'utf8')));
    await setImmediate();
    signal.throwIfAborted();
    requireProof(!changed);
    return local.bytes;
  } finally {
    for (const watcher of watchers) watcher.close();
  }
}

// Metadata only, even when there is no trustworthy receipt. Sample a bounded
// prefix and report its coverage separately from validated inventory bytes.
export async function sampleUnresolved(
  tree: string,
  signal: AbortSignal,
  meter: ProofUsage,
  observe?: (inode: string, stat: BigIntStats) => void,
) {
  const seen = new Set<string>();
  async function visit(path: string, depth: number): Promise<boolean> {
    signal.throwIfAborted();
    if (depth > 96 || meter.entries >= 4096) return false;
    meter.entries++;
    const stat = await lstat(path, { bigint: true });
    const inode = stat.dev + ':' + stat.ino;
    observe?.(inode, stat);
    if (seen.has(inode)) return true;
    seen.add(inode);
    if (!stat.isDirectory() && stat.nlink > 1n) meter.linked += Number(stat.blocks) * 512;
    else meter.allocated += Number(stat.blocks) * 512;
    if (!stat.isDirectory()) return true;
    return pinned(path, true, async (parent) => {
      if (depth === 0) requireProof((await realpath(parent)) === tree);
      for await (const entry of await opendir(parent)) {
        if (entry.name.includes('\uFFFD')) return false;
        if (!(await visit(join(parent, entry.name), depth + 1))) return false;
      }
      return true;
    });
  }
  meter.complete = await visit(tree, 0);
}
export type InventoryObservation = {
  path?: string | undefined;
  identity: string;
  reason: string;
  usage: ProofUsage;
};
export function latestProofs(rows: InventoryObservation[]) {
  return [...new Map(rows.map((row, index) => [row.path ?? index, row] as const)).values()];
}
export function proofSummary(input: InventoryObservation[]) {
  const rows = latestProofs(input);
  const groups = new Map<
    string,
    {
      identity: string;
      reason: string;
      count: number;
      measured: number;
      sampledBytes: number;
      linkedBytes: number;
    }
  >();
  for (const { identity, reason, usage } of rows) {
    const id = identity + reason;
    const group = groups.get(id) ?? {
      identity,
      reason,
      count: 0,
      measured: 0,
      sampledBytes: 0,
      linkedBytes: 0,
    };
    group.count++;
    if (usage.complete) group.measured++;
    group.sampledBytes += usage.allocated;
    group.linkedBytes += usage.linked;
    groups.set(id, group);
  }
  return {
    visited: rows.length,
    groups: [...groups.values()]
      .slice(0, 100)
      .map((group) => ({ ...group, unknown: group.count - group.measured })),
    truncated: groups.size > 100,
  };
}

// A rename preserves the root inode and birth time. Rebuild the original
// binding with the server-selected workspace, never a path from the receipt.
// This report cannot be supplied to readProof or inventory-check.
export async function inspectRecovery(
  config: ProofConfig | undefined,
  root: string,
  workspace: string,
  copy: string,
  signal: AbortSignal,
  confirm?: () => Promise<void>,
) {
  const row: import('./recovery-witness.js').RecoveryResults['rows'][number] = {
    copy: basename(copy),
    scope: recoveryScope(copy),
    identity: null,
    observedAt: new Date().toISOString(),
    source: 'none',
    status: 'unavailable',
    next: 'check-server-access',
    reason: null,
    hold: null,
    internalBytes: null,
    links: null,
    allocatedBytes: null,
    externalLinkBytes: null,
    reclaimableBytes: null,
    protected: true,
  };
  let stage: 'path' | 'receipt' | 'binding' | 'archive' | 'comparison' = 'path';
  try {
    signal.throwIfAborted();
    requireProof(
      dirname(workspace) === join(root, '.verity-sessions') && (await realpath(copy)) === copy,
    );
    const tree = join(workspace, 'node_modules');
    const missingReceipt = Symbol();
    stage = 'receipt';
    const info = await pinned(copy, true, async (parent) => {
      requireProof((await realpath(parent)) === copy);
      return (await readBoundedJson(join(parent, '.verity-install.json'), 4096).catch(
        (error: unknown) => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return missingReceipt;
          throw error;
        },
      )) as { identity?: unknown; generation?: unknown } | typeof missingReceipt | undefined;
    });
    if (info === missingReceipt) {
      row.status = 'legacy';
      row.reason = 'receipt-missing';
      row.next = 'obtain-receipt';
      return row;
    }
    if (typeof info?.identity === 'string' && identityPattern.test(info.identity))
      row.identity = info.identity;
    if (
      !row.identity ||
      typeof info?.generation !== 'string' ||
      !/^[a-f0-9-]{36}$/u.test(info.generation)
    ) {
      row.reason = 'receipt-invalid';
      row.status = 'legacy';
      row.next = 'obtain-receipt';
      return row;
    }
    if (!config) {
      row.reason = 'proof-config-missing';
      row.next = 'configure-proof';
      row.source = 'unavailable';
      return row;
    }
    stage = 'binding';
    const binding = await installation(copy, row.identity, tree);
    stage = 'path';
    location(config, root, tree);
    stage = 'archive';
    const proof = await readArchive(config.directory, key(root, tree), binding).catch(
      (e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return undefined;
        throw e;
      },
    );
    if (!proof) {
      row.status = 'missing';
      row.reason = 'archive-missing';
      row.next = 'obtain-original';
      return row;
    }
    stage = 'comparison';
    row.source = 'server-archive';
    const meter = usage(),
      links = new Map<string, { count: bigint; bytes: number; name: string; ctime: bigint }>();
    const watchers: FSWatcher[] = [];
    let changed = false;
    const invalidate = () => {
      changed = true;
    };
    try {
      const result = await fingerprint(
        copy,
        signal,
        meter,
        false,
        (name, stat) => {
          requireProof(!changed);
          if (stat.isDirectory()) {
            // Diagnostics only: stay far below the per-user inotify limit the
            // Server's change detection relies on; a larger copy is unavailable.
            requireProof(watchers.length < 2000);
            watchers.push(
              watch(join(copy, name), { persistent: false }, invalidate).on('error', invalidate),
            );
          } else if (stat.nlink > 1n) {
            const id = stat.dev + ':' + stat.ino;
            const item = links.get(id) ?? {
              count: stat.nlink,
              bytes: Number(stat.blocks) * 512,
              name,
              ctime: stat.ctimeNs,
            };
            requireProof(item.ctime === stat.ctimeNs && item.count > 0n);
            item.count--;
            links.set(id, item);
          }
        },
        { logical: tree, recorded: new Set(proof.links) },
      );
      await confirm?.();
      // A write via another hardlink need not notify the watched directory.
      for (const [id, item] of links) {
        signal.throwIfAborted();
        const latest = await lstat(join(copy, item.name), { bigint: true });
        requireProof(
          !changed && latest.ctimeNs === item.ctime && latest.dev + ':' + latest.ino === id,
        );
      }
      requireProof(binding === (await installation(copy, row.identity, tree)));
      requireProof(!dependencyTreeMount(copy, await readFile('/proc/self/mountinfo', 'utf8')));
      await setImmediate();
      signal.throwIfAborted();
      requireProof(!changed);
      row.allocatedBytes = meter.allocated + meter.linked;
      row.externalLinkBytes = [...links.values()].reduce(
        (sum, x) => sum + (x.count > 0n ? x.bytes : 0),
        0,
      );
      row.internalBytes = row.allocatedBytes - row.externalLinkBytes;
      if (
        result.digest !== proof.digest ||
        result.modes !== proof.modes ||
        result.comparison !== proof.original ||
        JSON.stringify(result.added) !== JSON.stringify(proof.links)
      ) {
        row.status = 'mismatch';
        row.reason = 'comparison-mismatch';
        row.next = 'inspect-changes';
        return row;
      }
      row.status = 'verified';
      row.links = result.added.length;
      row.next = 'check-host-holds';
    } finally {
      for (const watcher of watchers) watcher.close();
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (signal.aborted) {
      row.status = 'interrupted';
      row.reason = 'interrupted';
      row.next = 'retry';
    } else if (stage === 'receipt' && (error instanceof SyntaxError || code === 'EISDIR')) {
      row.status = 'legacy';
      row.reason = 'receipt-invalid';
      row.next = 'obtain-receipt';
    } else {
      if (row.source === 'none') row.source = 'unavailable';
      if (code === 'EACCES' || code === 'EPERM') {
        row.reason = 'permission-denied';
        row.next = 'check-permissions';
      } else if (
        error instanceof LinkPathError ||
        error instanceof ArchivePathError ||
        code === 'ELOOP' ||
        code === 'ENOTDIR' ||
        stage === 'path'
      ) {
        row.reason = 'path-mismatch';
        row.next = 'validate-path';
      } else if (stage === 'archive' && !code) {
        row.reason = 'archive-invalid';
        row.next = 'obtain-original';
      } else row.reason = 'unavailable';
    }
  }
  return row;
}

/** Records each retained preserved copy's assessment into the pass report.
 *  Diagnostic only: nothing it finds enters a removal decision. */
export function recoveryInspector(
  config: ProofConfig | undefined,
  root: string,
  workspace: string,
  signal: AbortSignal,
  report: { recoveryAssessment?: import('./recovery-witness.js').RecoveryResults },
  previous?: import('./recovery-witness.js').RecoveryResults,
) {
  return async (copy: string, hold: RemovalHold | null = null) => {
    // A full fingerprint per retained copy on every pass would starve the
    // sweep's budget; one settled assessment a day is enough for diagnostics.
    const id = basename(copy);
    const scope = recoveryScope(copy);
    const incarnation = await lstat(copy, { bigint: true })
      .then((stat) =>
        // Change time can invalidate a metadata cache, never establish an installation binding.
        stat.isDirectory()
          ? key(
              workspace,
              copy,
              String(stat.dev),
              String(stat.ino),
              stat.birthtimeNs > 0n ? 'birth:' + stat.birthtimeNs : 'change:' + stat.ctimeNs,
            )
          : null,
      )
      .catch(() => null);
    const current = report.recoveryAssessment?.rows.find(
      (row) => row.copy === id && row.scope === scope,
    );
    const prior = current ?? previous?.rows.find((row) => row.copy === id && row.scope === scope);
    // An interrupted assessment is retried hourly, not on every pass.
    const age = prior ? Date.now() - Date.parse(prior.observedAt) : Infinity;
    if (
      prior &&
      incarnation !== null &&
      prior.incarnation === incarnation &&
      age >= 0 &&
      age < (prior.status === 'interrupted' ? 60 : 24 * 60) * 60_000
    ) {
      if (current) current.hold = hold;
      else
        recordAssessment((report.recoveryAssessment ??= { rows: [], truncated: false }), {
          ...prior,
          hold,
        });
      return;
    }
    const budget = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
    const assessment = await inspectRecovery(config, root, workspace, copy, budget);
    assessment.incarnation = incarnation;
    assessment.hold = hold;
    if (
      ['legacy', 'missing'].includes(assessment.status) ||
      assessment.reason === 'proof-config-missing'
    ) {
      await measureCopy(copy, budget, assessment).catch(() => undefined);
      if (budget.aborted) {
        // Preserve the receipt finding but retry incomplete work on the shorter schedule.
        assessment.status = 'interrupted';
        assessment.next = 'retry';
      }
    }
    recordAssessment((report.recoveryAssessment ??= { rows: [], truncated: false }), assessment);
  };
}

// Metadata only for copies without archive evidence. Only a complete walk can
// distinguish multiple names inside this copy from links to other trees.
async function measureCopy(
  copy: string,
  signal: AbortSignal,
  row: import('./recovery-witness.js').RecoveryResults['rows'][number],
) {
  const meter = usage();
  const inodes = new Map<string, { stat: BigIntStats; names: number }>();
  requireProof(!dependencyTreeMount(copy, await readFile('/proc/self/mountinfo', 'utf8')));
  function unchanged(before: BigIntStats, after: BigIntStats) {
    requireProof(
      before.ctimeNs === after.ctimeNs &&
        before.nlink === after.nlink &&
        before.blocks === after.blocks,
    );
  }
  await sampleUnresolved(copy, signal, meter, (id, stat) => {
    const item = inodes.get(id) ?? { stat, names: 0 };
    unchanged(item.stat, stat);
    item.names++;
    inodes.set(id, item);
  });
  if (!meter.complete) return;
  // A new name outside the copy changes even a previously single-link file.
  // Repeat the pinned metadata walk under the same deadline before publishing.
  const check = usage();
  let external = 0;
  for (const { stat, names } of inodes.values()) {
    if (stat.isDirectory()) continue;
    requireProof(stat.nlink >= BigInt(names));
    if (stat.nlink > BigInt(names)) external += Number(stat.blocks) * 512;
  }
  await sampleUnresolved(copy, signal, check, (id, stat) => {
    const item = inodes.get(id);
    requireProof(item && item.names > 0);
    unchanged(item.stat, stat);
    item.names--;
  });
  requireProof(check.complete && check.entries === meter.entries);
  requireProof(!dependencyTreeMount(copy, await readFile('/proc/self/mountinfo', 'utf8')));
  signal.throwIfAborted();
  row.allocatedBytes = meter.allocated + meter.linked;
  row.externalLinkBytes = external;
  row.internalBytes = row.allocatedBytes - row.externalLinkBytes;
}
