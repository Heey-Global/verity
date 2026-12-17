import { createHash } from 'node:crypto';
import { lstatSync, statfsSync } from 'node:fs';
import { z } from 'zod';
import type { BuildStorage } from './build-storage.js';
import { readHostStorageEvidence } from './host-storage-evidence.js';

const integer = z.number().int();
const pressureSchema = z.object({
  reserveBytes: integer,
  reserveInodes: integer,
  active: integer,
  unresolved: integer,
  dependencies: integer,
  dependencyInodes: integer,
  estimate: integer,
});
const diskSchema = z.object({
  total: integer,
  available: integer,
  free: integer,
  inodes: integer,
  totalInodes: integer,
});
export const capacitySchema = diskSchema.extend({
  pressure: pressureSchema.nullable(),
  headroom: integer.nullable(),
  inodeHeadroom: integer.nullable(),
  unexplained: integer.nullable(),
  belowReserve: z.boolean().nullable(),
  afterBuildSetup: integer.nullable(),
  afterEstimatedBuild: integer.nullable(),
});
export const hostSchema = z.object({
  kind: z.string(),
  observedAt: z.iso.datetime(),
  filesystem: z.string(),
  availableBytes: integer,
  totalBytes: integer.nullable(),
  totalInodes: integer.nullable(),
  freeInodes: integer,
  headroom: integer.nullable(),
  inodeHeadroom: integer.nullable(),
});
export function capacity(
  disk: z.infer<typeof diskSchema>,
  pressure: z.infer<typeof pressureSchema> | null,
  allocated: number | null,
) {
  const headroom = pressure
    ? disk.available -
      pressure.reserveBytes -
      pressure.active -
      pressure.unresolved -
      pressure.dependencies
    : null;
  const inodeHeadroom = pressure
    ? disk.inodes - pressure.reserveInodes - pressure.dependencyInodes
    : null;
  return {
    ...disk,
    pressure,
    headroom,
    inodeHeadroom,
    unexplained: allocated === null ? null : disk.total - disk.free - allocated,
    belowReserve:
      headroom === null || inodeHeadroom === null ? null : headroom < 0 || inodeHeadroom < 0,
    afterBuildSetup: headroom === null ? null : headroom - 2 * 1024 ** 3,
    afterEstimatedBuild: pressure && headroom !== null ? headroom - pressure.estimate : null,
  };
}
export function localSample(
  root: string,
  build: BuildStorage | undefined,
  allocated: number | null,
) {
  const stat = lstatSync(root);
  if (!stat.isDirectory()) throw new Error('Missing volume');
  const fs = statfsSync(root);
  let pressure = null;
  try {
    const state = build?.storagePressure();
    if (state && !state.unmanaged && state.deps && lstatSync(build!.root).dev === stat.dev) {
      const attempts = build!.unresolvedAttempts();
      if (!attempts.some((a) => a.attempt.startsWith('attempt-unmanaged-')))
        pressure = pressureSchema.parse({
          reserveBytes: state.policy.reserveBytes,
          reserveInodes: state.policy.reserveInodes,
          estimate: state.policy.estimateBytes,
          dependencies: state.deps.bytes,
          dependencyInodes: state.deps.inodes,
          active: state.active,
          unresolved: attempts.reduce((sum, a) => sum + a.reservedBytes, 0),
        });
    }
  } catch {
    /* Unknown pressure is never zero. */
  }
  return {
    id: [stat.dev, stat.ino, stat.birthtimeMs].join(':'),
    disk: capacitySchema.parse(
      capacity(
        {
          total: fs.blocks * fs.bsize,
          available: fs.bavail * fs.bsize,
          free: fs.bfree * fs.bsize,
          inodes: fs.ffree,
          totalInodes: fs.files,
        },
        pressure,
        allocated,
      ),
    ),
  };
}
export function hostSamples(disk: z.infer<typeof capacitySchema>) {
  const roots: z.infer<typeof hostSchema>[] = [];
  readHostStorageEvidence('/run/verity-host-diagnostics/storage.json', Date.now(), (r) => {
    const p = disk.pressure;
    roots.push({
      kind: r.kind,
      observedAt: r.observedAt,
      filesystem: createHash('sha256').update(r.filesystemId).digest('hex').slice(0, 16),
      availableBytes: r.availableBytes,
      totalBytes: r.totalBytes,
      totalInodes: r.totalInodes,
      freeInodes: r.freeInodes,
      headroom: p
        ? r.availableBytes - p.reserveBytes - p.active - p.dependencies - p.unresolved
        : null,
      inodeHeadroom: p ? r.freeInodes - p.reserveInodes - p.dependencyInodes : null,
    });
  });
  return roots;
}
