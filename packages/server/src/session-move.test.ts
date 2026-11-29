import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, it, expect, vi } from 'vitest';
import type { ProjectRecord } from '@verity/store';
import { createTestDb, type TestDb } from '@verity/store/testing';
import { Conductor, InMemoryEventBus } from '@verity/session';
import { buildServer } from './server.js';
import { projectClonePath, type Provisioner } from './provisioner.js';
import type { PreviewShareManager } from './preview-share-manager.js';
import type { ProjectRuntime } from './project-runtime.js';
import { moveGit } from './session-move-files.js';
let ctx: TestDb;
let root: string;
beforeAll(async () => {
  ctx = await createTestDb();
  root = await mkdtemp(join(tmpdir(), 'verity-project-move-'));
});
afterAll(async () => {
  await ctx.close();
  await rm(root, { recursive: true, force: true });
});
it('moves real Git work and history, retries once, and cold-starts a Claude-origin session', async () => {
  const projects: ProjectRecord[] = [];
  for (const id of ['move-source', 'move-target']) {
    const project = await ctx.store.upsertProject({
      id,
      owner: 'local',
      repo: id,
      kind: 'local',
      containerName: id,
      state: 'active',
    });
    projects.push(project);
    const clone = projectClonePath(root, project);
    await mkdir(clone, { recursive: true });
    await moveGit(clone, 'init', '-b', 'main');
    await moveGit(clone, 'config', 'user.name', 'Test');
    await moveGit(clone, 'config', 'user.email', 'test@example.test');
    await moveGit(clone, 'commit', '--allow-empty', '-m', 'initial');
  }
  const source = projectClonePath(root, projects[0]!);
  const sourceWorktree = join(source, '.verity-sessions', 'original');
  await moveGit(source, 'worktree', 'add', '-b', 'original', sourceWorktree);
  await writeFile(join(sourceWorktree, 'new.txt'), 'uncommitted');
  await ctx.store.createSession({
    sessionId: 'moved',
    projectId: projects[0]!.id,
    worktree: sourceWorktree,
    model: 'claude-opus-4-8',
  });
  let prompt: string | undefined = '';
  let cwd: string | undefined = '';
  let resume: string | undefined = 'unset';
  const conductor = new Conductor({
    store: ctx.store,
    worktreeExists: async () => true,
    backend: {
      run: async (opts) => {
        prompt = opts.prompt;
        cwd = opts.cwd;
        resume = opts.resumeSessionId;
        return { sessionId: 'new-thread', exitCode: 0, stderr: '', aborted: false };
      },
    },
  });
  const recover = vi.spyOn(conductor, 'recover');
  const preview = await ctx.store.createDevServer({
    projectId: projects[0]!.id,
    command: 'npm start',
  });
  await ctx.store.updateDevServer(preview.id, { previewSessionId: 'moved' });
  const runtimeResult = { projectId: projects[0]!.id, running: true, url: null, pid: '1' };
  const start = vi
    .fn()
    .mockRejectedValueOnce(new Error('restart interrupted'))
    .mockResolvedValue(runtimeResult);
  const stop = vi.fn().mockResolvedValue({ ...runtimeResult, running: false });
  const revokeShares = vi.fn(async () => undefined);
  const app = buildServer({
    eventStore: ctx.store,
    conductor,
    bus: new InMemoryEventBus(),
    projectCloneRoot: root,
    projectRuntime: {
      startDevServer: start,
      stopDevServer: stop,
      devServerStatus: async () => runtimeResult,
    } as unknown as ProjectRuntime,
    previewShareManager: {
      beginSessionMove: async () => () => undefined,
      revokeSessionShares: revokeShares,
      isAvailable: () => false,
      changes: { onChange: () => () => undefined },
    } as unknown as PreviewShareManager,
    provisioner: {
      syncProjectCheckout: async () => undefined,
      withProjectExclusiveMutation: async <T>(_id: string, fn: () => Promise<T>) => await fn(),
    } as unknown as Provisioner,
  });
  await app.ready();
  expect(recover).toHaveBeenCalledOnce();
  // Recovery must not mistake newly seeded history for an abandoned turn and replay it.
  await recover.mock.results[0]!.value;
  await ctx.store.appendEvent('moved', {
    t: 'session',
    id: 'moved',
    model: 'claude-opus-4-8',
    worktree: sourceWorktree,
  });
  await ctx.store.appendEvent('moved', { t: 'prompt', text: 'Remember the blue lighthouse.' });
  try {
    const admission = await conductor.tryMoveSession('moved', async () => {
      await expect(conductor.dispatchTurn('moved', 'must not queue')).rejects.toThrow();
    });
    expect(admission.ran).toBe(true);
    expect(await ctx.store.listQueuedTurns()).toEqual([]);
    const targetClone = projectClonePath(root, projects[1]!);
    await writeFile(join(targetClone, 'new.txt'), 'conflict');
    await moveGit(targetClone, 'add', 'new.txt');
    await moveGit(targetClone, 'commit', '-m', 'conflicting target');
    start.mockReset().mockResolvedValue(runtimeResult);
    const failedOperation = randomUUID();
    const conflict = await app.inject({
      method: 'POST',
      url: '/sessions/moved/project',
      payload: { project: projects[1]!.id, operationId: failedOperation },
    });
    expect(conflict.statusCode).toBe(409);
    const preparation = await ctx.store.getSessionMove('moved', failedOperation);
    expect(preparation).toBeDefined();
    await expect(readFile(join(preparation!.target_worktree, '.git'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect((await moveGit(targetClone, 'branch', '--list', preparation!.branch)).length).toBe(0);
    await moveGit(targetClone, 'rm', 'new.txt');
    await moveGit(targetClone, 'commit', '-m', 'remove conflict');
    stop.mockClear();
    start
      .mockReset()
      .mockRejectedValueOnce(new Error('restart interrupted'))
      .mockResolvedValue(runtimeResult);
    const originalSession = await ctx.store.getSession('moved');
    const payload = { project: projects[1]!.id, operationId: randomUUID() };
    const response = await app.inject({ method: 'POST', url: '/sessions/moved/project', payload });
    expect(response.statusCode, response.body).toBe(200);
    expect(await ctx.store.listMovePreviewRestarts()).toHaveLength(0);
    expect((await ctx.store.getDevServer(preview.id))?.previewSessionId).toBeNull();
    const recovered = await app.inject({ method: 'POST', url: '/sessions/moved/project', payload });
    expect(recovered.statusCode, recovered.body).toBe(200);
    expect(await ctx.store.listMovePreviewRestarts()).toHaveLength(0);
    // Historical configurations must never restart processes after a session move.
    expect(stop).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    const moved = recovered.json<{ worktree: string; retainedWorktree: string }>();
    expect(await readFile(join(moved.worktree, 'new.txt'), 'utf8')).toBe('uncommitted');
    expect(await readFile(join(moved.retainedWorktree, 'new.txt'), 'utf8')).toBe('uncommitted');
    const retry = await app.inject({ method: 'POST', url: '/sessions/moved/project', payload });
    expect(retry.json()).toEqual(recovered.json());
    // Model another request committing after the initial reads but before this request acquires admission.
    const sessionLookup = vi.spyOn(ctx.store, 'getSession').mockResolvedValueOnce(originalSession);
    const moveLookup = vi.spyOn(ctx.store, 'getSessionMove').mockResolvedValueOnce(undefined);
    const mismatchedRetry = await app.inject({
      method: 'POST',
      url: '/sessions/moved/project',
      payload: { ...payload, onCommits: 'leave' },
    });
    expect(mismatchedRetry.statusCode).toBe(409);
    expect(mismatchedRetry.body).toContain('operation_conflict');
    moveLookup.mockRestore();
    sessionLookup.mockRestore();

    await conductor.sendTurn('moved', 'Continue.');
    expect(resume).toBeUndefined();
    expect(cwd).toBe(moved.worktree);
    expect(prompt).toContain('blue lighthouse');
    expect(prompt).toContain('This session moved to project');
    expect(prompt).not.toContain('sole agent on this session, branch, and worktree');
    const blocked = await conductor.tryRunExclusive('moved', () =>
      app.inject({
        method: 'POST',
        url: '/sessions/moved/project',
        payload: { project: projects[0]!.id, operationId: randomUUID() },
      }),
    );
    expect(blocked.ran && blocked.value.statusCode).toBe(409);
    await moveGit(moved.worktree, 'add', 'new.txt');
    await moveGit(moved.worktree, 'commit', '-m', 'session work');
    const commitGate = await app.inject({
      method: 'POST',
      url: '/sessions/moved/project',
      payload: { project: projects[0]!.id, operationId: randomUUID() },
    });
    expect(commitGate.statusCode).toBe(409);
    expect(commitGate.json()).toMatchObject({ code: 'source_commits' });
    expect(revokeShares).toHaveBeenCalledExactlyOnceWith(projects[0]!.id, 'moved');
  } finally {
    await app.close();
  }
});

it('discards retired configured-server restart work during startup', async () => {
  for (const id of ['recovery-source', 'recovery-target']) {
    await ctx.store.upsertProject({
      id,
      owner: 'local',
      repo: id,
      kind: 'local',
      containerName: id,
      state: 'active',
    });
  }
  await ctx.store.createSession({
    sessionId: 'recovery',
    projectId: 'recovery-source',
    worktree: '/recovery/source',
    model: 'claude-opus-4-8',
  });
  const preview = await ctx.store.createDevServer({
    projectId: 'recovery-source',
    command: 'npm start',
  });
  await ctx.store.prepareSessionMove({
    sessionId: 'recovery',
    operationId: 'recover',
    sourceProjectId: 'recovery-source',
    sourceWorktree: '/recovery/source',
    targetProjectId: 'recovery-target',
    targetWorktree: '/recovery/target',
    branch: 'recovery',
    onCommits: 'block',
  });
  await ctx.store.commitSessionMove('recovery', 'recover', 'Moved', '{}');
  await ctx.store.setMovePreviewRestart('recovery', 'recover', [preview.id]);
  const app = buildServer({
    eventStore: ctx.store,
    bus: new InMemoryEventBus(),
    conductor: new Conductor({ store: ctx.store }),
    projectRuntime: {
      startDevServer: async () => {
        throw new Error('runtime unavailable');
      },
    } as unknown as ProjectRuntime,
  });
  try {
    await app.ready();
    expect(
      (await ctx.store.getSessionMove('recovery', 'recover'))?.preview_restart_json,
    ).toBeNull();
  } finally {
    await app.close();
  }
});
it('moves pending Documents without Git and retains the source working copy on retry', async () => {
  const { documentWorkspace } = await import('./document-workspace.js');
  const dataRoot = join(root, 'document-data');
  const source = await ctx.store.upsertProject({
    id: 'docs-source',
    owner: '__local__',
    repo: 'source',
    kind: 'local',
    state: 'active',
    containerName: 'docs-source',
  });
  const target = await ctx.store.upsertProject({
    id: 'docs-target',
    owner: '__local__',
    repo: 'target',
    kind: 'local',
    state: 'active',
    containerName: 'docs-target',
  });
  const canonical = join(dataRoot, 'knowledge', source.id, 'insights');
  await mkdir(canonical, { recursive: true });
  await writeFile(join(canonical, 'published.md'), 'Stays in source');
  const view = join(projectClonePath(root, source), '.verity-document-sessions', 'original');
  await documentWorkspace(dataRoot, source.id, view).prepare();
  await writeFile(join(view, 'draft.md'), 'Pending draft');
  await ctx.store.createSession({
    sessionId: 'docs-moved',
    projectId: source.id,
    worktree: view,
    model: 'm',
  });
  const conductor = new Conductor({ store: ctx.store, worktreeExists: async () => true });
  const app = buildServer({
    eventStore: ctx.store,
    conductor,
    bus: new InMemoryEventBus(),
    dataRoot,
    projectCloneRoot: root,
    provisioner: {
      withProjectExclusiveMutation: async <T>(_id: string, fn: () => Promise<T>) => fn(),
    } as unknown as Provisioner,
  });
  try {
    const operationId = randomUUID();
    const request = {
      method: 'POST' as const,
      url: '/sessions/docs-moved/project',
      payload: { project: target.id, operationId, onCommits: 'leave' },
    };
    const moved = await app.inject(request);
    expect(moved.statusCode).toBe(200);
    expect((await ctx.store.getSession('docs-moved'))?.worktree).toContain(
      '.verity-document-sessions/document-move-',
    );
    expect(
      await readFile(
        join(
          dataRoot,
          'knowledge',
          target.id,
          'insights',
          'Transferred edits',
          operationId,
          'draft.md',
        ),
        'utf8',
      ),
    ).toBe('Pending draft');
    await expect(
      readFile(join(dataRoot, 'knowledge', target.id, 'insights', 'published.md')),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(view, 'draft.md'), 'utf8')).toBe('Pending draft');
    const retry = await app.inject(request);
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toEqual(moved.json());
  } finally {
    await app.close();
  }
});

it.each([false, true])(
  'moves a local Code session without publishing Documents from a failed move: commitFailure=%s',
  async (commitFailure) => {
    const suffix = commitFailure ? 'failed' : 'moved';
    const sessionId = `unmigrated-${suffix}`;
    const source = await ctx.store.upsertProject({
      id: `unmigrated-source-${suffix}`,
      owner: '__local__',
      repo: `legacy-${suffix}`,
      kind: 'local',
      state: 'active',
      containerName: `unmigrated-source-${suffix}`,
    });
    const target = await ctx.store.upsertProject({
      id: `plain-target-${suffix}`,
      owner: '__local__',
      repo: `documents-${suffix}`,
      kind: 'local',
      state: 'active',
      containerName: `plain-target-${suffix}`,
    });
    const worktree = join(projectClonePath(root, source), '.verity-sessions', 'legacy');
    for (const project of [source, target]) {
      const clone = projectClonePath(root, project);
      await mkdir(clone, { recursive: true });
      await moveGit(clone, 'init', '-b', 'main');
      await moveGit(clone, 'config', 'user.name', 'Test');
      await moveGit(clone, 'config', 'user.email', 'test@example.test');
      await moveGit(
        clone,
        '-c',
        'commit.gpgsign=false',
        'commit',
        '--allow-empty',
        '-m',
        'initial',
      );
    }
    await moveGit(projectClonePath(root, source), 'worktree', 'add', '-b', 'legacy', worktree);
    await writeFile(join(worktree, 'code.ts'), 'retained code');
    await ctx.store.createSession({
      sessionId,
      projectId: source.id,
      worktree,
      model: 'm',
    });
    const dataRoot = join(root, 'document-data');
    const { documentWorkspace, documentViewForSession } = await import('./document-workspace.js');
    const view = documentViewForSession({ sessionId, worktree })!;
    await documentWorkspace(dataRoot, source.id, view).prepare();
    await writeFile(join(view, 'draft.md'), 'pending document');
    const operationId = randomUUID();
    const app = buildServer({
      eventStore: ctx.store,
      conductor: new Conductor({ store: ctx.store }),
      bus: new InMemoryEventBus(),
      dataRoot,
      projectCloneRoot: root,
      provisioner: {
        withProjectExclusiveMutation: async <T>(_id: string, fn: () => Promise<T>) => fn(),
      } as unknown as Provisioner,
    });
    const commit = commitFailure
      ? vi
          .spyOn(ctx.store, 'commitSessionMove')
          .mockRejectedValueOnce(new Error('forced move persistence failure'))
      : undefined;
    try {
      const response = await app.inject({
        method: 'POST',
        url: `/sessions/${sessionId}/project`,
        payload: { project: target.id, operationId, onCommits: 'leave' },
      });
      if (commitFailure) {
        expect(response.statusCode).toBe(500);
        expect((await ctx.store.getSession(sessionId))?.projectId).toBe(source.id);
        await expect(
          readFile(
            join(
              dataRoot,
              'knowledge',
              target.id,
              'insights',
              'Transferred edits',
              operationId,
              'draft.md',
            ),
          ),
        ).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await readFile(join(view, 'draft.md'), 'utf8')).toBe('pending document');
        return;
      }
      expect(response.statusCode).toBe(200);
      const moved = (await ctx.store.getSession(sessionId))!;
      expect(moved.projectId).toBe(target.id);
      expect(await readFile(join(moved.worktree, 'code.ts'), 'utf8')).toBe('retained code');
      expect(
        await readFile(
          join(
            dataRoot,
            'knowledge',
            target.id,
            'insights',
            'Transferred edits',
            operationId,
            'draft.md',
          ),
          'utf8',
        ),
      ).toBe('pending document');
      expect(await readFile(join(view, 'draft.md'), 'utf8')).toBe('pending document');
      expect(await readFile(join(worktree, 'code.ts'), 'utf8')).toBe('retained code');
    } finally {
      commit?.mockRestore();
      await app.close();
    }
  },
);
