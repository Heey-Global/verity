import { randomBytes } from 'node:crypto';
import { lstat, opendir } from 'node:fs/promises';
import { join } from 'node:path';
import {
  checkoutCleanupModeSchema,
  checkoutKeepReasonSchema,
  type CheckoutCleanup,
  type CheckoutCleanupMode,
  type CheckoutKeepReason,
} from '@verity/events';
import type { Database, EventStore } from '@verity/store';
import type { FastifyInstance } from 'fastify';
import type { Kysely } from 'kysely';
import { z } from 'zod';
import { backupLifecycle } from './backup/lifecycle.js';
import { cloneName, listUnowned, lockUnowned } from './checkout-diagnostics.js';
import { inspectLeftover, isLeftover, retireLeftover } from './checkout-leftover.js';
import { RETIRED_NAME, RETIRED_PREFIX } from './checkout-inventory.js';
import {
  PACKAGE_DEPTH,
  linkedInto,
  packageLinks,
  type PackageLink,
} from './checkout-package-links.js';
import { deleteCopy, purgeRetired } from './checkout-purge.js';
import { inspectCandidate, type Candidate, type RemoteHead } from './checkout-review.js';
import { sampleUsage } from './session-storage-usage.js';
import type { SessionStorageReport } from './session-storage.js';

const DAY = 24 * 60 * 60_000;
/** How long a checkout has to lie untouched. */
export const UNCHANGED_MS = 30 * DAY;
/**
 * How long the copy of a removed checkout is kept. Everything in it is also in a
 * branch or merged pull request, so this only covers a mistake of these checks:
 * long enough to notice after a holiday, short enough to give the space back.
 */
export const COPY_MS = 14 * DAY;
const ITEM_MS = 30_000;
const PASS_MS = 60_000;
const RECHECK_MS = DAY;
const MAX_ITEMS = 2000;

const count = z.number().int().nonnegative();
const item = z.object({
  // `null`: every condition for removal holds.
  reason: checkoutKeepReasonSchema.nullable(),
  bytes: count.nullable(),
  checkedAt: count,
});
const stored = z.object({
  observedAt: count,
  complete: z.boolean(),
  items: z.record(z.string(), item),
  removed: z.object({ count, bytes: count, unmeasured: count, lastAt: count.nullable() }),
});
type Stored = z.infer<typeof stored>;
const empty: Stored = {
  observedAt: 0,
  complete: false,
  items: {},
  removed: { count: 0, bytes: 0, unmeasured: 0, lastAt: null },
};

async function read(db: Kysely<Database>): Promise<{ mode: CheckoutCleanupMode; report: Stored }> {
  const row = await db
    .selectFrom('checkout_cleanup')
    .select(['mode', 'report'])
    .where('id', '=', 'global')
    .executeTakeFirst();
  // A report that no longer parses is only a cache of the last checks.
  return { mode: row?.mode ?? 'report', report: stored.safeParse(row?.report).data ?? empty };
}

async function setCleanupMode(db: Kysely<Database>, mode: CheckoutCleanupMode): Promise<void> {
  await db
    .insertInto('checkout_cleanup')
    .values({ id: 'global', mode, report: null })
    .onConflict((c) => c.column('id').doUpdateSet({ mode }))
    .execute();
}

const total = (items: { bytes: number | null }[]) => ({
  count: items.length,
  bytes: items.reduce((all, i) => all + (i.bytes ?? 0), 0),
  unmeasured: items.filter((i) => i.bytes === null).length,
});

export async function readCheckoutCleanup(db: Kysely<Database>): Promise<CheckoutCleanup> {
  const { mode, report } = await read(db);
  const copies = await db
    .selectFrom('checkout_copies')
    .select((eb) => [eb.fn.countAll<string>().as('count'), eb.fn.min('delete_after').as('next')])
    .executeTakeFirstOrThrow();
  const items = Object.values(report.items);
  return {
    mode,
    observedAt: report.observedAt || null,
    complete: report.complete,
    eligible: total(items.filter((i) => i.reason === null)),
    kept: checkoutKeepReasonSchema.options.flatMap((reason) => {
      const kept = items.filter((i) => i.reason === reason);
      return kept.length ? [{ reason, ...total(kept) }] : [];
    }),
    removed: report.removed,
    copies: {
      count: Number(copies.count),
      nextDeletionAt: copies.next ? new Date(copies.next).getTime() : null,
    },
    unchangedDays: UNCHANGED_MS / DAY,
    copyDays: COPY_MS / DAY,
  };
}

/** Why the inspection refused. Unknown refusals keep the checkout like any other. */
function refusal(error: unknown): CheckoutKeepReason {
  const message = error instanceof Error ? error.message : '';
  if (message === 'Stash present') return 'stash';
  if (message === 'Git operation in progress') return 'git_operation';
  if (message === 'Nested repository') return 'nested_repository';
  if (message === 'Unpublished commits') return 'not_published';
  if (message === 'Not regenerable') return 'not_regenerable';
  return 'not_checkable';
}

type Verdict =
  | { reason: CheckoutKeepReason }
  | {
      reason: null;
      /** Changes whenever anything the verdict rests on does. */
      evidence: string;
      kind: 'checkout' | 'leftover';
      retire: (authorize: () => Promise<void>, copy: string) => Promise<void>;
    };
type Found = Extract<Verdict, { reason: null }>;

/** Cheap signs of recent use, so that most checkouts never need the full inspection. */
async function touchedAt(c: Candidate): Promise<number> {
  const admin = join(c.root, '.git', 'worktrees', c.path.slice(c.path.lastIndexOf('/') + 1));
  let latest = 0;
  for (const path of [c.path, ...['HEAD', 'index', 'logs/HEAD'].map((name) => join(admin, name))]) {
    const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return undefined;
    });
    if (stat) latest = Math.max(latest, stat.mtimeMs, stat.ctimeMs);
  }
  return latest;
}

/**
 * Another checkout, possibly of a running session, may link its packages into this
 * one. Reading through such a link leaves no trace in any date. `nested` lists the
 * links below the top level, which take long to find; it is asked last.
 */
export async function judge(
  c: Candidate,
  remote: RemoteHead,
  signal: AbortSignal,
  now = Date.now(),
  nested?: () => Promise<PackageLink[]>,
): Promise<Verdict> {
  const recent = (changedAt: number) => changedAt > now - UNCHANGED_MS;
  try {
    if (recent(await touchedAt(c))) return { reason: 'recent' };
    if (linkedInto(await packageLinks(c.root, 0, signal), c.path)) return { reason: 'in_use' };
    if (await isLeftover(c)) {
      const changedAt = await inspectLeftover(c, signal);
      if (recent(changedAt)) return { reason: 'recent' };
      if (nested && linkedInto(await nested(), c.path)) return { reason: 'in_use' };
      return {
        reason: null,
        evidence: String(changedAt),
        kind: 'leftover',
        retire: async (authorize, copy) => {
          await authorize();
          await retireLeftover(c, changedAt, copy);
        },
      };
    }
    const result = await inspectCandidate(c, remote, signal);
    if (result.status.ignored) return { reason: 'ignored_files' };
    if (result.group === 'local') return { reason: 'changes' };
    if (result.group !== 'pushed') return { reason: 'not_published' };
    if (recent(result.changedAt)) return { reason: 'recent' };
    if (nested && linkedInto(await nested(), c.path)) return { reason: 'in_use' };
    return {
      reason: null,
      evidence: result.fingerprint,
      kind: 'checkout',
      retire: result.retire,
    };
  } catch (error) {
    return { reason: refusal(error) };
  }
}

async function measure(path: string): Promise<number | null> {
  const usage = { blockers: [] } as unknown as SessionStorageReport;
  await sampleUsage([path], usage, 20_000, AbortSignal.timeout(1500));
  const sample = usage.samples?.get(path);
  return sample?.complete ? sample.bytes : null;
}

/** Remove one checkout whose verdict still holds now that nothing can claim it. */
async function removeUnowned(
  db: Kysely<Database>,
  root: string,
  c: Candidate,
  found: Found,
  remote: RemoteHead,
  stopped: AbortSignal,
): Promise<CheckoutKeepReason | null> {
  const clone = c.root.slice(root.length + 1);
  const copy = RETIRED_PREFIX + randomBytes(3).toString('hex');
  // Recorded before anything moves: a crash in between must not leave a copy
  // that nothing ever deletes. A record without a copy is harmless.
  await db
    .insertInto('checkout_copies')
    .values({
      clone,
      copy,
      project_id: c.project,
      kind: found.kind,
      delete_after: new Date(Date.now() + COPY_MS),
    })
    .execute();
  try {
    const outcome = await backupLifecycle.tryMutate([c.project], () =>
      db.transaction().execute(async (tx): Promise<CheckoutKeepReason | null> => {
        const signal = AbortSignal.any([stopped, AbortSignal.timeout(ITEM_MS)]);
        const current = await lockUnowned(tx, root, c.project, c.id);
        if (current?.path !== c.path) return 'ownership_incomplete';
        const verdict = await judge(current, remote, signal);
        if (verdict.reason) return verdict.reason;
        if (verdict.evidence !== found.evidence || verdict.kind !== found.kind) return 'recent';
        await verdict.retire(async () => {
          signal.throwIfAborted();
          if ((await read(tx)).mode !== 'remove') throw new Error('Switched off');
        }, copy);
        return null;
      }),
    );
    return outcome ? outcome.value : 'backup_running';
  } finally {
    const absent = await lstat(join(c.root, '.verity-sessions', copy)).then(
      () => false,
      (error: NodeJS.ErrnoException) => error.code === 'ENOENT',
    );
    if (absent)
      await db
        .deleteFrom('checkout_copies')
        .where('clone', '=', clone)
        .where('copy', '=', copy)
        .execute();
  }
}

/** Whether someone worked in a copy after the move, which a rename does not prevent. */
async function usedSince(path: string, since: number): Promise<boolean> {
  let remaining = 100_000;
  const pending = [path];
  for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
    for await (const entry of await opendir(dir)) {
      if (--remaining < 0) return true;
      const child = join(dir, entry.name);
      if (entry.isDirectory()) pending.push(child);
      else {
        // The status change also shows files moved in with an old date.
        const stat = await lstat(child);
        if (Math.max(stat.mtimeMs, stat.ctimeMs) > since) return true;
      }
    }
  }
  return false;
}

/** Delete the copies whose time is up. Only what this cleanup recorded is ever touched. */
export async function deleteDueCopies(
  db: Kysely<Database>,
  root: string,
  signal: AbortSignal,
  now = Date.now(),
): Promise<number> {
  const due = await db
    .selectFrom('checkout_copies')
    .selectAll()
    .where('delete_after', '<=', new Date(now))
    .orderBy('delete_after')
    .limit(20)
    .execute();
  let deleted = 0;
  for (const row of due) {
    // Switching it off takes effect at once, not only from the next pass on.
    if (signal.aborted || (await read(db)).mode !== 'remove') break;
    const relative = `${row.clone}/.verity-sessions/${row.copy}`;
    const path = join(root, relative);
    // Looked at again tomorrow. Left in front, a few of these would hold up the rest.
    const postpone = () =>
      db
        .updateTable('checkout_copies')
        .set({ delete_after: new Date(now + DAY) })
        .where('clone', '=', row.clone)
        .where('copy', '=', row.copy)
        .execute();
    const forget = () =>
      db
        .deleteFrom('checkout_copies')
        .where('clone', '=', row.clone)
        .where('copy', '=', row.copy)
        .execute();
    const entry = (name: string) =>
      lstat(join(path, name)).then(
        () => true,
        (error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return false;
          throw error;
        },
      );
    try {
      if (!(await entry('.'))) {
        // The move never happened, or was undone at startup.
        await forget();
        continue;
      }
      if (!RETIRED_NAME.test(row.copy)) {
        await postpone();
        continue;
      }
      let on = true;
      const gone = await deleteCopy(root, relative, row.project_id, signal, async () => {
        on = (await read(db)).mode === 'remove';
        if (!on) return false;
        // A leftover never had a registration, and nothing in it can be work.
        if (row.kind === 'leftover') return true;
        return (
          (await entry('admin')) &&
          (!(await entry('checkout')) ||
            !(await usedSince(join(path, 'checkout'), row.created_at.getTime() + 60_000)))
        );
      });
      if (!on) break;
      if (!gone) {
        await postpone();
        continue;
      }
      await forget();
      deleted++;
    } catch {
      if (!signal.aborted) await postpone();
    }
  }
  return deleted;
}

/**
 * One bounded pass over the checkouts without an owner. Those never looked at
 * come first, then the oldest checks, so a large backlog spreads over passes.
 */
export async function cleanupPass(
  db: Kysely<Database>,
  root: string,
  remote: RemoteHead,
  stopped: AbortSignal,
): Promise<{ removed: number; deleted: number } | undefined> {
  const { mode, report } = await read(db);
  if (mode === 'off') return undefined;
  const ends = Date.now() + PASS_MS;
  const projects = await db
    .selectFrom('projects')
    .select(['id', 'owner', 'repo', 'clone_dir'])
    .orderBy('id')
    .execute();
  let complete = true;
  const items: Stored['items'] = {};
  const open: Candidate[] = [];
  for (const project of projects) {
    if (stopped.aborted) return undefined;
    // Not provisioned: there is no clone that could hold a checkout.
    const present = await lstat(join(root, cloneName(project))).catch(() => undefined);
    if (!present) continue;
    const found = await listUnowned(db, root, project.id);
    complete &&= found.complete;
    const candidates = new Set(found.candidates.map((c) => c.id));
    for (const id of found.unknown.slice(0, MAX_ITEMS - Object.keys(items).length))
      if (!candidates.has(id))
        items[id] = { reason: 'ownership_incomplete', bytes: null, checkedAt: Date.now() };
      else if (report.items[id]) items[id] = report.items[id];
    open.push(...found.candidates);
  }
  const age = (c: Candidate) => items[c.id]?.checkedAt ?? 0;
  open.sort((a, b) => age(a) - age(b));
  const removed = { ...report.removed };
  const before = removed.count;
  const gone = new Set<string>();
  // Only for a checkout that could otherwise go. A report shares one search per
  // clone; a removal gets its own, right before the lock. Under the lock only the
  // top level is searched again, so that new sessions need not wait.
  const nested = new Map<string, Promise<PackageLink[]>>();
  const nestedLinks = (clone: string) => {
    let links = nested.get(clone);
    if (!links || mode === 'remove') {
      const signal = AbortSignal.any([stopped, AbortSignal.timeout(ITEM_MS)]);
      nested.set(clone, (links = packageLinks(clone, PACKAGE_DEPTH, signal)));
    }
    return links;
  };
  for (const c of open) {
    if (stopped.aborted || Date.now() >= ends) break;
    const previous = items[c.id];
    // Eligible ones wait for nobody once removal is switched on.
    if (
      previous &&
      Date.now() - previous.checkedAt < RECHECK_MS &&
      // Neither says anything about the checkout itself.
      previous.reason !== 'backup_running' &&
      previous.reason !== 'ownership_incomplete' &&
      !(mode === 'remove' && previous.reason === null)
    )
      continue;
    const verdict = await judge(
      c,
      remote,
      AbortSignal.any([stopped, AbortSignal.timeout(ITEM_MS)]),
      Date.now(),
      () => nestedLinks(c.root),
    );
    const bytes = verdict.reason === 'recent' ? null : await measure(c.path);
    let reason = verdict.reason;
    if (verdict.reason === null && mode === 'remove') {
      reason = await removeUnowned(db, root, c, verdict, remote, stopped).catch(
        () => 'not_checkable' as const,
      );
      if (reason === null) {
        removed.count++;
        removed.bytes += bytes ?? 0;
        if (bytes === null) removed.unmeasured++;
        removed.lastAt = Date.now();
        gone.add(c.id);
        delete items[c.id];
        continue;
      }
    }
    // Interrupted, by a shutdown or by switching removal off: that says nothing
    // about the checkout, so the next pass looks again.
    if (stopped.aborted || (verdict.reason === null && (await read(db)).mode !== mode)) break;
    items[c.id] = { reason, bytes, checkedAt: Date.now() };
  }
  // Saved first: deleting may wait for a backup, and a restart must not lose the count.
  const next: Stored = {
    observedAt: Date.now(),
    complete: complete && open.every((c) => gone.has(c.id) || !!items[c.id]),
    items,
    removed,
  };
  await db
    .insertInto('checkout_cleanup')
    .values({ id: 'global', report: JSON.stringify(next) })
    .onConflict((c) => c.column('id').doUpdateSet({ report: JSON.stringify(next) }))
    .execute();
  const deleted = mode === 'remove' ? await deleteDueCopies(db, root, stopped) : 0;
  if (removed.count > before) {
    const clones = new Map<string, string[]>();
    for (const p of projects) clones.set(cloneName(p), [...(clones.get(cloneName(p)) ?? []), p.id]);
    await purgeRetired(root, clones, stopped);
  }
  return { removed: removed.count - before, deleted };
}

export function installCheckoutCleanup(
  app: FastifyInstance,
  db: Kysely<Database>,
  root: string | undefined,
  store: Pick<EventStore, 'isActiveAdministrator'>,
  remote: RemoteHead,
): void {
  const allowed = async (id: string | null) => !!id && (await store.isActiveAdministrator(id));
  app.get('/settings/storage/checkout-cleanup', async (request, reply) => {
    if (!(await allowed(request.localUserId)))
      return reply.code(403).send({ error: 'Administrator access required' });
    return readCheckoutCleanup(db);
  });
  app.put('/settings/storage/checkout-cleanup', async (request, reply) => {
    if (!(await allowed(request.localUserId)))
      return reply.code(403).send({ error: 'Administrator access required' });
    const body = z.strictObject({ mode: checkoutCleanupModeSchema }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'Unknown cleanup mode' });
    await setCleanupMode(db, body.data.mode);
    return readCheckoutCleanup(db);
  });
  if (!root) return;
  const stop = new AbortController();
  let active: Promise<void> | undefined;
  const tick = () => {
    active ??= cleanupPass(db, root, remote, stop.signal)
      .then(async (result) => {
        if (!result) return;
        const { mode, eligible, kept, removed } = await readCheckoutCleanup(db);
        app.log.info({ mode, ...result, eligible, kept, total: removed }, 'Checkout cleanup');
      })
      .catch(() => {
        app.log.warn('Checkout cleanup unavailable');
      })
      .finally(() => {
        active = undefined;
      });
  };
  const interval = setInterval(tick, 30 * 60_000);
  interval.unref();
  // Startup has enough to do, and interrupted retirements are put back first.
  const first = setTimeout(tick, 10 * 60_000);
  first.unref();
  app.addHook('onClose', async () => {
    clearInterval(interval);
    clearTimeout(first);
    stop.abort();
    // A deletion stops between two slices, but may be waiting for a backup.
    // Whatever is left over is picked up after the next start.
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      active,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 5000);
      }),
    ]);
    clearTimeout(timer);
  });
}
