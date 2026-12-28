import { reviewReceipts, type Selection } from './checkout-approval.js';

import {
  inspectCandidate,
  reviewItem,
  type Candidate,
  type RemoteHead,
} from './checkout-review.js';
import { lstat } from 'node:fs/promises';
import { sampleUsage } from './session-storage-usage.js';
import { CONTROL_PLANE_PROJECT_ID } from './control-plane-project.js';
import { createHash } from 'node:crypto';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { DataVolumeBreakdown } from './data-volume-usage.js';
import type { Database } from '@verity/store';
import { sql, type Kysely } from 'kysely';
import { z } from 'zod';
import { reason } from './deletion-diagnostics.js';
import { inspectClone } from './checkout-inventory.js';
import { backupLifecycle } from './backup/lifecycle.js';
import { purgeRetired } from './checkout-purge.js';
import { legacySessionCodePath } from './project-code.js';
import type { SessionStorageReport } from './session-storage.js';

const count = z.number().int().nonnegative();
const id = z.string().regex(/^[a-f0-9]{16}$/);
const ownership = z.enum(['existing', 'pending', 'extra', 'retained', 'unknown']);
const project = z.object({
  project: id.nullable(),
  outsideCloneInventory: z.boolean().optional(),
  pending: count,
  unmatchedPending: count,
  reasons: z.array(z.object({ reason, count })).max(reason.options.length),
  groups: z
    .array(z.object({ owner: ownership, count, measured: count, exclusiveBytes: count.nullable() }))
    .max(5),
  incomplete: z.boolean(),
});
const ranked = z.object({
  sources: count.nullable(),
  dependencies: count.nullable(),
  linked: count.nullable(),
});
const entry = z.object({
  project: id,
  checkout: id,
  layout: z.enum(['session', 'repository']),
  rankedBytes: ranked,
  owner: ownership,
  conflict: z.boolean(),
  modifiedAt: count.nullable(),
  registered: z.boolean().nullable(),
  locked: z.boolean().nullable(),
  reason: reason.nullable(),
  retryAt: count.nullable(),
  exclusiveBytes: count.nullable(),
});
export const checkoutDiagnosticsSchema = z.object({
  observedAt: count,
  rankedAt: count.nullable(),
  sampledAt: count.nullable(),
  incomplete: z.boolean(),
  // Ownership records themselves are missing or invalid, so `unknown` proves
  // nothing. A clone that could not be read only hides checkouts.
  claimsIncomplete: z.boolean().optional(),
  projects: z.array(project).max(129),
  entries: z.array(entry).max(1024),
  unmatched: z
    .array(z.object({ project: id, registration: id, locked: z.boolean().nullable() }))
    .max(1024),
});
type Report = z.infer<typeof checkoutDiagnosticsSchema>;
// Use the same keys as VolumeAttribution so Control can join the two reports.
const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 16);
const hash = (...keys: string[]) => digest(JSON.stringify(keys));
const limit = 5000;
export function cloneName(p: {
  id: string;
  owner: string;
  repo: string;
  clone_dir: string | null;
}) {
  return p.id === CONTROL_PLANE_PROJECT_ID ? p.id : (p.clone_dir ?? p.owner + '-' + p.repo);
}
async function snapshot(db: Kysely<Database>) {
  return db.transaction().setIsolationLevel('repeatable read').execute(readClaims);
}
async function readClaims(tx: Kysely<Database>) {
  return {
    projects: await tx
      .selectFrom('projects')
      .select(['id', 'owner', 'repo', 'clone_dir'])
      // Installation-only picker entries have no provisioned clone. Filter
      // before applying the project cap. Session claims remain global.
      .where((eb) =>
        eb.or([
          eb('kind', '!=', 'github'),
          eb('state', '!=', 'absent'),
          eb('overview_visible', '=', true),
          eb('clone_dir', 'is not', null),
        ]),
      )
      .orderBy('id')
      .limit(129)
      .execute(),
    sessions: await tx
      .selectFrom('sessions')
      .select(['session_id', 'worktree', 'project_id'])
      .limit(limit + 1)
      .execute(),
    reservations: await tx
      .selectFrom('checkout_reservations as r')
      .select(['r.worktree', 'r.session_id', 'r.project_id'])
      // Allocation takes minutes. A crash leaves its reservation behind for
      // good, and honoring that forever would keep the checkout from review.
      .where((eb) =>
        eb.or([
          eb('r.created_at', '>', sql<Date>`now() - interval '1 day'`),
          eb.exists(
            eb
              .selectFrom('sessions as s')
              .select('s.session_id')
              .whereRef('s.session_id', '=', 'r.session_id'),
          ),
        ]),
      )
      .limit(limit + 1)
      .execute(),
    moves: await tx
      .selectFrom('session_moves')
      .select([
        'session_id',
        'source_project_id',
        'source_worktree',
        'target_project_id',
        'target_worktree',
      ])
      .select((eb) => eb('result_json', 'is', null).as('prepared'))
      .limit(limit + 1)
      .execute(),
    repositories: await tx
      .selectFrom('project_repositories')
      .select(['id', 'project_id'])
      .limit(limit + 1)
      .execute(),
    extras: await tx
      .selectFrom('session_repository_workspaces as w')
      .select(['w.project_id', 'w.session_id', 'w.worktree', 'w.repository_id'])
      .limit(limit + 1)
      .execute(),
    pending: await tx
      .selectFrom('session_deletions')
      .where('cleanup_pending', '=', true)
      .select(['session_id', 'worktree', 'payload'])
      .limit(limit + 1)
      .execute(),
  };
}
type Snapshot = Awaited<ReturnType<typeof snapshot>>;
type Claim = {
  project: string | null;
  owner: 'existing' | 'extra' | 'pending' | 'retained';
  reason?: z.infer<typeof reason>;
  retryAt?: number | null;
  pendingId?: string;
};
const payload = z.object({
  session: z.object({
    sessionId: z.string(),
    projectId: z.string().nullable(),
    worktree: z.string(),
  }),
  reason: reason.catch('unknown'),
  retryAt: count.nullable().catch(null),
});
function parse(value: string) {
  try {
    return payload.safeParse(JSON.parse(value)).data;
  } catch {
    return undefined;
  }
}
export async function buildCheckoutReport(
  root: string | undefined,
  data: Snapshot,
  inventory?: Pick<SessionStorageReport, 'samples' | 'observedAt'>,
  now = Date.now(),
  volume?: Pick<DataVolumeBreakdown, 'startedAt' | 'observedAt' | 'attribution'> | null,
  candidates?: Candidate[],
  targetProject?: string,
): Promise<Report> {
  const rankedStart = Date.parse(volume?.startedAt ?? '');
  const rankedAt = Date.parse(volume?.observedAt ?? '');
  const largest = new Map(volume?.attribution?.largest.map((object) => [object.id, object]));
  const sampledAt = Date.parse(inventory?.observedAt ?? '');
  const truncated =
    data.sessions.length > limit ||
    data.reservations.length > limit ||
    data.moves.length > limit ||
    data.extras.length > limit ||
    data.repositories.length > limit ||
    data.pending.length > limit ||
    data.projects.length > 128;
  const report: Report = {
    observedAt: now,
    rankedAt: Number.isFinite(rankedAt) ? rankedAt : null,
    sampledAt: Number.isFinite(sampledAt) ? sampledAt : null,
    incomplete: truncated,
    claimsIncomplete: truncated,
    projects: [],
    entries: [],
    unmatched: [],
  };
  const claims = new Map<string, Claim[]>();
  function record(path: string, claim: Claim) {
    const key = resolve(path);
    const list = claims.get(key) ?? [];
    list.push(path === key ? claim : { ...claim, project: null });
    claims.set(key, list);
  }
  const live = new Map(data.sessions.map((s) => [s.session_id, s.project_id]));
  for (const s of data.sessions) {
    record(s.worktree, { project: s.project_id, owner: 'existing' });
    const sibling = legacySessionCodePath(s.worktree, s.session_id);
    if (sibling) record(sibling, { project: s.project_id, owner: 'extra' });
  }
  // The destination is reserved while a move is prepared. Once committed,
  // the source is deliberately retained for work that was not transferred.
  for (const move of data.moves) {
    const worktree = move.prepared ? move.target_worktree : move.source_worktree;
    const claim = {
      project: move.prepared ? move.target_project_id : move.source_project_id,
      owner: 'retained',
    } as const;
    record(worktree, claim);
    const sibling = legacySessionCodePath(worktree, move.session_id);
    // A converted session moved into its own sibling, which it claims itself.
    if (sibling && resolve(sibling) !== resolve(move.target_worktree)) record(sibling, claim);
  }
  for (const claim of data.reservations)
    record(claim.worktree, { project: claim.project_id, owner: 'retained' });
  const projects = new Map<string | null, z.infer<typeof project>>();
  const roots = new Map<string, string[]>();
  function group(key: string | null) {
    let item = projects.get(key);
    if (!item) {
      item = {
        project: key ? digest(key) : null,
        pending: 0,
        unmatchedPending: 0,
        reasons: [],
        groups: [],
        incomplete: truncated,
      };
      projects.set(key, item);
      report.projects.push(item);
    }
    return item;
  }
  for (const p of data.projects.slice(0, 128)) {
    const item = group(p.id);
    if (
      p.id === CONTROL_PLANE_PROJECT_ID &&
      (!root ||
        !(await lstat(join(root, p.id)).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') item.incomplete = report.incomplete = true;
          return undefined;
        })))
    ) {
      item.outsideCloneInventory = true;
      continue;
    }
    const name = cloneName(p);
    if (
      !root ||
      !name ||
      basename(name) !== name ||
      name === '.' ||
      name === '..' ||
      !isAbsolute(root)
    ) {
      item.incomplete = report.incomplete = true;
      continue;
    }
    const path = join(resolve(root), name);
    roots.set(path, [...(roots.get(path) ?? []), p.id]);
  }
  const byProject = new Map(
    [...roots].flatMap(([path, keys]) => keys.map((key) => [key, path] as const)),
  );
  const slot = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 20);
  for (const s of data.extras) {
    const clone = byProject.get(s.project_id);
    const valid =
      clone &&
      live.get(s.session_id) === s.project_id &&
      s.worktree === join(clone, '.verity-repositories', slot(s.session_id), slot(s.repository_id));
    record(s.worktree, { project: valid ? s.project_id : null, owner: 'extra' });
  }
  // The cascade removes workspace rows, but cleanup still owns the
  // per-session repository root. Require a known repository slot as well.
  const protectedRoots = new Set(
    [...data.sessions, ...data.reservations, ...data.moves].map((s) => slot(s.session_id)),
  );
  const pendingRoots = new Map<string, Claim[]>();
  const matched = new Set<string>();
  for (const row of data.pending) {
    const state = parse(row.payload);
    const key = state?.session.projectId ?? null;
    const item = group(projects.has(key) ? key : null);
    item.pending++;
    item.unmatchedPending++;
    const why = state?.reason ?? 'unknown';
    const bucket = item.reasons.find((r) => r.reason === why);
    if (bucket) bucket.count++;
    else item.reasons.push({ reason: why, count: 1 });
    const valid =
      state &&
      state.session.sessionId === row.session_id &&
      row.worktree === state.session.worktree &&
      !live.has(row.session_id);
    if (!valid || !item.project) item.incomplete = report.incomplete = true;
    if (!valid) report.claimsIncomplete = true;
    const claim: Claim = {
      project: valid ? key : null,
      owner: 'pending',
      pendingId: row.session_id,
      reason: why,
      retryAt: state?.retryAt ?? null,
    };
    if (row.worktree) record(row.worktree, claim);
    const clone = key && byProject.get(key);
    if (
      valid &&
      clone &&
      row.worktree &&
      resolve(row.worktree) === row.worktree &&
      [join(clone, '.verity-sessions'), join(clone, '.verity-document-sessions')].includes(
        dirname(row.worktree),
      )
    ) {
      if (dirname(row.worktree) === join(clone, '.verity-document-sessions')) {
        const sibling = legacySessionCodePath(row.worktree, row.session_id);
        if (sibling) record(sibling, claim);
      }
      const parent = join(clone, '.verity-repositories', slot(row.session_id));
      pendingRoots.set(parent, [...(pendingRoots.get(parent) ?? []), claim]);
    }
  }
  // Only names that end in a session's own identifier. A shorter one could match
  // a stranger's checkout, which would only be kept, but for a wrong reason.
  const sessionPrefixes = (clone: string) =>
    [...claims.keys()]
      .filter((path) => dirname(path) === join(clone, '.verity-sessions'))
      .map((path) => basename(path))
      .filter((name) => /-[a-f0-9]{8,64}$/.test(name));
  const budget = { remaining: 1024, deadline: Date.now() + 1500, incomplete: false };
  // Always build global claims and detect shared roots. Only enumerate
  // unrelated filesystems for the installation-wide inventory.
  for (const [path, owners] of roots) {
    if (targetProject !== undefined && !owners.includes(targetProject)) continue;
    const key = owners[0]!;
    const item = group(key);
    if (owners.length !== 1 || budget.remaining <= 0 || Date.now() >= budget.deadline) {
      for (const owner of owners) group(owner).incomplete = true;
      report.incomplete = true;
      continue;
    }
    const result = await inspectClone(path, budget);
    item.incomplete ||= result.incomplete;
    const controlSamples = { blockers: [] } as unknown as SessionStorageReport;
    if (key === CONTROL_PLANE_PROJECT_ID) {
      await sampleUsage(
        [...result.paths.keys()],
        controlSamples,
        10000,
        AbortSignal.timeout(Math.max(0, Math.min(200, budget.deadline - Date.now()))),
      );
    }
    const projectId = digest(key);
    const prefixes = sessionPrefixes(path);
    for (const reg of result.unmatched)
      report.unmatched.push({
        project: projectId,
        registration: hash('workspaces', basename(path), '.git', 'worktrees', reg.name),
        locked: reg.locked,
      });
    for (const [checkout, modifiedAt] of result.paths) {
      const list = claims.get(checkout) ?? [];
      const moduleSlot = basename(dirname(dirname(checkout))) === '.verity-repositories';
      if (moduleSlot) {
        list.push(...(pendingRoots.get(dirname(checkout)) ?? []));
        if (!list.length && protectedRoots.has(basename(dirname(checkout))))
          list.push({ owner: 'retained', project: key });
      }
      // Agents put extra worktrees next to their session and prefix its name.
      // They stay with it, and lose their owner when it is deleted.
      if (!list.length && !moduleSlot) {
        const owner = prefixes.find((prefix) => basename(checkout).startsWith(prefix + '-'));
        if (owner) list.push({ owner: 'extra', project: key });
      }
      const conflict = list.length > 1 || list.some((c) => c.project !== key);
      const claim =
        list.find((c) => c.owner === 'existing' && c.project === key) ??
        (!truncated && !conflict ? list[0] : undefined);
      const owner = claim?.owner ?? 'unknown';
      if (claim?.pendingId && !matched.has(claim.pendingId)) {
        matched.add(claim.pendingId);
        item.unmatchedPending--;
      }
      const sample = inventory?.samples?.get(checkout);
      // sampleUsage accounts multiply-linked files separately. Never add those
      // per path or infer physical savings from exclusive allocated blocks.
      const fresh = controlSamples.samples?.get(checkout);
      const bytes = fresh?.complete
        ? fresh.bytes
        : sample?.complete &&
            report.sampledAt !== null &&
            report.sampledAt >= modifiedAt &&
            report.sampledAt <= now
          ? sample.bytes
          : null;
      let totals = item.groups.find((g) => g.owner === owner);
      if (!totals) {
        totals = { owner, count: 0, measured: 0, exclusiveBytes: null };
        item.groups.push(totals);
      }
      totals.count++;
      if (bytes !== null) {
        totals.measured++;
        totals.exclusiveBytes = (totals.exclusiveBytes ?? 0) + bytes;
      }
      // Ranked objects are partial observations, never additive to samples.
      const parts = relative(path, checkout).split('/');
      const moduleCheckout = parts[0] === '.verity-repositories';
      const segments = ['workspaces', basename(path), ...parts];
      const rankedBytes: z.infer<typeof ranked> = {
        sources: null,
        dependencies: null,
        linked: null,
      };
      if (rankedStart >= modifiedAt && rankedAt >= rankedStart && rankedAt <= now) {
        for (const category of ['sources', 'dependencies'] as const) {
          const object = largest.get(
            category === 'sources' ? hash(...segments) : hash(...segments, 'node_modules'),
          );
          if (
            object?.project !== projectId ||
            object.category !== category ||
            object.linkedBytes > object.bytes
          )
            continue;
          rankedBytes[category] = object.bytes - object.linkedBytes;
          rankedBytes.linked = (rankedBytes.linked ?? 0) + object.linkedBytes;
        }
      }
      if (owner === 'unknown' && !conflict && !result.ambiguous.has(checkout))
        candidates?.push({ root: path, path: checkout, project: key, id: hash(...segments) });
      report.entries.push({
        rankedBytes,
        project: projectId,
        checkout: hash(...segments),
        layout: moduleCheckout ? 'repository' : 'session',
        owner,
        conflict,
        modifiedAt: modifiedAt >= 0 ? modifiedAt : null,
        registered: moduleCheckout
          ? null
          : result.registrations.has(checkout)
            ? true
            : result.incomplete || result.ambiguous.has(checkout)
              ? null
              : false,
        locked: result.registrations.get(checkout) ?? null,
        reason: claim?.reason ?? null,
        retryAt: claim?.retryAt ?? null,
        exclusiveBytes: bytes,
      });
    }
  }
  report.incomplete ||= budget.incomplete;
  return report;
}

export function checkoutDiagnostics(db: Kysely<Database>, root: string | undefined) {
  let cached: Promise<Report | null> | undefined;
  let expires = 0;
  return (inventory?: SessionStorageReport, volume?: DataVolumeBreakdown | null) => {
    if (!cached || Date.now() >= expires) {
      expires = Infinity;
      // Bound the caller even on a stalled filesystem. Keep single-flight
      // ownership until the underlying operation actually settles.
      let timer: ReturnType<typeof setTimeout>;
      const deadline = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 2000);
        timer.unref();
      });
      // Taken before the claims: anything newer may have an owner they miss.
      const observedAt = Date.now();
      const work = snapshot(db)
        .then((data) => buildCheckoutReport(root, data, inventory, observedAt, volume))
        .catch(() => null)
        .finally(() => {
          clearTimeout(timer);
          expires = Date.now() + 60000;
        });
      cached = Promise.race([work, deadline]);
    }
    return cached;
  };
}

/** One checkout. Its transaction is idle meanwhile, and PostgreSQL ends that after 60 s. */
const ITEM_MS = 30_000;
const PAGE_MS = 8000;

/**
 * Whether the report can rule out an owner for this project's checkouts. Gaps in
 * other projects do not matter: claims are read for all projects at once.
 */
function settled(report: Report, project: string): boolean {
  return (
    report.claimsIncomplete === false &&
    report.projects.find((p) => p.project === digest(project))?.incomplete === false
  );
}

/**
 * Lock a checkout that provably has no owner, for the rest of the transaction.
 * Claims are read again under the lock: a session may have taken it meanwhile.
 */
export async function lockUnowned(
  tx: Kysely<Database>,
  root: string | undefined,
  project: string,
  id: string,
): Promise<Candidate | undefined> {
  const lookup = async () => {
    const paths: Candidate[] = [];
    const report = await buildCheckoutReport(
      root,
      await readClaims(tx),
      undefined,
      Date.now(),
      null,
      paths,
      project,
    );
    const matches = paths.filter((c) => c.id === id && c.project === project);
    return settled(report, project) && matches.length === 1 ? matches[0] : undefined;
  };
  const c = await lookup();
  if (!c) return undefined;
  const locked = await sql<{
    locked: boolean;
  }>`select pg_try_advisory_xact_lock(hashtext(${'session-worktree:' + c.path})) as locked`.execute(
    tx,
  );
  return locked.rows[0]?.locked && (await lookup())?.path === c.path ? c : undefined;
}

/** A project's checkouts without a known owner, and those among them that provably have none. */
export async function listUnowned(db: Kysely<Database>, root: string | undefined, project: string) {
  const candidates: Candidate[] = [];
  const report = await buildCheckoutReport(
    root,
    await snapshot(db),
    undefined,
    Date.now(),
    null,
    candidates,
    project,
  );
  const complete = settled(report, project);
  return {
    complete,
    unknown: report.entries.filter((e) => e.owner === 'unknown').map((e) => e.checkout),
    candidates: complete ? candidates : [],
  };
}

export function createCheckoutReview(
  db: Kysely<Database>,
  root: string | undefined,
  remote: RemoteHead,
) {
  let running = false;
  // Large folders outlast a request. Whatever a restart interrupts is resumed here.
  // `null` while a pass is outstanding.
  let unfinishedPurges: number | null = null;
  let purging = Promise.resolve();
  const purge = () => {
    if (root)
      purging = purging.then(async () => {
        unfinishedPurges = null;
        unfinishedPurges = await db
          .selectFrom('projects')
          .select(['id', 'owner', 'repo', 'clone_dir'])
          .execute()
          .then((projects) => {
            const clones = new Map<string, string[]>();
            for (const p of projects)
              clones.set(cloneName(p), [...(clones.get(cloneName(p)) ?? []), p.id]);
            return purgeRetired(root, clones);
          })
          .catch(() => null);
      });
  };
  purge();
  const receipts = reviewReceipts();
  const review = async (project: string, offset: number) => {
    if (running) throw new Error('Review busy');
    running = true;
    try {
      const candidates: Candidate[] = [];
      const report = await buildCheckoutReport(
        root,
        await snapshot(db),
        undefined,
        Date.now(),
        null,
        candidates,
        project,
      );
      const unknown = report.entries
        .filter((e) => e.project === digest(project) && e.owner === 'unknown')
        .sort((a, b) => a.checkout.localeCompare(b.checkout));
      const selected = unknown.slice(offset, offset + 5);
      const pageEnds = Date.now() + PAGE_MS;
      const items: Array<
        Awaited<ReturnType<typeof reviewItem>> & { modifiedAt: number | null; ageMs: number | null }
      > = [];
      for (const entry of selected) {
        // A large checkout may use up the page. The rest follows on the next one,
        // instead of being reported as uncheckable for lack of time.
        if (items.length && Date.now() >= pageEnds) break;
        const signal = AbortSignal.timeout(ITEM_MS);
        const c = candidates.find((v) => v.project === project && v.id === entry.checkout);
        const fallback = {
          id: entry.checkout,
          bytes: null,
          group: 'uncheckable' as const,
          reason: 'ownership_incomplete' as const,
          status: null,
          regenerable: null,
          outsideKnownRemotes: null,
          fingerprint: null,
        };
        const item =
          !c || entry.conflict || !settled(report, project) || signal.aborted
            ? fallback
            : await db
                .transaction()
                .execute(async (tx) => {
                  const result = await sql<{
                    locked: boolean;
                  }>`select pg_try_advisory_xact_lock(hashtext(${'session-worktree:' + c.path})) as locked`.execute(
                    tx,
                  );
                  if (!result.rows[0]?.locked) return fallback;
                  const current: Candidate[] = [];
                  const fresh = await buildCheckoutReport(
                    root,
                    await readClaims(tx),
                    undefined,
                    Date.now(),
                    null,
                    current,
                    project,
                  );
                  if (
                    !settled(fresh, project) ||
                    signal.aborted ||
                    !current.some(
                      (v) => v.id === c.id && v.path === c.path && v.project === project,
                    )
                  )
                    return fallback;
                  return reviewItem(c, remote, signal);
                })
                .catch(() => fallback);
        items.push({
          ...item,
          modifiedAt: entry.modifiedAt,
          ageMs:
            entry.modifiedAt === null ? null : Math.max(0, report.observedAt - entry.modifiedAt),
        });
      }
      const groups = ['pushed', 'local', 'uncheckable'].map((group) => {
        const members = items.filter((i) => i.group === group);
        const measured = members.flatMap((i) => (i.bytes === null ? [] : [i.bytes]));
        return {
          group,
          count: members.length,
          measured: measured.length,
          exclusiveBytes: measured.length ? measured.reduce((a, b) => a + b, 0) : null,
        };
      });
      return {
        observedAt: report.observedAt,
        incomplete: !settled(report, project),
        total: unknown.length,
        nextOffset: offset + items.length < unknown.length ? offset + items.length : null,
        items,
        pageGroups: groups,
        // Recovery copies whose regenerable folders could not be deleted yet.
        unfinishedPurges,
        approval: receipts.issue(project, items),
      };
    } finally {
      running = false;
    }
  };

  async function remove(request: Selection, authorize: () => Promise<void>) {
    await authorize();
    const selection = receipts.take(request);
    const results = [];
    for (const item of selection.entries) {
      const retire = (signal = AbortSignal.timeout(ITEM_MS)) =>
        db
          .transaction()
          .execute(async (tx) => {
            const c = await lockUnowned(tx, root, request.projectId, item.id);
            if (!c || signal.aborted) return false;
            await authorize();
            if (signal.aborted || Date.now() >= selection.expires) return false;
            const final = await inspectCandidate(c, remote, signal);
            if (
              final.group !== 'pushed' ||
              final.fingerprint !== item.fingerprint ||
              signal.aborted ||
              Date.now() >= selection.expires
            )
              return false;
            await final.retire(async () => {
              await authorize();
              if (Date.now() >= selection.expires) throw new Error('Approval expired');
            });
            return true;
          })
          .catch(() => false);
      // Moving a checkout away under a running capture spoils that backup.
      const removed = await backupLifecycle.tryMutate([request.projectId], () => retire());
      results.push({
        id: item.id,
        outcome: !removed
          ? 'skipped_backup_running'
          : removed.value
            ? 'retired_with_recovery'
            : 'skipped_or_unconfirmed',
      });
    }
    purge();
    return { results };
  }
  return Object.assign(review, { remove, purged: () => purging });
}
