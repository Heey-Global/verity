import { createHash } from 'node:crypto';
import { constants, watch, type FSWatcher, type BigIntStats } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { lstat, open, opendir, readFile, readlink, realpath } from 'node:fs/promises';
import { join, dirname, relative, resolve, isAbsolute } from 'node:path';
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
async function installation(tree: string, identity: string) {
  const stat = await lstat(tree, { bigint: true });
  requireProof(stat.isDirectory() && stat.birthtimeNs > 0n);
  const data = await receipt(tree);
  requireProof(data.identity === identity);
  return key(
    tree,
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
) {
  requireProof(!dependencyTreeMount(tree, await readFile('/proc/self/mountinfo', 'utf8')));
  const hash = createHash('sha256');
  const modes = createHash('sha256');
  const seen = new Set<string>();
  const buffer = Buffer.alloc(64 * 1024);
  let bytes = 0;
  async function visit(path: string, name: string, depth: number): Promise<void> {
    signal.throwIfAborted();
    requireProof(depth <= 96 && ++meter.entries <= 400000);
    const stat = await lstat(path, { bigint: true });
    observe?.(name, stat);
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
      hash.update(JSON.stringify(['d', name, central ? mode | 0o700 : mode]));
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
      requireProof(!isAbsolute(target) && Buffer.from(target).equals(raw));
      const destination = resolve(tree, dirname(name), target);
      const local = relative(tree, destination);
      if (local === '..' || local.startsWith('../')) {
        const workspace = relative(dirname(tree), destination);
        const executable = /(?:^|\/)\.bin\/[^/]+$/u.test(name);
        const source = /^(apps|packages)\/[^/]+/u.exec(workspace)?.[0];
        requireProof(
          source && (executable ? workspace.startsWith(source + '/') : workspace === source),
        );
        const workspaceRoot = join(dirname(tree), source);
        requireProof((await realpath(workspaceRoot)) === workspaceRoot);
        requireProof(target === relative(dirname(join(tree, name)), destination));
        hash.update(JSON.stringify(['workspace', name, workspace]));
      } else hash.update(JSON.stringify(['link', name, target]));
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
      hash.update(JSON.stringify(['f', name, mode | 0o200, digest.digest('hex')]));
    }
    const latest = await lstat(path, { bigint: true });
    requireProof(
      stat.ino === latest.ino && stat.dev === latest.dev && stat.ctimeNs === latest.ctimeNs,
    );
  }
  await visit(tree, '', 0);
  signal.throwIfAborted();
  meter.complete = true;
  return { digest: hash.digest('hex'), modes: modes.digest('hex'), bytes };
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
  { id: string; after: bigint; original: string; digest: string; expires: number }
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
      const { digest } = await fingerprint(shared, signal, usage(), true);
      requireProof(original === (await installation(shared, identity)) && (await authorized()));
      signal.throwIfAborted();
      pending.set(tree, {
        id: request.id,
        original,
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
    const activated = await fingerprint(tree, signal, usage(), false);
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
async function sampleUnresolved(tree: string, signal: AbortSignal, meter: ProofUsage) {
  const seen = new Set<string>();
  async function visit(path: string, depth: number): Promise<boolean> {
    signal.throwIfAborted();
    if (depth > 96 || meter.entries >= 4096) return false;
    meter.entries++;
    const stat = await lstat(path, { bigint: true });
    const inode = stat.dev + ':' + stat.ino;
    if (seen.has(inode)) return true;
    seen.add(inode);
    if (!stat.isDirectory() && stat.nlink > 1n) meter.linked += Number(stat.blocks) * 512;
    else meter.allocated += Number(stat.blocks) * 512;
    if (!stat.isDirectory()) return true;
    return pinned(path, true, async (parent) => {
      if (depth === 0) requireProof((await realpath(parent)) === tree);
      for await (const entry of await opendir(parent)) {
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
