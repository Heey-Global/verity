import { VolumeAttribution, attributionCheckpoint } from './data-volume-attribution.js';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { readBoundedJson } from './dependency-recovery.js';
import { atomicJson } from './preserved-dependencies.js';
import type { Round } from './data-volume-usage.js';

const limit = 16 * 1024 * 1024;
/** A checkpoint beyond the size limit: on write it is not taken, on restore not read. */
export class CheckpointCapacityError extends Error {}
export class CheckpointNotFileError extends Error {}
const count = z.number().int().nonnegative();
const name = z
  .string()
  .min(1)
  .max(255)
  .refine((n) => n !== '.' && n !== '..' && !n.includes('/') && !n.includes('\0'));
const schema = z.object({
  version: z.literal(2),
  attribution: attributionCheckpoint,
  startedAt: count.max(8640000000000000),
  durationMs: count,
  entries: count,
  skippedCheckpoints: count.default(0),
  unreadable: count,
  approximate: z.boolean(),
  shared: count,
  untrackedLinkedEntries: count,
  device: z.number(),
  inode: z.number(),
  born: z.number(),
  categories: z.record(z.string(), count),
  unknown: z.array(z.tuple([name, count])).max(50000),
  linked: z.string(),
  stack: z
    .array(
      z.object({
        next: count,
        names: z.array(name).max(250000).optional(),
        listingRetry: z.boolean().optional(),
        inode: z.number().optional(),
        born: z.number().optional(),
        slow: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(512),
});
export const volumeFile = 'volume-scan.json';
export const checkpoints = [
  volumeFile,
  'runner-cache-cycle.json',
  'session-storage-cycle.json',
  'storage-history.json',
];
export async function restoreVolume(
  root: string,
  categories: Round['categories'],
  maxLinks: number,
): Promise<Round | undefined> {
  const raw = await readBoundedJson(join(root, volumeFile), limit).catch((err: unknown) => {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  });
  if (raw === null) return;
  // readBoundedJson yields nothing for an oversized or non-regular file.
  if (raw === undefined) {
    if ((await lstat(join(root, volumeFile))).isFile())
      throw new CheckpointCapacityError('Volume checkpoint oversized');
    throw new CheckpointNotFileError('Volume checkpoint is not a regular file');
  }
  const data = schema.parse(raw);
  for (const key of Object.keys(categories) as (keyof typeof categories)[])
    categories[key] = count.parse(data.categories[key]);
  const linked = new Set<string>();
  if (data.linked)
    for (const match of data.linked.matchAll(/[^,]+/g)) {
      const id = match[0];
      if (!/^-?\d+:-?\d+$/.test(id) || linked.size >= maxLinks)
        throw new Error('Invalid link index');
      linked.add(id);
    }
  // Checkpoints are only taken before the next entry or during a listing.
  const first = data.stack[0]!;
  // Private checkpoint files advance the root cursor without contributing to usage.
  const excluded = checkpoints.filter((name) => {
    const i = first.names?.indexOf(name) ?? -1;
    return i >= 0 && i < first.next;
  }).length;
  const leaf = data.stack.at(-1)!;
  if (
    data.skippedCheckpoints > excluded ||
    (leaf.names && leaf.next >= leaf.names.length) ||
    (!leaf.names && !leaf.listingRetry) ||
    data.stack.reduce((sum, f) => sum + f.next, 0) > data.entries + data.skippedCheckpoints
  )
    throw new Error('Inconsistent traversal checkpoint');
  const stack: Round['stack'] = [];
  for (const frame of data.stack) {
    if (
      frame.next > (frame.names?.length ?? 0) ||
      frame.names?.some((n, i) => i > 0 && n <= frame.names![i - 1]!)
    )
      throw new Error('Invalid directory offset');
    const parent = stack.at(-1);
    const segments = parent
      ? [...parent.segments, name.parse(parent.names?.[parent.next - 1])]
      : [];
    stack.push({
      next: frame.next,
      ...(frame.names ? { names: frame.names } : {}),
      ...(frame.listingRetry ? { listingRetry: true } : {}),
      path: join(root, ...segments),
      segments,
      ...(frame.inode !== undefined ? { inode: frame.inode } : {}),
      ...(frame.born !== undefined ? { born: frame.born } : {}),
      ...(frame.slow !== undefined ? { slow: frame.slow } : {}),
    });
  }
  return {
    ...data,
    attribution: new VolumeAttribution(data.attribution),
    categories,
    linked,
    unknown: new Map(data.unknown),
    stack,
  };
}
export async function saveVolume(root: string, round?: Round) {
  const file = join(root, volumeFile);
  if (!round) return atomicJson(file, null);
  const oversized = (): never => {
    throw new CheckpointCapacityError('Volume checkpoint exceeds capacity');
  };
  if (
    round.unknown.size > 50000 ||
    round.stack.length > 512 ||
    round.stack.some((f) => (f.names?.length ?? 0) > 250000)
  )
    return oversized();
  let bytes = 0;
  for (const frame of round.stack)
    for (const n of frame.names ?? []) {
      bytes += Buffer.byteLength(n) + 3;
      if (bytes > limit) return oversized();
    }
  const value = {
    ...round,
    version: 2,
    unknown: [...round.unknown],
    linked: [...round.linked].join(','),
    stack: round.stack.map(({ next, names, inode, born, slow, listingRetry }) => ({
      listingRetry,
      next,
      names,
      inode,
      born,
      slow,
    })),
  };
  if (Buffer.byteLength(JSON.stringify(value)) > limit) return oversized();
  await atomicJson(file, value);
}
