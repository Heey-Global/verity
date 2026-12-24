import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { RunnerCacheReclamationReport } from '@verity/events';
import { retentionEnd, withoutRetentionDate } from './unproven-dependencies.js';
import { runnerHomeUsage } from './runner-cache-helper.js';

const count = z.number().int().nonnegative();
const timestamp = z.iso.datetime({ offset: true });
const id = z.string().regex(/^[a-f0-9]{16}$/);
export function evidenceId(value: string) {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}
const runnerEntry = z.object({
  project: id,
  sharedBytes: count.nullable(),
  legacyBytes: count.nullable(),
  complete: z.boolean(),
  observedAt: timestamp,
  /** Read-only usage of session homes no session owns, from brokers that report it. */
  unownedHomes: runnerHomeUsage.nullable().optional(),
});
const measurement = z.object({
  bytes: count.nullable(),
  projects: count,
  completeProjects: count,
  oldestAt: timestamp.nullable(),
});
export const runnerEvidenceCoverage = z.object({
  total: count.optional(),
  deferred: count.optional(),
  endedAt: timestamp,
  visited: count,
  pending: count.nullable(),
  retried: count,
  interrupted: z.boolean(),
  cursor: id.nullable(),
  samples: z.array(runnerEntry).max(20),
  omitted: count,
  outstanding: z
    .array(z.object({ project: id, reason: z.string().max(128), ageMs: count }))
    .max(100)
    .optional(),
  outstandingOmitted: count.optional(),
  measured: z
    .object({
      shared: measurement,
      legacy: measurement,
      unownedHomes: measurement,
      idleUnownedHomes: measurement,
    })
    .optional(),
  retryAfter: z.array(z.object({ project: id, at: timestamp })).max(100),
});
export type RunnerObservation = RunnerCacheReclamationReport & {
  coverage?: z.infer<typeof runnerEvidenceCoverage> | undefined;
};
export function rememberRunnerSample(
  coverage: z.infer<typeof runnerEvidenceCoverage>,
  sample: z.infer<typeof runnerEntry>,
) {
  // Count each project once before truncating the per-pass sample list.
  const empty = () => ({ bytes: null, projects: 0, completeProjects: 0, oldestAt: null });
  const totals = (coverage.measured ??= {
    shared: empty(),
    legacy: empty(),
    unownedHomes: empty(),
    idleUnownedHomes: empty(),
  });
  function add(
    row: z.infer<typeof measurement>,
    value: number | null | undefined,
    complete = sample.complete,
  ) {
    if (value == null) return;
    const sum = (row.bytes ?? 0) + value;
    if (!row.projects || row.bytes !== null) row.bytes = Number.isSafeInteger(sum) ? sum : null;
    row.projects++;
    if (complete) row.completeProjects++;
    if (!row.oldestAt || Date.parse(sample.observedAt) < Date.parse(row.oldestAt))
      row.oldestAt = sample.observedAt;
  }
  add(totals.shared, sample.sharedBytes);
  add(totals.legacy, sample.legacyBytes);
  if (sample.unownedHomes && (sample.unownedHomes.measured || sample.unownedHomes.complete)) {
    add(totals.unownedHomes, sample.unownedHomes.bytes, sample.unownedHomes.complete);
    add(totals.idleUnownedHomes, sample.unownedHomes.idleBytes, sample.unownedHomes.complete);
  }
  const size = (s: typeof sample) =>
    (s.sharedBytes ?? 0) + (s.legacyBytes ?? 0) + (s.unownedHomes?.bytes ?? 0);
  coverage.samples.push(sample);
  coverage.samples.sort((a, b) => size(b) - size(a));
  if (coverage.samples.length > 20) {
    coverage.samples.pop();
    coverage.omitted++;
  }
}
const collector = z.enum(['worktrees', 'runner', 'docker', 'native']);
const cycle = z.object({
  collector,
  id,
  observedAt: timestamp,
  startedAt: timestamp.nullable(),
  endedAt: timestamp.nullable(),
  complete: z.boolean().nullable(),
  dryRun: z.boolean(),
  visited: count.nullable(),
  pending: count.nullable(),
  cursor: id.nullable(),
  retries: count.nullable(),
  interrupted: z.boolean().nullable(),
  oldestEligibleAt: timestamp.nullable(),
  removed: z
    .object({
      dependencies: count.optional(),
      worktrees: count.optional(),
      imageRefs: count.optional(),
      legacyCaches: count.optional(),
      sharedPrunes: count.optional(),
    })
    .nullable(),
  exclusiveFreedBytes: count.nullable(),
  netFreeBytesDelta: z.number().nullable(),
  estimatedImageBytes: count.nullable(),
  exclusiveLayerBytes: count.nullable(),
  buildCacheBytes: count.nullable(),
  reportedAllocationRemovedBytes: count.nullable(),
  concurrentWrites: z.literal('unknown'),
});
const actions = {
  'git-token': 'Verify provider credentials and installation access.',
  'git-network': 'Check DNS, TLS and allowed connections to the remote.',
  'git-permission': 'Check repository read access and remote configuration.',
  'git-local': 'Check Git metadata, writable space and locks.',
  'git-other': 'Verify origin and fetch using managed project access.',
  'local-work': 'Review local changes, stashes and ignored files with their owner.',
  'missing-proof': 'Verify the original dependency identity and trusted inventory.',
  active: 'Wait for the claim, lease or active preview to end.',
  ownership: 'Verify project, session and turn ownership.',
  'stopped-container': 'Check container ownership and current image references.',
  timeout: 'Check progress at the next bounded pass and inspect timeouts.',
  checkpoint: 'Verify journal availability and remaining space.',
  'native-receipt': 'Check host helper, timer and receipt freshness.',
  other: 'Inspect the protected collector report.',
};
type Reason = keyof typeof actions;
function reasonFor(raw: string): Reason {
  if (/timeout|timed out|deadline|interrupted|time limit/i.test(raw)) return 'timeout';
  if (/Retirement remote verification failed/i.test(raw)) {
    if (raw.includes('[token]')) return 'git-token';
    if (raw.includes('[network]')) return 'git-network';
    if (raw.includes('[permission]')) return 'git-permission';
    if (raw.includes('[local-git]')) return 'git-local';
    return 'git-other';
  }
  if (/stashes|local changes|ignored files|dependency differences/i.test(raw)) return 'local-work';
  if (/reference (missing|is unavailable)|receipt|trusted proof/i.test(raw))
    return /native host/i.test(raw) ? 'native-receipt' : 'missing-proof';
  if (/ownership|unsettled turns|unsettledWithoutSession|unknown owner/i.test(raw))
    return 'ownership';
  if (/claim|lease|\bheld\b|busy|in use|is active|runtime-not-idle/i.test(raw)) return 'active';
  if (/checkpoint|storage cycle/i.test(raw)) return 'checkpoint';
  return 'other';
}
const blocker = z.object({
  collector,
  reason: z.enum(Object.keys(actions) as Reason[]),
  nextCheck: z.string().max(120),
  project: id.nullable(),
  observedAt: timestamp,
  reports: count,
  objects: count.nullable(),
  samples: z.array(id).max(5),
  sampledBytes: count.nullable(),
  linkedBytes: count.nullable(),
  exclusiveBytes: count.nullable(),
  measuredObjects: count.nullable().optional(),
  unknownReason: z
    .enum(['runner-no-object-sizes', 'no-sample', 'partial-coverage', 'overlap', 'truncated'])
    .nullable()
    .optional(),
  exclusiveUnknown: z.literal('no-exclusive-block-proof').optional(),
  eligibleAt: timestamp.nullable(),
  retryAfter: timestamp.nullable(),
});
const image = z.object({
  id,
  bytes: count.nullable(),
  estimated: z.literal(true),
  stopped: z.boolean(),
  observedAt: timestamp,
});
export const evidenceSchema = z.object({
  cycles: z.array(cycle).max(4),
  blockers: z.array(blocker).max(100),
  largest: z.object({
    images: z.array(image).max(20),
    runner: z.array(runnerEntry).max(20),
    databaseBytes: count.nullable(),
    databaseObservedAt: timestamp,
    activeBuildkitBytes: count.nullable(),
    nativeBuildkitBytes: count.nullable(),
    buildkitObservedAt: timestamp.nullable(),
  }),
  omitted: z.object({
    images: count,
    runner: count,
    groups: count,
    sourceMayBeTruncated: z.boolean(),
  }),
});
type Coverage = {
  deferredProjects?: number | undefined;
  passEndedAt: string;
  sessionCursor: string | null;
  uniqueSessions: number;
  pendingSessions: number;
  retriedSessions: number;
  interrupted: boolean;
  oldestEligibleAt: string | null;
};
interface Report {
  worktrees?:
    | undefined
    | {
        observedAt: string;
        completed?: undefined | boolean;
        coverage?: undefined | Coverage;
        dryRun: boolean;
        usageComplete: boolean;
        dependenciesRemoved: number;
        worktreesRetired: number;
        comparedDependencyBytes?: undefined | number;
        cycle?:
          | undefined
          | {
              startedAt: string;
              dependenciesRemoved: number;
              worktreesRetired: number;
              dependencyBytesRemoved: number;
            };
        blockers: { path: string; reason: string }[];
        blockerUsage?:
          | undefined
          | {
              truncated: boolean;
              groups: {
                reports?: number | undefined;
                reason: string;
                sampledBytes: number;
                linkedBytes: number;
                measured: number;
                count: number;
              }[];
            };
      }
    | null;
  runnerCaches?: undefined | RunnerObservation | null;
  lastGc?:
    | undefined
    | {
        observedAt: string;
        endedAt?: undefined | string;
        imagesRemoved: number;
        errors: number;
        keptImageReasons: {
          imageId: string;
          containers: string[];
          size?: undefined | number;
          reason?: undefined | string;
        }[];
        freed?:
          | undefined
          | {
              estimatedImageBytes: number;
              exclusiveImageLayerBytes: number | null;
              measuredFreeBytesDelta: number | null;
              buildCacheBytes: number;
            };
      }
    | null;
  nativeBuildkit?:
    | undefined
    | {
        observedAt: string;
        dryRun: boolean;
        allocatedBytes: number | null;
        state?: undefined | string;
        blockers: string[];
        filesystemFreedBytes?: undefined | number | null;
        lastCompletedAt?: undefined | string;
      }
    | null;
  databaseBytes?: undefined | number | null;
  activeBuildkitBytes?: undefined | number | null;
}
type Collector = z.infer<typeof collector>;
function pass(
  source: Collector,
  at: string,
  startedAt: string | null,
  endedAt: string | null,
): z.infer<typeof cycle> {
  return {
    collector: source,
    id: evidenceId(source + ':' + (startedAt ?? at)),
    observedAt: at,
    startedAt,
    endedAt,
    complete: null,
    dryRun: false,
    visited: null,
    pending: null,
    cursor: null,
    retries: null,
    interrupted: null,
    oldestEligibleAt: null,
    removed: null,
    exclusiveFreedBytes: null,
    netFreeBytesDelta: null,
    estimatedImageBytes: null,
    exclusiveLayerBytes: null,
    buildCacheBytes: null,
    reportedAllocationRemovedBytes: null,
    concurrentWrites: 'unknown',
  };
}
// The projections describe overlapping observations. Never add allocations, apparent
// sizes or exclusive layer estimates to a filesystem free-space change.
export function storageEvidence(
  report: Report,
  observedAt = new Date().toISOString(),
): z.infer<typeof evidenceSchema> {
  const cycles: z.infer<typeof cycle>[] = [];
  const groups = new Map<string, { row: z.infer<typeof blocker>; ids: Set<string> }>();
  const record = (
    source: Collector,
    at: string,
    reason: Reason,
    object?: string,
    project?: string,
    times = 1,
  ) => {
    const key = [source, reason, project].join(':');
    let group = groups.get(key);
    if (!group) {
      group = {
        ids: new Set(),
        row: {
          collector: source,
          observedAt: at,
          project: project ?? null,
          reason,
          nextCheck: actions[reason],
          objects: null,
          reports: 0,
          samples: [],
          sampledBytes: null,
          linkedBytes: null,
          exclusiveBytes: null,
          measuredObjects: null,
          unknownReason: source === 'runner' ? 'runner-no-object-sizes' : 'no-sample',
          exclusiveUnknown: 'no-exclusive-block-proof',
          retryAfter: null,
          eligibleAt: null,
        },
      };
      groups.set(key, group);
    }
    group.row.reports += times;
    if (object) {
      group.ids.add(evidenceId(object));
      group.row.samples = [...group.ids].slice(0, 5);
      group.row.objects = group.ids.size;
    }
    return group.row;
  };
  const { worktrees: w, runnerCaches: r, lastGc: g, nativeBuildkit: n } = report;
  if (w) {
    const c = w.coverage;
    const row = pass(
      'worktrees',
      w.observedAt,
      w.cycle?.startedAt ?? w.observedAt,
      c?.passEndedAt ?? null,
    );
    row.complete = c?.deferredProjects || c?.interrupted ? false : (w.completed ?? null);
    row.dryRun = w.dryRun;
    if (c) {
      row.cursor = c.sessionCursor ? evidenceId(c.sessionCursor) : null;
      row.visited = c.uniqueSessions;
      row.pending = c.pendingSessions;
      row.retries = c.retriedSessions;
      row.interrupted = c.interrupted;
      row.oldestEligibleAt = c.oldestEligibleAt;
    }
    if (!w.dryRun) {
      row.removed = {
        worktrees: w.cycle?.worktreesRetired ?? w.worktreesRetired,
        dependencies: w.cycle?.dependenciesRemoved ?? w.dependenciesRemoved,
      };
      row.reportedAllocationRemovedBytes =
        w.cycle?.dependencyBytesRemoved ?? w.comparedDependencyBytes ?? null;
    }
    cycles.push(row);
    const occurrences = new Map<string, number>();
    const counts = new Map<string, Set<string>>();
    const byReason = new Map<Reason, Set<string>>();
    // A row's eligibleAt holds only when every object in it waits on a known date.
    const undated = new Set<{ eligibleAt: string | null }>();
    for (const b of w.blockers) {
      // Keyed as blockerUsage groups them: without a retention date.
      const text = withoutRetentionDate(b.reason);
      occurrences.set(text, (occurrences.get(text) ?? 0) + 1);
      const paths = counts.get(text) ?? new Set<string>();
      paths.add(b.path);
      counts.set(text, paths);
      const reason = reasonFor(b.reason);
      const row = record('worktrees', w.observedAt, reason, b.path);
      // The earliest end of a retention that holds a tree without a provable original.
      const ends = retentionEnd(b.reason);
      if (ends === undefined) undated.add(row);
      else if (row.eligibleAt === null || ends < row.eligibleAt) row.eligibleAt = ends;
      const keys = byReason.get(reason) ?? new Set<string>();
      keys.add(text);
      byReason.set(reason, keys);
    }
    // Counts include checkpointed paths, even when the pass list is empty.
    // Different reasons can cover the same object, so never add their sizes.
    for (const g of w.blockerUsage?.groups ?? []) {
      const reason = reasonFor(g.reason);
      const keys = byReason.get(reason) ?? new Set<string>();
      keys.add(g.reason);
      byReason.set(reason, keys);
    }
    for (const g of w.blockerUsage?.groups ?? []) {
      const reason = reasonFor(g.reason);
      const b = record('worktrees', w.observedAt, reason, undefined, undefined, 0);
      // Earlier passes' objects carry no date this pass can read.
      if ((counts.get(g.reason)?.size ?? 0) < g.count) undated.add(b);
      b.reports += Math.max(
        0,
        g.reports === undefined
          ? g.count - (counts.get(g.reason)?.size ?? 0)
          : g.reports - (occurrences.get(g.reason) ?? 0),
      );
      if (byReason.get(reason)?.size !== 1 || w.blockerUsage?.truncated) {
        b.unknownReason = w.blockerUsage?.truncated ? 'truncated' : 'overlap';
        if (w.blockerUsage?.truncated || counts.get(g.reason)?.size !== g.count) b.objects = null;
        continue;
      }
      b.objects = g.count;
      b.measuredObjects = g.measured;
      b.unknownReason = g.measured === g.count ? null : 'partial-coverage';
      if (g.measured === g.count) {
        b.sampledBytes = g.sampledBytes;
        b.linkedBytes = g.linkedBytes;
      }
    }
    for (const row of undated) row.eligibleAt = null;
  }
  if (r) {
    const c = r.coverage;
    const row = pass('runner', r.observedAt, r.observedAt, c?.endedAt ?? null);
    if (c) {
      row.visited = c.visited;
      row.pending = c.pending;
      row.cursor = c.cursor;
      row.retries = c.retried;
      row.interrupted = c.interrupted;
      row.complete = r.usageComplete && c.pending === 0 && !c.interrupted;
    }
    row.removed = { legacyCaches: r.legacyCachesRemoved, sharedPrunes: r.sharedCachesPruned };
    row.reportedAllocationRemovedBytes = r.removedBytes;
    cycles.push(row);
    for (const text of r.blockers) {
      const raw = /^Project ([a-zA-Z0-9._-]{1,128}): /.exec(text)?.[1];
      const project = raw ? evidenceId(raw) : undefined;
      const times = Number(/ reports=(\d{1,3})\b/.exec(text)?.[1] ?? 1);
      const b = record(
        'runner',
        r.observedAt,
        reasonFor(raw ? text.slice(raw.length + 10) : text),
        undefined,
        project,
        times,
      );
      b.retryAfter = c?.retryAfter.find((entry) => entry.project === project)?.at ?? null;
    }
  }
  const images: z.infer<typeof image>[] = [];
  if (g) {
    const row = pass('docker', g.observedAt, g.observedAt, g.endedAt ?? null);
    row.removed = { imageRefs: g.imagesRemoved };
    row.netFreeBytesDelta = g.freed?.measuredFreeBytesDelta ?? null;
    row.estimatedImageBytes = g.freed?.estimatedImageBytes ?? null;
    row.exclusiveLayerBytes = g.freed?.exclusiveImageLayerBytes ?? null;
    row.buildCacheBytes = g.freed?.buildCacheBytes ?? null;
    cycles.push(row);
    if (g.errors) record('docker', g.observedAt, 'other', undefined, undefined, g.errors);
    for (const entry of g.keptImageReasons) {
      const stopped = entry.reason === 'stopped-container' || entry.containers.length > 0;
      if (stopped) record('docker', g.observedAt, 'stopped-container', entry.imageId);
      images.push({
        id: evidenceId(entry.imageId),
        bytes: entry.size ?? null,
        estimated: true,
        stopped,
        observedAt: g.observedAt,
      });
    }
    images.sort((a, b) => (b.bytes ?? -1) - (a.bytes ?? -1));
  }
  if (n) {
    const row = pass(
      'native',
      n.observedAt,
      null,
      n.state === 'completed' ? (n.lastCompletedAt ?? null) : null,
    );
    row.complete = n.state ? n.state === 'completed' : null;
    row.dryRun = n.dryRun;
    if (!n.dryRun && n.state === 'completed')
      row.netFreeBytesDelta = n.filesystemFreedBytes ?? null;
    cycles.push(row);
    for (const reason of n.blockers) record('native', n.observedAt, reasonFor(reason));
  }
  return {
    cycles,
    blockers: [...groups.values()].slice(0, 100).map((group) => group.row),
    largest: {
      images: images.slice(0, 20),
      runner: r?.coverage?.samples ?? [],
      databaseBytes: report.databaseBytes ?? null,
      databaseObservedAt: observedAt,
      activeBuildkitBytes: report.activeBuildkitBytes ?? null,
      nativeBuildkitBytes: n?.allocatedBytes ?? null,
      buildkitObservedAt: n?.observedAt ?? null,
    },
    omitted: {
      images: Math.max(0, images.length - 20),
      runner: r?.coverage?.omitted ?? 0,
      groups: Math.max(0, groups.size - 100),
      sourceMayBeTruncated:
        [w?.blockers, r?.blockers, g?.keptImageReasons, n?.blockers].some(
          (list) => list?.length === 100,
        ) || w?.blockerUsage?.truncated === true,
    },
  };
}
