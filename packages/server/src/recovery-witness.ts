import { createHash } from 'node:crypto';
import { lstat, mkdir, open, opendir, realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import { readBoundedJson } from './dependency-recovery.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const archive = z.strictObject({
  version: z.literal(1),
  binding: digest,
  original: digest,
  digest,
  modes: digest,
  links: z.array(digest).max(64),
});
export function linkKey(name: string, target: string) {
  return createHash('sha256')
    .update(JSON.stringify([name, target]))
    .digest('hex');
}

// Candidates come from the sealed inventory's own workspace links and manifests,
// before the caller creates the new worktree installation. Never resolve a bin.
export async function declaredBins(
  shared: string,
  workspaces: Map<string, string>,
  existing: Set<string>,
  signal: AbortSignal,
) {
  const bins = new Map<string, string | null>();
  const root = dirname(shared);
  for (const [name, workspace] of workspaces) {
    signal.throwIfAborted();
    const file = join(root, workspace, 'package.json');
    if ((await realpath(file)) !== file) throw new Error('Untrusted manifest path');
    const data = z
      .object({
        name: z.string(),
        bin: z.union([z.string(), z.record(z.string(), z.string())]).optional(),
      })
      .parse(await readBoundedJson(file, 128 * 1024));
    if (data.name !== name) throw new Error('Ambiguous workspace');
    const entries =
      typeof data.bin === 'string' ? { [name.split('/').at(-1)!]: data.bin } : (data.bin ?? {});
    for (const [command, path] of Object.entries(entries)) {
      if (
        !/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,127}$/u.test(command) ||
        !/^(?:\.\/)?[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/u.test(path) ||
        path.split('/').includes('..')
      )
        continue;
      const dest = resolve(root, workspace, path);
      if (!dest.startsWith(join(root, workspace) + '/')) continue;
      const entry = '.bin/' + command;
      if (existing.has(entry)) continue;
      bins.set(entry, bins.has(entry) ? null : relative(join(shared, '.bin'), dest));
      if (bins.size > 64) throw new Error('Too many workspace commands');
    }
  }
  return bins;
}

export class ArchivePathError extends Error {}
async function folder(directory: string, scope: string, create: boolean) {
  if ((await lstat(directory)).isSymbolicLink() || (await realpath(directory)) !== directory)
    throw new ArchivePathError('Invalid proof directory');
  const dir = join(directory, 'recovery-' + digest.parse(scope));
  if (create)
    await mkdir(dir, { mode: 0o700 }).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'EEXIST') throw e;
    });
  if ((await lstat(dir)).isSymbolicLink() || (await realpath(dir)) !== dir)
    throw new ArchivePathError('Invalid recovery archive');
  return dir;
}
// A separate, create-only namespace. Never consumed by active proof approval.
export async function archiveWitness(
  directory: string,
  scope: string,
  data: z.infer<typeof archive>,
) {
  const value = archive.parse(data);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const dir = await folder(directory, scope, true);
  let count = 0;
  for await (const entry of await opendir(dir))
    if (!entry.isFile() || ++count >= 256) throw new Error('Recovery proof limit reached');
  const file = await open(join(dir, value.binding + '.json'), 'wx', 0o600);
  try {
    await file.writeFile(JSON.stringify(value));
    await file.sync();
  } finally {
    await file.close();
  }
}
export async function readArchive(directory: string, scope: string, binding: string) {
  const dir = await folder(directory, scope, false);
  const record = archive.parse(
    await readBoundedJson(join(dir, digest.parse(binding) + '.json'), 8192),
  );
  if (record.binding !== binding) throw new Error('Wrong recovery generation');
  return record;
}

export function recoveryScope(copy: string) {
  return createHash('sha256').update(dirname(copy)).digest('hex');
}
const removalHold = z.object({
  reference: z.enum(['no-matching-reference', 'central-missing']).nullable(),
  blocker: z.enum([
    'first-seen',
    'last-change',
    'no-log',
    'entries-differ',
    'local-edits-or-no-shared-copy',
    'link-differs',
    'permissions-differ',
    'shared-file-changed',
    'mount',
    'changed',
    'central-unavailable',
    'unknown',
  ]),
  recheckAt: z.iso.datetime().nullable(),
});
export type RemovalHold = z.infer<typeof removalHold>;

export const recoveryAssessment = z.object({
  copy: z.string().regex(/^[a-f0-9-]{36}$/u),
  identity: digest.nullable(),
  observedAt: z.iso.datetime(),
  source: z.enum(['server-archive', 'none', 'unavailable']),
  status: z.enum(['legacy', 'missing', 'unavailable', 'mismatch', 'interrupted', 'verified']),
  // Older checkpoints predate per-copy causes and holds.
  scope: digest.optional(),
  incarnation: digest.nullable().optional(),
  hold: removalHold.nullable().optional(),
  reason: z
    .enum([
      'receipt-missing',
      'receipt-invalid',
      'permission-denied',
      'path-mismatch',
      'proof-config-missing',
      'archive-missing',
      'archive-invalid',
      'interrupted',
      'comparison-mismatch',
      'unavailable',
    ])
    .nullable()
    .optional(),
  next: z.enum([
    'configure-proof',
    'validate-path',
    'obtain-receipt',
    'check-permissions',
    'obtain-original',
    'check-server-access',
    'retry',
    'inspect-changes',
    'check-host-holds',
  ]),
  links: z.number().int().min(0).max(64).nullable(),
  allocatedBytes: z.number().int().nonnegative().nullable(),
  externalLinkBytes: z.number().int().nonnegative().nullable(),
  // Hardlink accounting cannot tell whether reflinks share physical extents.
  internalBytes: z.number().int().nonnegative().nullable().optional(),
  reclaimableBytes: z.null(),
  protected: z.literal(true),
});
export const recoveryResults = z.object({
  rows: z.array(recoveryAssessment).max(100),
  truncated: z.boolean(),
});
export type RecoveryResults = z.infer<typeof recoveryResults>;
export function recordAssessment(
  results: RecoveryResults,
  row: z.infer<typeof recoveryAssessment>,
) {
  const index = results.rows.findIndex(
    (x) => x.copy === row.copy && (x.scope === row.scope || x.scope === undefined),
  );
  if (index >= 0) results.rows.splice(index, 1);
  if (results.rows.length >= 100) {
    results.rows.shift();
    results.truncated = true;
  }
  results.rows.push(row);
}
