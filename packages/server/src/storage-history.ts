import { MaintenanceLoad } from './maintenance-load.js';
import { reportScopes } from './session-storage-usage.js';
import {
  category,
  appendPass,
  observation,
  progressJournal,
  progressView,
  view,
  buildOutlook,
  inventories,
  inventoryView,
  summarize,
  keepInventory,
  describeInventory,
} from './storage-progress.js';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { readBoundedJson } from './dependency-recovery.js';
import { atomicJson } from './preserved-dependencies.js';
import { capacitySchema, hostSchema, hostSamples, localSample } from './storage-headroom.js';
import { DataVolumeUsage } from './data-volume-usage.js';
import type { SessionStorage } from './session-storage.js';
import type { RunnerCacheStorage } from './runner-cache-storage.js';
import type { BuildStorage } from './build-storage.js';
import type { DockerGcReport } from './docker-gc.js';

const hour = 3600000,
  limit = 4 * 1024 * 1024;
const n = z.number().int().nonnegative();
const project = z.object({ project: z.string().regex(/^[a-f0-9]{16}$/), bytes: n });
const measurement = z.object({
  at: n,
  total: n,
  available: n,
  reserve: n,
  categories: z.partialRecord(category, n),
  projects: z.array(project).max(20),
  complete: z.boolean(),
  omitted: n.optional(),
  busy: z.boolean().optional(),
  attributed: z.boolean().optional(),
});
const slot = z.object({
  at: n,
  cycles: n,
  /** Rounds that visited every session but deferred or were interrupted on some:
   *  full coverage without completion. Each round counts once, never as a cycle. */
  coveredRounds: n.optional(),
  scan: measurement.optional(),
  cycleAt: n.optional(),
  firstCycleAt: n.optional(),
  passAt: n.optional(),
  passes: n.optional(),
  cacheAt: n.optional(),
  cacheRemoved: n.optional(),
  dockerAt: n.optional(),
  netDelta: z.number().int().optional(),
  removedTrees: n.optional(),
  removedDependencies: n.optional(),
  dependencyAllocation: n.optional(),
  partial: z.boolean().optional(),
});
export type Hour = z.infer<typeof slot>;
const journal = z.object({
  version: z.literal(1),
  progress: progressJournal.optional(),
  inventory: inventories.optional(),
  lastCycle: n.optional(),
  /** Cumulative totals of `lastCycle` already counted, and whether it completed. */
  lastCycleCounted: z
    .object({
      trees: n,
      dependencies: n,
      bytes: n,
      completed: z.boolean(),
      covered: z.boolean().optional(),
    })
    .optional(),
  volume: z.string().max(120),
  droppedAt: n.optional(),
  hours: z.array(slot).max(720),
});
const trend = z.object({
  state: z.enum(['insufficient', 'stale', 'stable', 'warning', 'growing', 'incomplete']),
  hoursToReserve: z.number().nonnegative().optional(),
  drivers: z.array(z.object({ category, growth: n })).max(5),
  projectGrowth: z.array(project).max(5),
});
const area = z
  .object({
    bytes: n,
    objects: z.array(z.object({ id: z.string().regex(/^[a-f0-9]{16}$/), bytes: n })).max(20),
    omitted: n,
  })
  .nullable();
const egressSchema = z.object({ observedAt: z.iso.datetime(), stages: area, releases: area });
async function egressUsage(now: number) {
  try {
    const sample = egressSchema.parse(
      await readBoundedJson('/run/verity-host-diagnostics/egress-storage.json', 8192),
    );
    const age = now - Date.parse(sample.observedAt);
    return age >= -5000 && age <= 120000 ? sample : null;
  } catch {
    return null;
  }
}
export const historySchema = z.object({
  observedAt: z.iso.datetime(),
  capacity: capacitySchema,
  egress: egressSchema.nullable(),
  host: z.array(hostSchema).max(5),
  hours: z.array(slot).max(720),
  trend,
  historyBytes: n.nullable(),
  issue: z.enum(['invalid', 'write', 'volume-changed', 'details-trimmed']).nullable(),
  droppedObservations: z.boolean(),
  stalled: z.boolean(),
  reserveAlert: z.boolean().nullable(),
  progress: progressView.optional(),
  inventory: inventoryView.optional(),
  build: z
    .object({ status: z.enum(['fits', 'shortfall', 'unknown']), shortfallBytes: n.nullable() })
    .optional(),
});
type Scan = z.infer<typeof measurement>;
export function forecast(hours: Hour[], now: number): z.infer<typeof trend> {
  const none = { drivers: [], projectGrowth: [] };
  const scans = hours.flatMap((h) => (h.scan ? [h.scan] : []));
  const last = scans.at(-1);
  if (!last) return { ...none, state: 'insufficient' };
  if (now - last.at > 24 * hour) return { ...none, state: 'stale' };
  if (!last.complete || last.busy || last.at > now) return { ...none, state: 'incomplete' };
  const window: Scan[] = [last];
  for (let i = scans.length - 2; i >= 0; i--) {
    const s = scans[i]!;
    if (
      !s.complete ||
      s.total !== last.total ||
      s.reserve !== last.reserve ||
      s.busy ||
      s.at >= window[0]!.at ||
      window[0]!.at - s.at > 30 * hour
    )
      break;
    window.unshift(s);
    if (window.length >= 3 && last.at - s.at >= 24 * hour) break;
  }
  const first = window[0]!;
  const drivers = category.options
    .map((key) => ({
      category: key,
      growth: (last.categories[key] ?? 0) - (first.categories[key] ?? 0),
    }))
    .filter((d) => d.growth > 0)
    .sort((a, b) => b.growth - a.growth)
    .slice(0, 5);
  const projectGrowth = (window.every((s) => s.attributed === true) ? last.projects : [])
    .flatMap((p) => {
      const before = first.projects.find((x) => x.project === p.project);
      return before && p.bytes > before.bytes
        ? [{ project: p.project, bytes: p.bytes - before.bytes }]
        : [];
    })
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 5);
  const base = { drivers, projectGrowth };
  const cycles = hours.filter(
    (h) =>
      (h.cycleAt ?? h.at) > first.at &&
      (h.firstCycleAt ?? h.cycleAt ?? h.at) <= last.at &&
      h.cycles > 0,
  );
  const duration = (last.at - first.at) / hour;
  if (window.length < 3 || duration < 24 || cycles.length < 2)
    return { ...base, state: 'insufficient' };
  if (window.some((s, i) => i > 0 && s.available >= window[i - 1]!.available))
    return { ...base, state: 'stable' };
  const hoursToReserve =
    (Math.max(0, last.available - last.reserve) * duration) / (first.available - last.available);
  return { ...base, state: hoursToReserve <= 168 ? 'warning' : 'growing', hoursToReserve };
}

type Sources = {
  root: string;
  build: BuildStorage | undefined;
  volume: DataVolumeUsage | undefined;
  sessions: SessionStorage | undefined;
  runner: RunnerCacheStorage | undefined;
  docker: () => DockerGcReport | undefined;
};
type Event = 'volume' | 'runner' | 'sessions' | 'docker';
export class StorageHistory {
  private state: z.infer<typeof journal> | undefined;
  private issue: z.infer<typeof historySchema>['issue'] = null;
  private bytes: number | null = null;
  private readonly file: string;
  private overflow = 0;
  private pending: ReturnType<StorageHistory['capture']>[] = [];
  private capture(event: Event) {
    const { root, build, volume, sessions, runner, docker } = this.sources;
    const session = event === 'sessions' ? sessions?.lastReport : undefined;
    const cache = event === 'runner' ? runner?.lastReport : undefined;
    const gc = event === 'docker' ? docker() : undefined;
    const v = event === 'volume' ? volume?.diagnostics() : undefined;
    const gap =
      !!v?.checkpointIssue ||
      (event === 'volume' && volume?.lastPassFailed) ||
      !!session?.blockers?.some((b) => b.reason === 'Cannot save storage cycle');
    const now = Date.now();
    const sample = localSample(root, build, null);
    const detail = event === 'volume' ? volume?.historySample(now) : undefined;
    const scan = detail?.scan?.volumeId === sample.id && !gap ? detail.scan : undefined;
    const failed =
      !!gap ||
      !!session?.blockers?.some(
        (b) => b.reason === 'Partial cycle: checkpoint capacity exceeded',
      ) ||
      (!!cache && runner?.checkpointFailed === true);
    const pass = observation(
      now,
      session,
      cache,
      scan,
      !!v?.round,
      failed,
      session
        ? (sessions?.resumeDelay ?? null)
        : cache
          ? (runner?.resumeDelay ?? null)
          : (detail?.delay ?? null),
      detail?.cursor,
      volume?.passStarted,
      event === 'volume' && volume?.lastPassFailed === true,
    );
    return {
      ...sample,
      now,
      pass,
      scope: session ? reportScopes.get(session) : cache ? runner?.scope : undefined,
      inventory: scan
        ? summarize(
            scan,
            !!v?.round || failed,
            sample.disk.total,
            !sample.disk.pressure || !!sample.disk.pressure.active,
          )
        : undefined,
      gap,
      session:
        !gap && session
          ? {
              observedAt: session.observedAt,
              endedAt: session.coverage?.passEndedAt,
              dryRun: session.dryRun,
              finished:
                session.completed ||
                session.blockers?.some(
                  (b) => b.reason === 'Partial cycle: checkpoint capacity exceeded',
                ),
              covered: session.completed,
              completed:
                session.completed &&
                !session.coverage?.deferredProjects &&
                !session.coverage?.interrupted,
              cycle: session.cycle && { ...session.cycle },
            }
          : undefined,
      cache: cache && {
        endedAt: cache.coverage?.endedAt,
        observedAt: cache.observedAt,
        removedBytes: cache.removedBytes,
      },
      gc: gc && {
        endedAt: gc.endedAt,
        observedAt: gc.observedAt,
        measuredFreeBytesDelta: gc.measuredFreeBytesDelta,
      },
      v: gap ? undefined : v,
    };
  }
  private flight: Promise<void> | undefined;
  constructor(private readonly sources: Sources) {
    this.file = join(sources.root, 'storage-history.json');
    for (const key of ['volume', 'runner', 'sessions'] as const) {
      const target = sources[key];
      if (target)
        target.onPass = () => {
          void this.record(key);
        };
    }
  }
  async stop() {
    await this.flight;
  }
  record(event: Event) {
    try {
      if (this.pending.length >= 64) {
        this.overflow = Date.now();
        return this.flight ?? Promise.resolve();
      }
      this.pending.push(this.capture(event));
    } catch {
      this.overflow = Date.now();
      this.issue = 'write';
      return Promise.resolve();
    }
    return (this.flight ??= this.drain());
  }
  private async drain() {
    try {
      while (this.pending.length) {
        const event = this.pending.shift()!;
        try {
          await this.append(event);
        } catch {
          this.overflow = Date.now();
          this.issue = 'write';
        }
      }
    } finally {
      this.flight = undefined;
    }
  }
  private loading: Promise<void> | undefined;
  private async load(id: string) {
    while (this.loading) await this.loading;
    if (this.state?.volume === id) return;
    this.loading = this.restore(id).finally(() => {
      this.loading = undefined;
    });
    await this.loading;
  }
  private async restore(id: string) {
    this.bytes = null;
    if (this.state?.volume === id) return;
    if (this.state) this.issue = 'volume-changed';
    else
      try {
        const saved = journal.parse(await readBoundedJson(this.file, limit));
        if (
          saved.volume === id &&
          saved.hours.every(
            (h, i) =>
              h.at % hour === 0 && h.at <= Date.now() && (!i || h.at > saved.hours[i - 1]!.at),
          )
        ) {
          this.bytes = (await lstat(this.file)).blocks * 512;
          this.state = saved;
          return;
        }
        this.issue = saved.volume === id ? 'invalid' : 'volume-changed';
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.issue = 'invalid';
      }
    this.state = { version: 1, volume: id, hours: [] };
  }
  private async append({
    now,
    pass,
    scope,
    inventory,
    id,
    disk,
    gap,
    session,
    cache,
    gc,
    v,
  }: ReturnType<StorageHistory['capture']>) {
    const { root, build } = this.sources;
    this.issue = null;
    if (localSample(root, build, null).id !== id) throw new Error('Volume changed');
    await this.load(id);
    const end = session?.endedAt ?? cache?.endedAt ?? gc?.endedAt;
    const finished = end ? Date.parse(end) : now;
    const at = Math.floor(Math.min(now, finished) / hour) * hour;
    if (at <= now - 720 * hour) return;
    const state = this.state!;
    if (gap || this.overflow)
      state.droppedAt = Math.max(state.droppedAt ?? 0, this.overflow, gap ? now : 0);
    if (state.droppedAt && state.droppedAt <= now - 720 * hour) {
      delete state.droppedAt;
      this.overflow = 0;
    }
    state.hours = state.hours.filter((h) => h.at > now - 720 * hour && h.at <= now);
    if (pass)
      appendPass(
        (state.progress ??= { passes: [], scopes: {} }),
        pass,
        scope,
        state.droppedAt ?? 0,
      );
    if (inventory) keepInventory((state.inventory ??= {}), inventory);
    const existing = state.hours.find((h) => h.at === at);
    const row: Hour = existing ?? { at, cycles: 0 };
    if (!existing) {
      state.hours.push(row);
      state.hours.sort((a, b) => a.at - b.at);
    }

    if (session && !session.dryRun) {
      const key = Date.parse(session.observedAt);
      if (key > Math.max(0, ...state.hours.map((h) => h.passAt ?? 0))) {
        row.passAt = key;
        row.passes = (row.passes ?? 0) + 1;
        row.partial = !session.completed;
        const cycle = Date.parse(session.cycle?.startedAt ?? session.observedAt);
        // Continuation passes share their cycle's start and report its
        // cumulative totals. Each finished pass adds only what grew since the
        // last counted pass of the same cycle, and the cycle counts once, when
        // a pass completes it: a cut-short pass must not hide the rest.
        if (session.finished && session.cycle && cycle >= (state.lastCycle ?? 0)) {
          const same = cycle === state.lastCycle;
          const prior =
            same && state.lastCycleCounted
              ? state.lastCycleCounted
              : { trees: 0, dependencies: 0, bytes: 0, completed: false };
          const totals = {
            trees: session.cycle.worktreesRetired,
            dependencies: session.cycle.dependenciesRemoved,
            bytes: session.cycle.dependencyBytesRemoved,
          };
          state.lastCycle = cycle;
          if (session.completed && !prior.completed) {
            row.cycles++;
            row.cycleAt = session.endedAt ? Date.parse(session.endedAt) : now;
            row.firstCycleAt ??= row.cycleAt;
          } else if (session.covered && !session.completed && !prior.completed && !prior.covered)
            row.coveredRounds = (row.coveredRounds ?? 0) + 1;
          row.removedTrees = (row.removedTrees ?? 0) + Math.max(0, totals.trees - prior.trees);
          row.removedDependencies =
            (row.removedDependencies ?? 0) + Math.max(0, totals.dependencies - prior.dependencies);
          row.dependencyAllocation =
            (row.dependencyAllocation ?? 0) + Math.max(0, totals.bytes - prior.bytes);
          state.lastCycleCounted = {
            trees: Math.max(totals.trees, prior.trees),
            dependencies: Math.max(totals.dependencies, prior.dependencies),
            bytes: Math.max(totals.bytes, prior.bytes),
            completed: prior.completed || session.completed === true,
            covered: prior.covered === true || session.covered === true,
          };
        }
      }
    }

    if (
      cache &&
      Date.parse(cache.observedAt) > Math.max(0, ...state.hours.map((h) => h.cacheAt ?? 0))
    ) {
      row.cacheAt = Date.parse(cache.observedAt);
      row.cacheRemoved = (row.cacheRemoved ?? 0) + cache.removedBytes;
    }

    if (gc && Date.parse(gc.observedAt) > Math.max(0, ...state.hours.map((h) => h.dockerAt ?? 0))) {
      row.dockerAt = Date.parse(gc.observedAt);
      if (gc.measuredFreeBytesDelta !== undefined)
        row.netDelta = (row.netDelta ?? 0) + gc.measuredFreeBytesDelta;
    }

    const sample = v?.complete;
    if (
      sample?.volumeId === id &&
      !v?.round &&
      Date.parse(sample.observedAt) > Math.max(0, ...state.hours.map((h) => h.scan?.at ?? 0))
    ) {
      const projects = sample.attribution?.projects ?? [];
      row.scan = measurement.parse({
        at: Date.parse(sample.observedAt),
        total: disk.total,
        available: disk.available,
        reserve: disk.pressure?.reserveBytes ?? 0,
        complete:
          !!disk.pressure && !sample.unreadable && !sample.approximate && !v?.checkpointIssue,
        busy: !!disk.pressure?.active,
        attributed: sample.attribution?.complete === true,
        categories: sample.categories,
        projects: [...projects].sort((a, b) => b.bytes - a.bytes).slice(0, 20),
        omitted: Math.max(0, projects.length - 20) + (sample.attribution?.omittedProjects ?? 0),
      });
    }
    if (localSample(root, build, null).id !== id) throw new Error('Volume changed');
    if (
      Buffer.byteLength(JSON.stringify(state)) > limit ||
      disk.available < limit + (disk.pressure?.reserveBytes ?? 0)
    ) {
      for (const h of state.hours)
        if (h.scan) {
          h.scan.omitted = (h.scan.omitted ?? 0) + h.scan.projects.length;
          h.scan.projects = [];
        }
      this.issue = 'details-trimmed';
    }
    const size = Buffer.byteLength(JSON.stringify(state));
    if (size > limit || size > disk.available) throw new Error('History budget exceeded');
    await atomicJson(this.file, state);
    this.bytes = (await lstat(this.file)).blocks * 512;
  }
  async snapshot() {
    try {
      const { root, build, volume } = this.sources;
      const v = volume?.diagnostics(),
        s = v?.complete;
      const id = localSample(root, build, null).id;
      await this.load(id);
      const allocated =
        s?.volumeId === id && v?.checkpointBytes !== undefined
          ? Object.values(s.categories).reduce((a, b) => a + b, 0) + v.checkpointBytes
          : null;
      const sample = localSample(root, build, allocated);
      if (sample.id !== id) return;
      const now = Date.now();
      const hours = this.state!.hours.filter((h) => h.at > now - 720 * hour);
      const gap = Math.max(this.overflow, this.state!.droppedAt ?? 0);
      const dropped = gap > now - 720 * hour;
      const trend = forecast(dropped ? hours.filter((h) => h.at > gap) : hours, now);
      const host = hostSamples(sample.disk);
      const reserveAlert =
        host.some((r) => (r.headroom ?? 0) < 0 || (r.inodeHeadroom ?? 0) < 0) ||
        sample.disk.belowReserve === true
          ? true
          : host.length === 5 && sample.disk.belowReserve === false
            ? false
            : null;
      return historySchema.parse({
        observedAt: new Date(now).toISOString(),
        capacity: sample.disk,
        egress: await egressUsage(now),
        host,
        hours,
        droppedObservations: dropped,
        trend:
          dropped && trend.state === 'insufficient'
            ? { state: 'incomplete', drivers: [], projectGrowth: [] }
            : trend,
        historyBytes: this.bytes,
        issue: this.issue,
        stalled: !!v?.round && now - Date.parse(v.round.startedAt) > 24 * hour,
        reserveAlert,
        build: buildOutlook(sample.disk.afterEstimatedBuild),
        progress: view(this.state!.progress, now, gap),
        inventory: describeInventory(this.state!.inventory, now, gap),
      });
    } catch {
      return undefined;
    }
  }
}

export function trackStorage(
  root: string | undefined,
  build: Sources['build'],
  listProjects: ConstructorParameters<typeof DataVolumeUsage>[0]['listProjects'],
  sessions: Sources['sessions'],
  runner: Sources['runner'],
  docker: Sources['docker'],
) {
  const volumeUsage =
    root && listProjects
      ? new DataVolumeUsage({
          root,
          persist: true,
          listProjects,
          // Only this Server's builds: without build storage there is no build signal.
          load: new MaintenanceLoad({ builds: () => build?.buildActive() }),
        })
      : undefined;
  return {
    volumeUsage,
    history: root
      ? new StorageHistory({ root, build, volume: volumeUsage, sessions, runner, docker })
      : undefined,
  };
}
