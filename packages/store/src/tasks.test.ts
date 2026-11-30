import { sql } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createSecretCipher, isEncrypted } from './crypto.js';
import {
  TaskInputError,
  TaskNotFoundError,
  TaskRevisionConflictError,
  TaskStore,
} from './tasks.js';
import { createTestDb, truncateAll, type TestDb } from './testing.js';

const ADMIN = '00000000-0000-4000-8000-000000000001';
const OTHER = '00000000-0000-4000-8000-000000000002';

let ctx: TestDb;

beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => ctx.close());

beforeEach(async () => {
  await truncateAll(ctx.db);
  await ctx.db
    .insertInto('users')
    .values({ id: OTHER, role: 'member', status: 'active' })
    .execute();
  await ctx.store.upsertProject({
    id: 'p1',
    owner: 'heey-global',
    repo: 'verity',
    containerName: 'verity-p1',
    state: 'active',
  });
  await ctx.store.createSession({
    sessionId: 's1',
    worktree: '/wt/s1',
    model: 'm',
    projectId: 'p1',
  });
});

function tasks(): TaskStore {
  return ctx.store.tasks;
}

describe('TaskStore', () => {
  it('orders tasks with equal sort and creation time by id', async () => {
    // The live observer hashes this order; a tie left to the query plan would
    // change the digest without any task changing and re-push the list.
    const ids = [
      '00000000-0000-4000-8000-0000000000c3',
      '00000000-0000-4000-8000-0000000000a1',
      '00000000-0000-4000-8000-0000000000b2',
    ];
    for (const id of ids)
      await tasks().upsert({ id, ownerUserId: ADMIN, origin: 'user', title: id });
    // The schema keeps created_at immutable; only a test may force the tie.
    await sql`update tasks set sort = 0, created_at = '2026-01-01T00:00:00Z'`.execute(ctx.db);
    const sorted = [...ids].sort();
    expect((await tasks().list({ ownerUserId: ADMIN })).map((task) => task.id)).toEqual(sorted);
    expect((await tasks().listRevisions({ ownerUserId: ADMIN })).map((task) => task.id)).toEqual(
      sorted,
    );
  });

  it('announces every committed write, once, and nothing that failed', async () => {
    const tasks = new TaskStore(ctx.db);
    const changed: number[] = [];
    const stop = tasks.onChange(() => changed.push(changed.length));
    const id = '11111111-1111-4111-8111-111111111111';
    const created = await tasks.upsert({ id, ownerUserId: ADMIN, origin: 'user', title: 'A' });
    // A replacement runs the patch inside the transaction; it still counts once.
    await tasks.upsert({ id, ownerUserId: ADMIN, origin: 'user', title: 'B' }, created.revision);
    expect(changed).toHaveLength(2);
    await expect(tasks.patch(id, ADMIN, { title: 'C' }, 99)).rejects.toThrow(
      TaskRevisionConflictError,
    );
    expect(await tasks.delete(id, OTHER)).toBe(false);
    expect(changed).toHaveLength(2);
    await tasks.patch(id, ADMIN, { status: 'done' });
    expect(await tasks.delete(id, ADMIN)).toBe(true);
    expect(changed).toHaveLength(4);
    stop();
    await tasks.upsert({ id, ownerUserId: ADMIN, origin: 'user', title: 'D' });
    expect(changed).toHaveLength(4);
  });

  it('serializes concurrent saves without losing revisions', async () => {
    const input = { id: 'race', ownerUserId: ADMIN, origin: 'user' as const, title: 'Capture' };
    const first = await Promise.all([tasks().upsert(input), tasks().upsert(input)]);
    expect(first.map((task) => task.revision).sort()).toEqual([1, 2]);
    const next = await Promise.all([tasks().upsert(input), tasks().upsert(input)]);
    expect(next.map((task) => task.revision).sort()).toEqual([3, 4]);
    await expect(tasks().patch('race', ADMIN, { title: 'Stale' }, 3)).rejects.toBeInstanceOf(
      TaskRevisionConflictError,
    );
  });

  it('saves a capture and lists it by owner, project and General bucket', async () => {
    await tasks().upsert({ id: 't1', ownerUserId: ADMIN, origin: 'user', title: ' Fix badge ' });
    await tasks().upsert({
      id: 't2',
      ownerUserId: ADMIN,
      origin: 'user',
      title: 'Project idea',
      projectId: 'p1',
      sourceSessionId: 's1',
    });
    await tasks().upsert({ id: 't3', ownerUserId: OTHER, origin: 'user', title: 'Not mine' });

    const all = await tasks().list({ ownerUserId: ADMIN });
    expect(all.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(all[0]).toMatchObject({
      title: 'Fix badge',
      projectId: null,
      status: 'open',
      revision: 1,
    });
    expect(all[1]).toMatchObject({ projectId: 'p1', sourceSessionId: 's1', sessionId: null });

    const general = await tasks().list({ ownerUserId: ADMIN, projectId: null });
    expect(general.map((t) => t.id)).toEqual(['t1']);
    const project = await tasks().list({ ownerUserId: ADMIN, projectId: 'p1' });
    expect(project.map((t) => t.id)).toEqual(['t2']);
  });

  it('treats a repeated save of the same id as one task and bumps its revision', async () => {
    const first = await tasks().upsert({
      id: 't1',
      ownerUserId: ADMIN,
      origin: 'user',
      title: 'v1',
    });
    const second = await tasks().upsert({
      id: 't1',
      ownerUserId: ADMIN,
      origin: 'user',
      title: 'v2',
      projectId: 'p1',
    });
    expect(second).toMatchObject({ title: 'v2', projectId: 'p1', revision: first.revision + 1 });
    expect(await tasks().list({ ownerUserId: ADMIN })).toHaveLength(1);
  });

  it('never lets another user read, replace, patch or delete a task by id', async () => {
    await tasks().upsert({ id: 't1', ownerUserId: ADMIN, origin: 'user', title: 'Mine' });
    expect(await tasks().get('t1', OTHER)).toBeUndefined();
    await expect(
      tasks().upsert({ id: 't1', ownerUserId: OTHER, origin: 'user', title: 'Hijack' }),
    ).rejects.toBeInstanceOf(TaskNotFoundError);
    await expect(tasks().patch('t1', OTHER, { status: 'done' })).rejects.toBeInstanceOf(
      TaskNotFoundError,
    );
    expect(await tasks().delete('t1', OTHER)).toBe(false);
    expect((await tasks().get('t1', ADMIN))?.title).toBe('Mine');
  });

  it('patches with optimistic concurrency and tracks completion', async () => {
    const created = await tasks().upsert({
      id: 't1',
      ownerUserId: ADMIN,
      origin: 'user',
      title: 'T',
    });
    const started = await tasks().patch(
      't1',
      ADMIN,
      { status: 'in_progress', projectId: 'p1', sessionId: 's1' },
      1,
    );
    expect(started).toMatchObject({ status: 'in_progress', sessionId: 's1', revision: 2 });
    expect(started.completedAt).toBeNull();

    await expect(
      tasks().patch('t1', ADMIN, { status: 'done' }, created.revision),
    ).rejects.toMatchObject({ name: 'TaskRevisionConflictError', currentRevision: 2 });

    const done = await tasks().patch('t1', ADMIN, { status: 'done', result: 'Shipped in #12' }, 2);
    expect(done).toMatchObject({ status: 'done', result: 'Shipped in #12', revision: 3 });
    expect(done.completedAt).toBeInstanceOf(Date);

    const reopened = await tasks().patch('t1', ADMIN, { status: 'open' });
    expect(reopened.completedAt).toBeNull();
  });

  it("lists what a session's agent should see, across owners, in sort order", async () => {
    await tasks().upsert({
      id: 'a',
      ownerUserId: ADMIN,
      origin: 'user',
      title: 'A',
      projectId: 'p1',
      sessionId: 's1',
      sort: 2,
    });
    await tasks().upsert({
      id: 'b',
      ownerUserId: ADMIN,
      origin: 'agent',
      title: 'B',
      projectId: 'p1',
      sessionId: 's1',
      sort: 1,
    });
    await tasks().upsert({
      id: 'c',
      ownerUserId: ADMIN,
      origin: 'user',
      title: 'C',
      projectId: 'p1',
      sessionId: 's1',
      status: 'done',
    });
    await tasks().upsert({
      id: 'd',
      ownerUserId: ADMIN,
      origin: 'user',
      title: 'D',
      projectId: 'p1',
    });

    expect((await tasks().listAssigned('s1')).map((t) => t.id)).toEqual(['b', 'a']);
    expect(await tasks().assignedOwner('s1')).toBe(ADMIN);
    expect(await tasks().assignedOwner('s-none')).toBeUndefined();
  });

  it('turns a deleted project into General and a deleted session into unassigned', async () => {
    await tasks().upsert({
      id: 't1',
      ownerUserId: ADMIN,
      origin: 'user',
      title: 'T',
      projectId: 'p1',
      sessionId: 's1',
    });
    await ctx.db.deleteFrom('sessions').where('session_id', '=', 's1').execute();
    expect(await tasks().get('t1', ADMIN)).toMatchObject({ projectId: 'p1', sessionId: null });
    await ctx.db.deleteFrom('projects').where('id', '=', 'p1').execute();
    expect(await tasks().get('t1', ADMIN)).toMatchObject({ projectId: null });
  });

  it('lets the owner adopt an agent step into their own list', async () => {
    await tasks().upsert({
      id: 't1',
      ownerUserId: ADMIN,
      origin: 'agent',
      projectId: 'p1',
      title: 'Step',
      sessionId: 's1',
    });
    const adopted = await tasks().patch('t1', ADMIN, { origin: 'user', sessionId: null });
    expect(adopted).toMatchObject({ origin: 'user', sessionId: null, revision: 2 });
  });

  it('drops the agent’s unfinished steps when their session is deleted, and keeps the operator’s', async () => {
    const base = { ownerUserId: ADMIN, projectId: 'p1', sessionId: 's1' };
    await tasks().upsert({ ...base, id: 'step', origin: 'agent', title: 'Step' });
    await tasks().upsert({ ...base, id: 'done', origin: 'agent', title: 'Done', status: 'done' });
    await tasks().upsert({ ...base, id: 'mine', origin: 'user', title: 'Mine' });
    await ctx.store.deleteSession('s1');
    expect(await tasks().get('step', ADMIN)).toMatchObject({ status: 'dropped', sessionId: null });
    expect(await tasks().get('done', ADMIN)).toMatchObject({ status: 'done' });
    expect(await tasks().get('mine', ADMIN)).toMatchObject({ status: 'open', sessionId: null });
  });

  it('rejects empty titles and too many attachments', async () => {
    await expect(
      tasks().upsert({ id: 't1', ownerUserId: ADMIN, origin: 'user', title: '   ' }),
    ).rejects.toBeInstanceOf(TaskInputError);
    const attachments = Array.from({ length: 21 }, (_, i) => ({
      hash: `h${i}`,
      filename: `f${i}.png`,
      mimeType: 'image/png',
    }));
    await expect(
      tasks().upsert({ id: 't1', ownerUserId: ADMIN, origin: 'user', title: 'T', attachments }),
    ).rejects.toBeInstanceOf(TaskInputError);
  });

  it('attributes agent tasks to the assigning user, else to the project creator', async () => {
    expect(await tasks().agentTaskOwner('s1', 'p1')).toBe(ADMIN);
    expect(await tasks().agentTaskOwner('s1', null)).toBeUndefined();
    await tasks().upsert({
      id: 't1',
      ownerUserId: OTHER,
      origin: 'user',
      title: 'T',
      projectId: 'p1',
      sessionId: 's1',
    });
    expect(await tasks().agentTaskOwner('s1', 'p1')).toBe(OTHER);
  });

  it('stores title, detail and result as cipher envelopes, never plaintext', async () => {
    const cipher = createSecretCipher('0'.repeat(64));
    const store = new TaskStore(ctx.db, cipher);
    await store.upsert({
      id: 't1',
      ownerUserId: ADMIN,
      origin: 'agent',
      title: 'Rotate tokens',
      detail: 'auth.ts:12 leaks the refresh token',
    });
    await store.patch('t1', ADMIN, { status: 'done', result: 'fixed' });
    const raw = await ctx.db.selectFrom('tasks').selectAll().executeTakeFirstOrThrow();
    expect(isEncrypted(raw.title)).toBe(true);
    expect(isEncrypted(raw.detail ?? '')).toBe(true);
    expect(isEncrypted(raw.result ?? '')).toBe(true);
    expect(await store.get('t1', ADMIN)).toMatchObject({
      title: 'Rotate tokens',
      detail: 'auth.ts:12 leaks the refresh token',
      result: 'fixed',
    });
    expect(new TaskRevisionConflictError('t1', 3).currentRevision).toBe(3);
  });
});

describe('accepted planning tasks', () => {
  it('commits session tasks, event and backlog exactly once when decisions race', async () => {
    await tasks().upsert({
      id: 'existing',
      ownerUserId: ADMIN,
      projectId: 'p1',
      sessionId: 's1',
      origin: 'user',
      title: 'Existing task',
    });
    await ctx.store.startSessionPlanning('s1');
    const revision = await ctx.store.presentSessionPlan(
      's1',
      '# Plan\n## Goal\nFix gestures.\n## Steps\n1. **Threshold** — distinguish swipes.\n2. **Tests** — cover gestures.',
    );
    const enqueue = (id: string, r = revision!) =>
      ctx.store.enqueuePlanImplementation(
        { id, sessionId: 's1', prompt: 'Implement', opts: {} },
        r,
      );
    expect(await enqueue('stale', revision! - 1)).toBe(false);
    expect(await tasks().listAssigned('s1')).toHaveLength(1);
    expect((await Promise.all([enqueue('one'), enqueue('two')])).sort()).toEqual([false, true]);
    const assigned = await tasks().listAssigned('s1');
    expect(assigned.filter((task) => task.origin === 'agent').map((task) => task.title)).toEqual([
      'Threshold',
      'Tests',
    ]);
    expect(assigned.every((task) => task.ownerUserId === ADMIN)).toBe(true);
    expect(await ctx.store.listQueuedTurns()).toHaveLength(1);
    const updates = (await ctx.store.getEvents('s1')).filter(
      (event) => event.t === 'tasks_updated',
    );
    expect(updates).toHaveLength(1);
    expect(updates[0]).toMatchObject({
      origin: 'agent',
      change: 'added',
      taskIds: assigned.filter((task) => task.origin === 'agent').map((task) => task.id),
    });
  });

  it.each([
    'new prompt',
    'replacement turn',
    'same turn id with new anchor',
    'queued prompt',
    'unchanged',
  ] as const)('fences chat consent against %s before committing tasks or work', async (change) => {
    await ctx.store.startSessionPlanning('s1');
    const revision = await ctx.store.presentSessionPlan('s1', '1. Accepted step');
    const prompt = await ctx.store.appendEvent('s1', {
      t: 'prompt',
      text: 'Implement plan',
      initiatedBy: { userId: ADMIN },
    });
    await ctx.store.markTurnRunning({ sessionId: 's1', promptSeq: prompt.seq });
    await ctx.store.bindTurnIdentity('s1', { turnId: 't1', startCommandId: 'c1' });
    const consent = { turnId: 't1', promptSeq: prompt.seq, runningPromptSeq: prompt.seq };
    // The user can revoke approval while dispatch is awaiting other work.
    if (change === 'new prompt') {
      await ctx.store.appendEvent('s1', {
        t: 'prompt',
        text: 'Wait, do not implement',
        steered: true,
        initiatedBy: { userId: ADMIN },
      });
    } else if (change === 'replacement turn') {
      await ctx.store.bindTurnIdentity('s1', { turnId: 't2', startCommandId: 'c2' });
    } else if (change === 'queued prompt') {
      await ctx.store.enqueueTurn({ id: 'cancel', sessionId: 's1', prompt: 'Wait', opts: {} });
    } else if (change === 'same turn id with new anchor') {
      await ctx.store.markTurnRunning({ sessionId: 's1', promptSeq: prompt.seq + 1 });
      await ctx.store.bindTurnIdentity('s1', { turnId: 't1', startCommandId: 'c2' });
    }
    const accepted = await ctx.store.enqueuePlanImplementation(
      { id: 'implementation', sessionId: 's1', prompt: 'Implement', opts: {} },
      revision!,
      undefined,
      consent,
    );
    expect(accepted).toBe(change === 'unchanged');
    expect((await ctx.store.getSession('s1'))?.planning).toBe(
      change === 'unchanged' ? 'implemented' : 'active',
    );
    expect(await ctx.store.listQueuedTurns()).toHaveLength(
      change === 'unchanged' || change === 'queued prompt' ? 1 : 0,
    );
    expect(await tasks().listAssigned('s1')).toHaveLength(change === 'unchanged' ? 1 : 0);
  });
  it('rolls back acceptance and tasks when persistence fails', async () => {
    await tasks().upsert({
      id: 'existing',
      ownerUserId: ADMIN,
      projectId: 'p1',
      sessionId: 's1',
      origin: 'user',
      title: 'Existing task',
    });
    await ctx.store.startSessionPlanning('s1');
    const revision = await ctx.store.presentSessionPlan('s1', '1. Accepted step');
    await ctx.store.enqueueTurn({ id: 'duplicate', sessionId: 's1', prompt: 'Existing', opts: {} });
    await expect(
      ctx.store.enqueuePlanImplementation(
        { id: 'duplicate', sessionId: 's1', prompt: 'Implement', opts: {} },
        revision!,
      ),
    ).rejects.toThrow();
    expect((await ctx.store.getSession('s1'))?.planning).toBe('active');
    expect(await tasks().listAssigned('s1')).toHaveLength(1);
    expect(
      (await ctx.store.getEvents('s1')).filter((event) => event.t === 'tasks_updated'),
    ).toEqual([]);
  });
});
