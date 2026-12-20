import { z } from 'zod';
import { evidenceId } from './storage-evidence.js';
import type { SessionStorageReport } from './session-storage.js';
import type { RunnerObservation } from './storage-evidence.js';
import type { DataVolumeBreakdown } from './data-volume-usage.js';

const n = z.number().int().nonnegative(),
  id = z.string().regex(/^[a-f0-9]{16}$/);
const collector = z.enum(['worktrees', 'runner', 'volume']);
const pass = z.object({
  collector,
  cycle: id,
  pass: id,
  at: n,
  started: n,
  due: n.nullable(),
  cursor: id.nullable(),
  total: n.nullable(),
  visited: n,
  pending: n.nullable(),
  deferred: n.nullable(),
  retries: n.nullable(),
  managedFirstVisits: n.nullable(),
  retryOverlap: n.nullable(),
  untouched: n.nullable(),
  stop: z.enum([
    'complete',
    'budget',
    'interrupted',
    'checkpoint',
    'deferred',
    'incomplete',
    'unavailable',
  ]),
  roundVisited: n.nullable(),
  roundPending: n.nullable(),
  scopeKnown: z.boolean(),
  resume: z.enum(['timer', 'maintenance', 'none', 'unknown']),
  misses: n,
  progress: z.enum(['advanced', 'unchanged', 'unknown']),
  retryAt: n.nullable(),
});
type Pass = z.infer<typeof pass>;
const scope = z.object({ done: z.array(id).max(1024), open: z.array(id).max(1024) });
export type Scope = z.infer<typeof scope>;
export const progressJournal = z.object({
  passes: z.array(pass).max(96),
  scopes: z.partialRecord(collector, scope),
});
type Log = z.infer<typeof progressJournal>;
export const progressView = z
  .array(
    pass.extend({
      status: z.enum(['complete', 'waiting', 'overdue', 'partial', 'stalled', 'gap', 'advanced']),
    }),
  )
  .max(96);
export function view(log: Log | undefined, now: number, gap: number) {
  return (log?.passes ?? []).map((p, i, all) => {
    const current = !all.slice(i + 1).some((q) => q.collector === p.collector);
    const status =
      p.stop === 'complete'
        ? 'complete'
        : p.stop === 'checkpoint' || p.stop === 'unavailable' || (current && gap >= p.at)
          ? 'gap'
          : p.misses >= 2
            ? 'stalled'
            : current && p.due !== null
              ? now > p.due
                ? 'overdue'
                : 'waiting'
              : p.progress === 'advanced'
                ? 'advanced'
                : 'partial';
    return { ...p, status };
  });
}
export function observation(
  at: number,
  session?: SessionStorageReport,
  runner?: RunnerObservation,
  scan?: DataVolumeBreakdown,
  partial = false,
  failed = false,
  delay: number | null = null,
  cursor: string | null = null,
  volumeStarted?: number,
  unavailable = false,
) {
  const c = session?.coverage,
    r = runner?.coverage;
  if (session?.dryRun || (!session && !runner && !scan && !failed)) return;
  const source = session ? 'worktrees' : runner ? 'runner' : 'volume';
  const start =
    session?.observedAt ?? runner?.observedAt ?? new Date(volumeStarted || at).toISOString();
  const started = Date.parse(start);
  const cycle = evidenceId(source + ':' + (session?.cycle?.startedAt ?? scan?.startedAt ?? start));
  const total = session?.sessions?.total ?? r?.total ?? (!partial && scan ? scan.entries : null);
  const visited = c?.uniqueSessions ?? r?.visited ?? scan?.entries ?? 0;
  const pending = c?.pendingSessions ?? r?.pending ?? (!partial && scan ? 0 : null);
  const overlap =
    c && total !== null && pending !== null ? Math.max(0, visited + pending - total) : null;
  const deferred = c?.deferredProjects ?? r?.deferred ?? null;
  const finished = session
    ? session.completed && !c?.deferredProjects && !c?.interrupted
    : runner
      ? runner.usageComplete && pending === 0 && !r?.interrupted
      : !partial && !!scan && !scan.unreadable && !scan.approximate;
  const stop: Pass['stop'] = unavailable
    ? 'unavailable'
    : failed
      ? 'checkpoint'
      : finished
        ? 'complete'
        : c?.interrupted || r?.interrupted
          ? 'interrupted'
          : deferred
            ? 'deferred'
            : partial || (session && !session.completed)
              ? 'budget'
              : 'incomplete';
  const row: Pass = {
    collector: source,
    cycle,
    pass: evidenceId(source + '/' + start),
    started,
    at,
    stop,
    due: delay !== null && delay > 0 && stop !== 'complete' ? at + delay : null,
    cursor: c?.sessionCursor ? evidenceId(c.sessionCursor) : (r?.cursor ?? cursor),
    total,
    visited,
    pending,
    deferred,
    retries: c?.retriedSessions ?? r?.retried ?? null,
    managedFirstVisits: session?.cycle?.sessionsVisited ?? null,
    retryOverlap: overlap,
    untouched: c && total !== null ? Math.max(0, total - visited) : null,
    roundVisited: null,
    roundPending: null,
    scopeKnown: false,
    resume:
      finished && !failed
        ? 'none'
        : delay !== null && delay > 0
          ? 'timer'
          : failed
            ? 'unknown'
            : 'maintenance',
    misses: 0,
    progress: 'unknown',
    retryAt: r?.retryAfter?.length ? Math.min(...r.retryAfter.map((x) => Date.parse(x.at))) : null,
  };
  return row;
}
export function appendPass(log: Log, p: Pass, current: Scope | undefined, gap: number) {
  const kind = p.collector;
  const prev = log.passes.findLast((x) => x.collector === kind);
  if (
    prev &&
    (prev.started >= p.started ||
      (kind !== 'runner' && prev.stop === 'complete' && p.cycle === prev.cycle))
  )
    return false;
  const old = log.scopes[kind];
  p.scopeKnown =
    !!current || (kind === 'volume' && p.stop !== 'checkpoint' && p.stop !== 'unavailable');
  if (current) {
    if (
      kind === 'runner' &&
      prev &&
      prev.at > gap &&
      prev.stop !== 'complete' &&
      prev.stop !== 'checkpoint' &&
      old &&
      prev.roundPending !== 0
    ) {
      const seen = new Set(old.done);
      current = {
        done: [...current.done, ...current.open.filter((x) => seen.has(x))],
        open: current.open.filter((x) => !seen.has(x)),
      };
    }
    p.roundVisited = current.done.length;
    p.roundPending = current.open.length;
  }
  if (
    prev &&
    prev.at > gap &&
    prev.roundPending !== 0 &&
    prev.stop !== 'complete' &&
    kind === 'runner' &&
    prev.stop !== 'checkpoint'
  )
    p.cycle = prev.cycle;
  if (
    prev &&
    p.cycle === prev.cycle &&
    prev.at > gap &&
    p.stop !== 'checkpoint' &&
    prev.stop !== 'checkpoint'
  ) {
    if (kind === 'volume') {
      if (p.visited > prev.visited) p.progress = 'advanced';
      else if (p.visited === prev.visited && p.cursor === prev.cursor) p.progress = 'unchanged';
    } else if (old && current) {
      const done = new Set(current.done),
        open = new Set(current.open);
      if (old.open.some((k) => done.has(k))) p.progress = 'advanced';
      else if (old.open.length && old.open.every((k) => open.has(k))) p.progress = 'unchanged';
      else if (
        !old.open.length &&
        !current.open.length &&
        p.cursor === prev.cursor &&
        p.pending === prev.pending
      )
        p.progress = 'unchanged';
    }
    if (
      p.progress === 'unchanged' &&
      prev.retryAt !== null &&
      p.started < prev.retryAt &&
      p.deferred === p.pending
    )
      p.progress = 'unknown';
    // A scheduled maintenance pass may be brought forward by disk pressure.
    // Only actual pass events count. Reading the history never increments misses.
    if (
      p.stop !== 'complete' &&
      p.progress === 'unchanged' &&
      (prev.due !== null || prev.resume === 'maintenance')
    ) {
      if (p.started >= (prev.due ?? prev.at)) {
        p.misses = prev.misses + 1;
      } else {
        p.misses = prev.misses;
      }
    }
  }
  // One out-of-range value must not fail the whole history append: the
  // record keeps its other observations and this pass is left out.
  const parsed = pass.safeParse(p);
  if (!parsed.success) return false;
  if (current) log.scopes[kind] = current;
  else delete log.scopes[kind];
  log.passes.push(parsed.data);
  const same = log.passes.filter((q) => q.collector === kind);
  if (same.length > 32) log.passes.splice(log.passes.indexOf(same[0]!), 1);
  return true;
}
export function buildOutlook(bytes: number | null) {
  return {
    status: bytes === null ? 'unknown' : bytes < 0 ? 'shortfall' : 'fits',
    shortfallBytes: bytes === null ? null : Math.max(0, -bytes),
  };
}
export const category = z.enum([
  'dependencies',
  'preservedDependencies',
  'dependencyStore',
  'packageCache',
  'toolCaches',
  'sources',
  'git',
  'sessionHomes',
  'turns',
  'runnerState',
  'knowledge',
  'documentArchives',
  'backups',
  'buildStorage',
  'unknown',
]);
const bytes = z.partialRecord(category, n);
const inventory = z.object({
  at: n,
  started: n,
  entries: n,
  unreadable: n,
  approximate: z.boolean(),
  complete: z.boolean(),
  attributed: z.boolean(),
  categories: bytes,
  sharedBytes: n,
  unassignedBytes: n.nullable(),
  omitted: n,
  projects: z.array(z.object({ project: id, bytes: n, categories: bytes })).max(20),
  remainderBytes: n.nullable(),
  capacity: n,
  busy: z.boolean(),
});
export const inventories = z.object({
  complete: inventory.optional(),
  baseline: inventory.optional(),
  partial: inventory.optional(),
});
type Inventory = z.infer<typeof inventory>;
export function summarize(
  scan: DataVolumeBreakdown,
  partial: boolean,
  capacity: number,
  busy: boolean,
) {
  const a = scan.attribution;
  const complete = !partial && !scan.unreadable && !scan.approximate;
  // An out-of-range value leaves this sample out instead of failing the
  // whole history record.
  const parsed = inventory.safeParse({
    at: Date.parse(scan.observedAt),
    started: Date.parse(scan.startedAt),
    entries: scan.entries,
    unreadable: scan.unreadable,
    approximate: scan.approximate,
    complete,
    attributed: a?.complete === true,
    categories: scan.categories,
    sharedBytes: scan.sharedBytes,
    unassignedBytes: a?.unassignedBytes ?? null,
    omitted: (a?.omittedProjects ?? 0) + Math.max(0, (a?.projects.length ?? 0) - 20),
    projects: a?.projects.slice(0, 20) ?? [],
    remainderBytes: complete ? 0 : null,
    capacity,
    busy,
  });
  return parsed.success ? parsed.data : undefined;
}
export function keepInventory(state: z.infer<typeof inventories>, sample: Inventory) {
  if (sample.at <= (state.complete?.at ?? 0) || sample.at < (state.partial?.at ?? 0)) return;
  if (!sample.complete) {
    state.partial = sample;
    return;
  }
  state.baseline = state.complete;
  state.complete = sample;
  delete state.partial;
}
const dated = inventory.extend({ ageMs: n });
const delta = z.partialRecord(category, z.number().int());
export const inventoryView = z.object({
  complete: dated.nullable(),
  partial: dated.nullable(),
  growth: z
    .object({
      from: n,
      to: n,
      categories: delta,
      projects: z
        .array(z.object({ project: id, bytes: z.number().int(), categories: delta }))
        .max(20)
        .nullable(),
    })
    .nullable(),
});
export function describeInventory(
  state: z.infer<typeof inventories> | undefined,
  now: number,
  gap: number,
) {
  const { baseline: b, complete: c, partial: p } = state ?? {};
  const age = (s?: Inventory) => (s ? { ...s, ageMs: Math.max(0, now - s.at) } : null);
  const diff = (a: Partial<Record<string, number>>, b: Partial<Record<string, number>>) =>
    Object.fromEntries(
      [...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [
        k,
        (a[k] ?? 0) - (b[k] ?? 0),
      ]),
    );
  const growth =
    b &&
    c &&
    b.complete &&
    c.complete &&
    b.at > gap &&
    b.at < c.at &&
    c.at <= now &&
    c.at - b.at <= 30 * 3600000 &&
    b.capacity === c.capacity &&
    !b.busy &&
    !c.busy
      ? {
          from: b.at,
          to: c.at,
          categories: diff(c.categories, b.categories),
          projects:
            b.attributed && c.attributed
              ? c.projects.flatMap((x) => {
                  const before = b.projects.find((y) => y.project === x.project);
                  return before
                    ? [
                        {
                          project: x.project,
                          bytes: x.bytes - before.bytes,
                          categories: diff(x.categories, before.categories),
                        },
                      ]
                    : [];
                })
              : null,
        }
      : null;
  return { complete: age(c), partial: age(p), growth };
}
