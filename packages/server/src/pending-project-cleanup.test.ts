import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import { createIsolatedTestDb, type TestDb } from '@verity/store/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPendingProjectCleanup } from './pending-project-cleanup.js';
import { fakeDocker } from './provisioner.test-helper.js';

let ctx: TestDb;
let root: string;

beforeAll(async () => {
  ctx = await createIsolatedTestDb();
});

afterAll(async () => {
  await ctx.close();
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'verity-delete-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await ctx.db.deleteFrom('sessions').execute();
  await ctx.db.deleteFrom('starter_project').execute();
  await ctx.db.deleteFrom('projects').execute();
  await rm(root, { recursive: true, force: true });
});

const HOUR = 3_600_000;

function cleanupFor(overrides: Parameters<typeof fakeDocker>[0] = {}) {
  const { client: docker } = fakeDocker({
    listContainers: async () => [],
    listVolumes: async () => [],
    removeVolume: async () => undefined,
    ...overrides,
  });
  const warn = vi.fn();
  const error = vi.fn();
  const cleanup = createPendingProjectCleanup({
    db: ctx.db,
    docker,
    root,
    warn,
    error,
    purgeProject: (projectId, createdAt) =>
      ctx.store.projectLifecycle.purgeDeletedProject(projectId, createdAt),
  });
  return { cleanup, warn, error };
}

/** A project deleted the old way: only hidden, `hiddenAgoMs` ago. */
async function deletedProject(id: string, hiddenAgoMs = 0, sessionId?: string): Promise<void> {
  await ctx.store.upsertProject({
    id,
    owner: 'org',
    repo: id,
    containerName: `dev-${id}`,
    state: 'absent',
  });
  if (sessionId !== undefined)
    await ctx.store.createSession({ sessionId, worktree: `/wt/${id}`, model: 'm', projectId: id });
  await ctx.store.hideProject(id);
  if (hiddenAgoMs > 0)
    await ctx.db
      .updateTable('projects')
      .set({ hidden_at: new Date(Date.now() - hiddenAgoMs).toISOString() })
      .where('id', '=', id)
      .execute();
}

async function present(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

describe('pending project cleanup', () => {
  it("removes a deleted project's data and finally its row, and leaves everything else", async () => {
    const id = 'p-gone-for-good';
    await deletedProject(id);
    await ctx.store.upsertProject({
      id: 'p-kept',
      owner: 'org',
      repo: 'kept',
      containerName: 'dev-kept',
      state: 'absent',
    });
    const owned = [
      join(root, 'knowledge', id, 'insights', 'overview.md'),
      join(root, 'knowledge', id, 'sources', 'documents', 'a.pdf'),
      join(root, 'wiki-proposals', id, 'proposal.json'),
      join(root, 'document-workspaces', id, 'view', 'page.md'),
      join(root, 'document-migrations', id, 'state.json'),
      join(root, 'document-archives', id, 'old', 'page.md'),
      join(root, 'runners', id, 'state'),
    ];
    const others = [
      join(root, 'knowledge', 'p-kept', 'insights', 'overview.md'),
      join(root, 'knowledge', 'shared', 'insights', 'overview.md'),
      join(root, 'document-workspaces', 'p-kept', 'view', 'page.md'),
    ];
    for (const file of [...owned, ...others]) {
      await mkdir(join(file, '..'), { recursive: true });
      await writeFile(file, 'fixture');
    }

    const { cleanup, warn } = cleanupFor();
    // The first scan queues the project, which was deleted before deletes
    // removed rows, and removes it.
    await cleanup.scan();

    expect(await ctx.store.getProject(id)).toBeUndefined();
    for (const file of owned) expect(await present(file)).toBe(false);
    for (const file of others) expect(await present(file)).toBe(true);
    expect(warn).toHaveBeenCalledWith(
      { projectId: id },
      'Deleted project queued for permanent removal',
    );
    expect(await present(join(root, 'knowledge', id))).toBe(false);
    expect(await present(join(root, 'pending-project-cleanup', `${id}.json`))).toBe(false);
    expect(await ctx.store.getProject('p-kept')).toBeDefined();
  });

  it('leaves visible projects and repository reservations alone', async () => {
    await ctx.store.upsertProject({
      id: 'p-visible',
      owner: 'org',
      repo: 'visible',
      containerName: 'dev-visible',
      state: 'absent',
    });
    await ctx.store.upsertProject({
      id: 'p-reserved',
      owner: 'org',
      repo: 'reserved',
      containerName: 'dev-reserved',
      state: 'absent',
    });
    await ctx.db
      .updateTable('projects')
      .set({ hidden_at: sql<string>`'infinity'::timestamptz` })
      .where('id', '=', 'p-reserved')
      .execute();
    await mkdir(join(root, 'knowledge', 'p-visible', 'insights'), { recursive: true });
    // A delete whose teardown failed after staging leaves a record for a project
    // that is still visible; the worker must not touch it.
    const visible = await ctx.store.getProject('p-visible');
    if (visible === undefined) throw new Error('missing fixture project');
    await mkdir(join(root, 'pending-project-cleanup'), { recursive: true });
    await writeFile(
      join(root, 'pending-project-cleanup', 'p-visible.json'),
      JSON.stringify({
        projectId: 'p-visible',
        createdAt: visible.createdAt.getTime(),
        queuedAt: 0,
        volumeCutoff: 0,
        personTags: [],
        failures: 0,
        retryAt: 0,
      }),
    );

    const { cleanup } = cleanupFor();
    await cleanup.scan();

    expect(await ctx.store.getProject('p-visible')).toBeDefined();
    expect(
      await ctx.db.selectFrom('projects').where('id', '=', 'p-reserved').select('id').execute(),
    ).toHaveLength(1);
    expect(await present(join(root, 'knowledge', 'p-visible', 'insights'))).toBe(true);
    expect(await present(join(root, 'pending-project-cleanup', 'p-visible.json'))).toBe(true);
    expect(await present(join(root, 'pending-project-cleanup', 'p-reserved.json'))).toBe(false);
  });

  it('waits for the delete request to remove sessions, then reaps leftovers itself', async () => {
    const fresh = 'p-fresh-sessions';
    const stale = 'p-stale-sessions';
    await deletedProject(fresh, 0, `s-${fresh}`);
    await deletedProject(stale, HOUR, `s-${stale}`);
    const reaper = vi.fn(async (projectId: string) => {
      await ctx.store.deleteSession(`s-${projectId}`);
    });

    const { cleanup, warn } = cleanupFor();
    cleanup.setSessionReaper(reaper);
    await cleanup.scan();

    // Just deleted: the request is still removing its sessions.
    expect(reaper).not.toHaveBeenCalledWith(fresh);
    expect(await ctx.store.getProject(fresh)).toBeDefined();
    // Left behind an hour ago: reaped, then removed.
    expect(reaper).toHaveBeenCalledWith(stale);
    expect(await ctx.store.getProject(stale)).toBeUndefined();
    expect(warn).not.toHaveBeenCalledWith(expect.anything(), expect.stringContaining('did not'));
  });

  it("removes a waiting git query container but not someone else's running container", async () => {
    const id = 'p-query';
    await deletedProject(id);
    const query = 'verity-query-0b0c3c1e-8f5a-4c1e-9f0a-2b7d8f6e1a23';
    const stopContainer = vi.fn(async () => undefined);
    const removeContainer = vi.fn(async () => undefined);
    let foreign = true;
    const { cleanup } = cleanupFor({
      listContainers: async () => [
        {
          id: 'query-id',
          imageId: 'sha256:query',
          names: [query],
          state: 'running',
          labels: { 'verity.project-id': id, 'verity.session-id': query },
        },
        ...(foreign
          ? [
              {
                id: 'foreign-id',
                imageId: 'sha256:query',
                names: ['verity-query-1b0c3c1e-8f5a-4c1e-9f0a-2b7d8f6e1a23'],
                state: 'running',
                // Named like one, but not labelled as its own query session.
                labels: { 'verity.project-id': id },
              },
            ]
          : []),
      ],
      stopContainer,
      removeContainer,
    });
    await cleanup.scan();
    expect(removeContainer).not.toHaveBeenCalledWith('foreign-id');
    expect(await ctx.store.getProject(id)).toBeDefined();

    foreign = false;
    const record = join(root, 'pending-project-cleanup', `${id}.json`);
    const stored = JSON.parse(await readFile(record, 'utf8')) as Record<string, unknown>;
    await writeFile(record, JSON.stringify({ ...stored, retryAt: 0 }));
    await cleanup.scan();
    expect(stopContainer).toHaveBeenCalledWith('query-id');
    expect(removeContainer).toHaveBeenCalledWith('query-id');
    expect(await ctx.store.getProject(id)).toBeUndefined();
  });

  it('never gives up and reports a project still not removed a day later once a day', async () => {
    const id = 'p-stuck';
    await deletedProject(id, 2 * 24 * HOUR);
    const { cleanup, warn, error } = cleanupFor({
      listContainers: async () => {
        throw new Error('Docker is not reachable');
      },
    });
    const record = join(root, 'pending-project-cleanup', `${id}.json`);

    await cleanup.scan();
    expect(error).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: id, reason: 'Docker is not reachable' }),
      expect.stringContaining('still not fully removed'),
    );

    // Long past the old limit of eight attempts, it still tries, hourly at most.
    const stored = JSON.parse(await readFile(record, 'utf8')) as Record<string, unknown>;
    await writeFile(record, JSON.stringify({ ...stored, failures: 40, retryAt: 0 }));
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 2 * HOUR);
    await cleanup.scan();
    const retried = JSON.parse(await readFile(record, 'utf8')) as {
      failures: number;
      retryAt: number;
    };
    expect(retried.failures).toBe(41);
    expect(retried.retryAt).toBe(now + 3 * HOUR);
    // Reported within the last day: a warning this time, not another error.
    expect(error).toHaveBeenCalledTimes(1);
    expect(
      warn.mock.calls.filter(([, message]) => String(message).includes('did not complete')),
    ).toHaveLength(1);
    expect(await ctx.store.getProject(id)).toBeDefined();
  });

  it('keeps a row that a re-add or a new session claimed in the meantime', async () => {
    const id = 'p-claimed';
    await deletedProject(id, 0, 's-claimed');
    const project = await ctx.store.getProject(id);
    if (project === undefined) throw new Error('missing fixture project');
    expect(await ctx.store.projectLifecycle.purgeDeletedProject(id, project.createdAt)).toBe(false);
    await ctx.store.deleteSession('s-claimed');
    expect(await ctx.store.projectLifecycle.purgeDeletedProject(id, new Date(0))).toBe(false);
    expect(await ctx.store.projectLifecycle.purgeDeletedProject(id, project.createdAt)).toBe(true);
    expect(await ctx.store.getProject(id)).toBeUndefined();
  });

  it('keeps the record that the starter project existed after removing it', async () => {
    const id = 'p-starter';
    await deletedProject(id);
    await ctx.store.recordStarterProject(id);
    const { cleanup } = cleanupFor();
    await cleanup.scan();
    expect(await ctx.store.getProject(id)).toBeUndefined();
    // Recorded, but gone: a fresh install does not create it a second time.
    expect(await ctx.store.getStarterProjectId()).toBeNull();
  });

  it("removes a deleted project's resources and data when its row went first", async () => {
    const id = 'p-row-went-first';
    await deletedProject(id);
    const project = await ctx.store.getProject(id);
    if (project === undefined) throw new Error('missing fixture project');
    const { cleanup } = cleanupFor();
    await cleanup.stage(project, []);
    await ctx.store.projectLifecycle.deleteProject(id);
    const owned = [join(root, 'runners', id, 'state'), join(root, 'knowledge', id, 'overview.md')];
    for (const file of owned) {
      await mkdir(join(file, '..'), { recursive: true });
      await writeFile(file, 'fixture');
    }

    await cleanup.scan();

    for (const file of owned) expect(await present(file)).toBe(false);
    expect(await present(join(root, 'pending-project-cleanup', `${id}.json`))).toBe(false);
  });
});
