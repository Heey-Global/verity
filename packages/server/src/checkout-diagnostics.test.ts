import { sql } from 'kysely';
import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIsolatedTestDb } from '@verity/store/testing';
import { it, expect, afterEach, vi } from 'vitest';
import { buildCheckoutReport, checkoutDiagnostics } from './checkout-diagnostics.js';
import { runtimeDiagnosticSnapshotSchema } from './runtime-diagnostics.js';
import { sampleUsage } from './session-storage-usage.js';
import type { SessionStorageReport } from './session-storage.js';
import { VolumeAttribution } from './data-volume-attribution.js';
import { inspectClone } from './checkout-inventory.js';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'mapping-'));
  roots.push(root);
  const clone = join(root, 'private-clone');
  const path = (name: string) => join(clone, '.verity-sessions', name);
  const add = (name: string) => {
    mkdirSync(path(name), { recursive: true });
    return path(name);
  };
  const admin = (name: string) => {
    const dir = join(clone, '.git', 'worktrees', name);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  const data: Parameters<typeof buildCheckoutReport>[1] = {
    projects: [{ id: 'secret-project', owner: 'private', repo: 'clone', clone_dir: null }],
    sessions: [],
    reservations: [],
    moves: [],
    repositories: [],
    extras: [],
    pending: [],
  };
  function pending(name: string, projectId = 'secret-project') {
    const session = { sessionId: 'deleted-' + name, worktree: path(name), projectId };
    data.pending.push({
      session_id: session.sessionId,
      worktree: session.worktree,
      payload: JSON.stringify({ session, reason: 'runtime_sleeping', retryAt: 123 }),
    });
  }
  return { root, clone, path, add, admin, data, pending };
}
it('joins exact paths, protects live and secondary owners and redacts Control output', async () => {
  const { root, clone, add, admin, data, pending } = fixture();
  const live = {
    session_id: 'private-session',
    project_id: 'secret-project',
    worktree: add('live'),
  };
  data.sessions.push(live);
  const slot = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 20);
  const worktree = join(clone, '.verity-repositories', slot(live.session_id), slot('repo'));
  mkdirSync(worktree, { recursive: true });
  data.extras.push({ ...live, repository_id: 'repo', worktree });
  pending('live');
  data.repositories.push({ project_id: live.project_id, id: 'repo' });
  mkdirSync(join(clone, '.verity-repositories', slot('deleted-old'), slot('repo')), {
    recursive: true,
  });
  pending('old');
  pending('missing');
  const old = add('old');
  add('old-suffix');
  const reg = admin('different');
  writeFileSync(join(reg, 'gitdir'), old + '/.git\n');
  writeFileSync(join(reg, 'locked'), 'private');
  const schema =
    runtimeDiagnosticSnapshotSchema.shape.storageReclamation.unwrap().shape.checkoutOwnership;
  const result = schema.parse(await buildCheckoutReport(root + '/', data))!;
  expect(result.entries).toHaveLength(5);
  expect(result.entries).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ owner: 'existing', conflict: true }),
      expect.objectContaining({
        owner: 'pending',
        reason: 'runtime_sleeping',
        retryAt: 123,
        registered: true,
        locked: true,
      }),
      expect.objectContaining({
        owner: 'pending',
        layout: 'repository',
        reason: 'runtime_sleeping',
      }),
      expect.objectContaining({ owner: 'extra', layout: 'repository', registered: null }),
      expect.objectContaining({ owner: 'unknown' }),
    ]),
  );
  expect(result.projects[0]).toMatchObject({ pending: 3, unmatchedPending: 2 });
  expect(JSON.stringify(result)).not.toMatch(
    /private|secret-project|deleted-|old-suffix|\.git|\/tmp/,
  );
});
it('does not cross project boundaries or follow aliases or infer owners from partial rows', async () => {
  const { root, add, admin, data, pending, path } = fixture();
  add('same');
  pending('same', 'other');
  pending('cut');
  add('cut');
  symlinkSync(path('same'), path('alias'));
  symlinkSync(path('same'), join(admin('bad'), 'gitdir'));
  writeFileSync(join(admin('foreign'), 'gitdir'), '/elsewhere/.verity-sessions/cut/.git');
  data.pending.push({ session_id: 'x', worktree: null, payload: '{' });
  let report = await buildCheckoutReport(root, data);
  expect(report.entries.find((e) => e.conflict)?.owner).toBe('unknown');
  expect(report.unmatched).toHaveLength(2);
  expect(report.projects.find((p) => p.project === null)?.pending).toBe(2);
  data.sessions = Array.from({ length: 5001 }, (_, i) => ({
    session_id: String(i),
    project_id: null,
    worktree: '/other/' + i,
  }));
  report = await buildCheckoutReport(root, data);
  expect(report.incomplete).toBe(true);
  expect(report.entries.map((e) => e.owner)).toEqual(['unknown', 'unknown']);
});
it('bounds directory reads and preserves unmatched lock evidence', async () => {
  const { clone, add, path, admin } = fixture();
  add('a');
  add('b');
  const dir = admin('gone');
  writeFileSync(join(dir, 'gitdir'), path('gone') + '/.git');
  writeFileSync(join(dir, 'locked'), '');
  const scan = (remaining: number) =>
    inspectClone(clone, { remaining, incomplete: false, deadline: Date.now() + 5000 });
  expect((await scan(1)).incomplete).toBe(true);
  expect((await scan(10)).unmatched).toEqual([{ name: 'gone', locked: true }]);
});
it('keeps linked blocks out of group sums and volume rankings separate from inventory samples', async () => {
  const { root, add, data, pending } = fixture();
  const a = add('a'),
    b = add('b');
  pending('a');
  pending('b');
  writeFileSync(join(a, 'file'), 'x'.repeat(10000));
  linkSync(join(a, 'file'), join(b, 'file'));
  const inventory = {
    blockers: [],
    observedAt: new Date().toISOString(),
  } as unknown as SessionStorageReport;
  await sampleUsage([a, b], inventory);
  expect(inventory.samples?.get(a)?.linked).toBeGreaterThan(0);
  const rank = new VolumeAttribution();
  await rank.prepare(async () => data.projects);
  rank.add(['workspaces', 'private-clone', '.verity-sessions', 'a'], 'sources', 42, false, false);
  const report = await buildCheckoutReport(root, data, inventory, Date.now(), {
    startedAt: inventory.observedAt,
    observedAt: inventory.observedAt,
    attribution: rank.summary(),
  });
  expect(report.projects[0]?.groups[0]).toMatchObject({
    measured: 2,
    exclusiveBytes: inventory.samples!.get(a)!.bytes + inventory.samples!.get(b)!.bytes,
  });
  expect(report.entries.some((e) => e.rankedBytes.sources === 42)).toBe(true);
  const stale = await buildCheckoutReport(root, data, inventory, Date.now(), {
    startedAt: new Date(0).toISOString(),
    observedAt: inventory.observedAt,
    attribution: rank.summary(),
  });
  expect(stale.entries.every((e) => e.rankedBytes.sources === null)).toBe(true);
  inventory.observedAt = new Date(0).toISOString();
  expect(
    (await buildCheckoutReport(root, data, inventory)).entries.every(
      (e) => e.exclusiveBytes === null,
    ),
  ).toBe(true);
});
it('reads a consistent store snapshot and coalesces requests', async () => {
  const ctx = await createIsolatedTestDb();
  try {
    const read = checkoutDiagnostics(ctx.db, undefined);
    await ctx.store.queueSessionDeletion(
      'deleted',
      JSON.stringify({ session: { sessionId: 'deleted', worktree: '/private', projectId: null } }),
    );
    const first = read();
    expect(read()).toBe(first);
    expect((await first)?.projects[0]?.pending).toBe(1);
  } finally {
    await ctx.close();
  }
});

it('keeps registration state unknown when the metadata directory is a dangling symlink', async () => {
  const { clone, root, add, data } = fixture();
  add('a');
  mkdirSync(join(clone, '.git'));
  symlinkSync('missing', join(clone, '.git', 'worktrees'));
  const report = await buildCheckoutReport(root, data);
  expect(report.incomplete).toBe(true);
  expect(report.entries[0]?.registered).toBeNull();
});
it('times out a stalled snapshot without starting concurrent scans', async () => {
  vi.useFakeTimers();
  try {
    const execute = vi.fn(() => new Promise<never>(() => {}));
    const db = {
      transaction: () => ({ setIsolationLevel: () => ({ execute }) }),
    } as unknown as Parameters<typeof checkoutDiagnostics>[0];
    const read = checkoutDiagnostics(db, undefined);
    const pending = read();
    await vi.advanceTimersByTimeAsync(2001);
    expect(await pending).toBeNull();
    expect(await read()).toBeNull();
    expect(execute).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it('reports missing clones as incomplete and matches retained document session siblings', async () => {
  const { root, clone, data, add } = fixture();
  expect((await buildCheckoutReport(root, data)).incomplete).toBe(true);
  const session = {
    sessionId: 'docs',
    worktree: join(clone, '.verity-document-sessions', 'view'),
    projectId: 'secret-project',
  };
  data.pending.push({
    session_id: session.sessionId,
    worktree: session.worktree,
    payload: JSON.stringify({ session }),
  });
  data.repositories.push({ project_id: session.projectId, id: 'repo' });
  const slot = (id: string) => createHash('sha256').update(id).digest('hex').slice(0, 20);
  mkdirSync(join(clone, '.verity-repositories', slot('docs'), slot('repo')), { recursive: true });
  add('code-docs');
  const report = await buildCheckoutReport(root, data);
  expect(report.entries.map((e) => e.owner)).toEqual(['pending', 'pending']);
  expect(report.projects[0]?.unmatchedPending).toBe(0);
});

it('keeps Control deletion counts outside the clone inventory without inventing a missing clone', async () => {
  const { root, add, data, pending } = fixture();
  add('active');
  data.projects.push({ id: 'verity-control', owner: 'verity', repo: 'control', clone_dir: null });
  pending('scratch', 'verity-control');
  const result = await buildCheckoutReport(root, data);
  expect(result.incomplete).toBe(false);
  expect(result.projects.find((item) => item.outsideCloneInventory)).toMatchObject({
    pending: 1,
    unmatchedPending: 1,
    groups: [],
  });
});

it('counts and measures the mounted Control clone using server paths', async () => {
  const { root, data } = fixture();
  const projectId = 'verity-control';
  data.projects = [{ id: projectId, owner: 'verity', repo: 'control', clone_dir: null }];
  const worktree = join(root, projectId, '.verity-sessions', 'agent-12345678');
  mkdirSync(worktree, { recursive: true });
  writeFileSync(join(worktree, 'file'), 'content');
  const session = { sessionId: 'old', projectId, worktree };
  data.pending.push({ session_id: 'old', worktree, payload: JSON.stringify({ session }) });
  const report = await buildCheckoutReport(root, data);
  expect(report.projects[0]).toMatchObject({
    unmatchedPending: 0,
    groups: [{ owner: 'pending', count: 1, measured: 1 }],
  });
  expect(report.entries[0]?.exclusiveBytes).toBeGreaterThan(0);
});

it('protects a retained move source and an unfinished destination without exposing move records', async () => {
  const { root, add, data } = fixture();
  const move = {
    session_id: 'private-id',
    source_project_id: 'secret-project',
    target_project_id: 'secret-project',
    source_worktree: add('source'),
    target_worktree: add('target'),
  };
  add('code-private-id');
  data.moves.push(
    { ...move, prepared: false },
    { ...move, prepared: true },
    {
      ...move,
      prepared: false,
      source_worktree: join(root, 'private-clone', '.verity-document-sessions', 'old'),
    },
  );
  const report = await buildCheckoutReport(root, data);
  expect(report.entries.map((e) => e.owner)).toEqual(['retained', 'retained', 'retained']);
  expect(JSON.stringify(report)).not.toContain('private-id');
});

it('keeps a converted session the only owner of its code checkout, live and pending deletion', async () => {
  const { root, clone, add, data } = fixture();
  const session = { sessionId: 'converted', projectId: 'secret-project' };
  const worktree = add('code-converted');
  data.moves.push({
    session_id: session.sessionId,
    source_project_id: session.projectId,
    target_project_id: session.projectId,
    source_worktree: join(clone, '.verity-document-sessions', 'view'),
    target_worktree: worktree,
    prepared: false,
  });
  data.sessions.push({
    session_id: session.sessionId,
    project_id: session.projectId,
    worktree,
  });
  const live = await buildCheckoutReport(root, data);
  expect(live.entries).toMatchObject([{ owner: 'existing', conflict: false }]);
  // The move record outlives the session, so it must not contest the cleanup.
  data.sessions = [];
  data.pending.push({
    session_id: session.sessionId,
    worktree,
    payload: JSON.stringify({ session: { ...session, worktree } }),
  });
  const deleted = await buildCheckoutReport(root, data);
  expect(deleted.entries).toMatchObject([{ owner: 'pending', conflict: false }]);
  expect(deleted.projects[0]?.unmatchedPending).toBe(0);
});

it('opens an abandoned allocation for review after a day, unless its session exists', async () => {
  const ctx = await createIsolatedTestDb();
  try {
    const { root, add } = fixture();
    await ctx.store.createProject({
      id: 'p',
      owner: 'private',
      repo: 'clone',
      containerName: 'clone',
      state: 'active',
    });
    await ctx.store.createSession({ sessionId: 'live', worktree: '/elsewhere', model: 'test' });
    await ctx.store.reserveCheckout(add('a-crashed'), 'crashed', 'p');
    await ctx.store.reserveCheckout(add('b-live'), 'live', 'p');
    // Diagnostics cache their result, so every read needs a reader of its own.
    const owners = async () => {
      const report = await checkoutDiagnostics(ctx.db, root)();
      return report?.entries.map((e) => e.owner).sort();
    };
    expect(await owners()).toEqual(['retained', 'retained']);
    await sql`update checkout_reservations set created_at = now() - interval '25 hours'`.execute(
      ctx.db,
    );
    expect(await owners()).toEqual(['retained', 'unknown']);
  } finally {
    await ctx.close();
  }
});

it('retains interrupted allocations and transfers only to their intended owner', async () => {
  const ctx = await createIsolatedTestDb();
  try {
    const { root, add, data } = fixture();
    const cancel = await ctx.store.reserveCheckout(join(root, 'failed'), 'failed', null);
    await cancel(() => false);
    await expect(ctx.store.reserveCheckout(join(root, 'failed'), 'other', null)).rejects.toThrow(
      'reserved',
    );
    await cancel(() => true);
    const worktree = add('reserved');
    const sessionId = 'intended';
    await ctx.store.reserveCheckout(worktree, sessionId, null);
    const reservations = await ctx.db
      .selectFrom('checkout_reservations')
      .select(['worktree', 'session_id', 'project_id'])
      .execute();
    expect(reservations).toHaveLength(1);
    data.reservations = reservations.map((r) => ({ ...r, project_id: 'secret-project' }));
    expect((await buildCheckoutReport(root, data)).entries[0]?.owner).toBe('retained');
    await expect(ctx.store.reserveCheckout(worktree, 'other', null)).rejects.toThrow('reserved');
    await expect(
      ctx.store.createSession({ worktree, sessionId: 'other', model: 'test' }),
    ).rejects.toThrow('reserved');
    await ctx.store.createSession({ worktree, sessionId, model: 'test' });
    expect(await ctx.db.selectFrom('checkout_reservations').selectAll().execute()).toEqual([]);
  } finally {
    await ctx.close();
  }
});
