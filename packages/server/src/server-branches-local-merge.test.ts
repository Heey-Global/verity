import { createSealableSecretCipher, LOCAL_PROJECT_OWNER } from '@verity/store';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createAuthTokenRegistry } from './auth.js';
import {
  BaseCheckoutStrandedError,
  BaseCheckoutUnavailableError,
  DirtyWorktreeError,
  InvalidBranchNameError,
  MergeConflictError,
  NothingToMergeError,
  type GitOutput,
} from './branches.js';
import { SandboxUnavailableError } from './sandbox-git.js';
import {
  branchSvc,
  bus,
  conductor,
  ctx,
  dispatchTurn,
  isBusy,
  runExclusive,
  sendTurn,
  tryRunExclusive,
} from './server-fixture.test-helper.js';
import { buildServer } from './server.js';

describe('POST /sessions/:id/merge (project without GitHub)', () => {
  const localIsDirty = vi.fn<(wt: string) => Promise<boolean>>();
  let approveSave = true;
  let currentTip = 'approved-tip';
  beforeEach(() => {
    localIsDirty.mockReset();
    localIsDirty.mockResolvedValue(false);
    approveSave = true;
    currentTip = 'approved-tip';
    sandboxGit.mockClear();
  });
  const localProject = {
    id: 'p1',
    owner: LOCAL_PROJECT_OWNER,
    repo: 'notes',
    containerName: 'dev-local-notes',
    kind: 'local' as const,
    state: 'active' as const,
  };

  // The merge's git runs in the project's container, so the route builds a runner per
  // project instead of using the branch service's own. Here it only has to be
  // recognisable: the service is a stub, and what matters is WHICH runner reaches it.
  const sandboxGit = vi.fn<GitOutput>(async (args) => {
    if (args.includes('--verify') && !approveSave) throw new Error('approval ref absent');
    if (args.includes('--verify')) return 'approved-tip\n';
    return args.includes('rev-parse') ? `${currentTip}\n` : '';
  });
  const sandboxGitFor = vi.fn<(project: { id: string }, clonePath: string) => GitOutput>(
    () => sandboxGit,
  );

  const buildLocal = (
    overrides: Partial<Parameters<typeof buildServer>[0]> = {},
  ): ReturnType<typeof buildServer> =>
    buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branches: { ...branchSvc, isDirty: localIsDirty },
      projectCloneRoot: '/clones',
      sandboxGit: sandboxGitFor,
      ...overrides,
    });

  const seedLocalSession = async (): Promise<void> => {
    await ctx.store.upsertProject(localProject);
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'm',
      projectId: 'p1',
    });
  };

  it('commits through the agent before adding the session work to the project', async () => {
    await seedLocalSession();
    const app = buildLocal();

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/save-to-project' });

    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ accepted: true });
    await vi.waitFor(() => expect(branchSvc.mergeIntoLocalBase).toHaveBeenCalledOnce());
    expect(sendTurn).toHaveBeenCalledWith(
      's1',
      expect.stringContaining('Review the working tree'),
      {},
      'Save to project',
      {},
    );
    expect(sendTurn.mock.invocationCallOrder[0]).toBeLessThan(
      branchSvc.mergeIntoLocalBase.mock.invocationCallOrder[0]!,
    );
    await app.close();
  });

  it('does not add the branch when the commit turn is cancelled', async () => {
    await seedLocalSession();
    sendTurn.mockResolvedValueOnce({ exitCode: 0, aborted: true });
    const app = buildLocal();

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/save-to-project' });

    expect(res.statusCode).toBe(202);
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    expect(branchSvc.mergeIntoLocalBase).not.toHaveBeenCalled();
    await app.close();
  });

  it('does not add clean, committed work when the agent declines to save it', async () => {
    await seedLocalSession();
    approveSave = false;
    const app = buildLocal();

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/save-to-project' });

    expect(res.statusCode).toBe(202);
    await vi.waitFor(() => expect(sendTurn).toHaveBeenCalledOnce());
    await vi.waitFor(() =>
      expect(sandboxGit).toHaveBeenCalledWith(expect.arrayContaining(['--verify'])),
    );
    expect(localIsDirty).not.toHaveBeenCalled();
    expect(branchSvc.mergeIntoLocalBase).not.toHaveBeenCalled();
    await app.close();
  });

  it('refuses when the branch changes before the exclusive merge begins', async () => {
    await seedLocalSession();
    tryRunExclusive.mockImplementationOnce(async (_id, fn) => {
      currentTip = 'changed-tip';
      return { ran: true, value: await fn() };
    });
    const app = buildLocal();

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/save-to-project' });

    expect(res.statusCode).toBe(202);
    await vi.waitFor(() =>
      expect(dispatchTurn).toHaveBeenCalledWith(
        's1',
        expect.stringContaining('changed after the agent approved it'),
        undefined,
        { displayPrompt: 'Save to project needs attention' },
      ),
    );
    expect(branchSvc.mergeIntoLocalBase).not.toHaveBeenCalled();
    await app.close();
  });

  it('does not add a partial version while file changes remain', async () => {
    await seedLocalSession();
    localIsDirty.mockResolvedValueOnce(true);
    const app = buildLocal();

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/save-to-project' });

    expect(res.statusCode).toBe(202);
    await vi.waitFor(() =>
      expect(dispatchTurn).toHaveBeenCalledWith(
        's1',
        expect.stringContaining('still uncommitted'),
        undefined,
        { displayPrompt: 'Save to project needs attention' },
      ),
    );
    expect(branchSvc.mergeIntoLocalBase).not.toHaveBeenCalled();
    await app.close();
  });

  // Under authentication the gateway refuses every tool call in a turn that has no initiator,
  // so the save's own turns must run for the user who asked for them.
  it('runs the save and its follow-up turns for the authenticated caller', async () => {
    await seedLocalSession();
    localIsDirty.mockResolvedValueOnce(true);
    const registry = await createAuthTokenRegistry(ctx.store, { enabled: true });
    const { token } = await registry.mint('phone');
    const caller = registry.resolveUserId(token);
    expect(caller).toBeDefined();
    const app = buildLocal({ authRegistry: registry, secretCipher: createSealableSecretCipher() });

    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/save-to-project',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(202);
    await vi.waitFor(() =>
      expect(dispatchTurn).toHaveBeenCalledWith(
        's1',
        expect.stringContaining('still uncommitted'),
        undefined,
        { displayPrompt: 'Save to project needs attention', initiatedBy: { userId: caller } },
      ),
    );
    expect(sendTurn).toHaveBeenCalledWith(
      's1',
      expect.stringContaining('Review the working tree'),
      {},
      'Save to project',
      { initiatedBy: { userId: caller } },
    );
    await app.close();
  });

  it('runs the merged follow-up turn for the authenticated caller', async () => {
    await seedLocalSession();
    branchSvc.mergeIntoLocalBase.mockResolvedValue({
      base: 'main',
      branch: 'feat/notes',
      mergedTip: 'deadbee',
      baseTip: 'merged11',
    });
    branchSvc.resetToLocalBase.mockResolvedValue({ base: 'main', deletedBranch: 'feat/notes' });
    const registry = await createAuthTokenRegistry(ctx.store, { enabled: true });
    const { token } = await registry.mint('phone');
    const caller = registry.resolveUserId(token);
    const app = buildLocal({ authRegistry: registry, secretCipher: createSealableSecretCipher() });

    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/merge',
      headers: { authorization: `Bearer ${token}` },
    });

    expect(res.statusCode).toBe(200);
    expect(dispatchTurn).toHaveBeenCalledWith(
      's1',
      expect.stringContaining('detached at the merged commit'),
      undefined,
      { displayPrompt: 'Saved to project', initiatedBy: { userId: caller } },
    );
    await app.close();
  });

  it('keeps the save running after the response and rejects a second request', async () => {
    await seedLocalSession();
    let finishTurn!: () => void;
    sendTurn.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        finishTurn = resolve;
      });
      return { exitCode: 0, aborted: false };
    });
    const app = buildLocal();

    const first = await app.inject({ method: 'POST', url: '/sessions/s1/save-to-project' });
    const second = await app.inject({ method: 'POST', url: '/sessions/s1/save-to-project' });

    expect(first.statusCode).toBe(202);
    expect(second.statusCode).toBe(409);
    expect(branchSvc.mergeIntoLocalBase).not.toHaveBeenCalled();
    finishTurn();
    await vi.waitFor(() => expect(branchSvc.mergeIntoLocalBase).toHaveBeenCalledOnce());
    await app.close();
  });

  it('merges into the project clone, resets the worktree and tells the agent where it landed', async () => {
    await seedLocalSession();
    branchSvc.mergeIntoLocalBase.mockResolvedValue({
      base: 'main',
      branch: 'feat/notes',
      mergedTip: 'deadbee',
      baseTip: 'merged11',
    });
    branchSvc.resetToLocalBase.mockResolvedValue({ base: 'main', deletedBranch: 'feat/notes' });
    const app = buildLocal();

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/merge' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ merged: true, base: 'main', branch: 'feat/notes' });
    expect(branchSvc.mergeIntoLocalBase).toHaveBeenCalledWith('/wt/s1', '/clones/__local__-notes', {
      git: sandboxGit,
    });
    // The whole merge result is threaded through: the branch tip lets the cleanup refuse
    // to delete a branch that has moved on since, and the base tip is the commit the
    // worktree is to land on. Neither is exposed in the response.
    expect(branchSvc.resetToLocalBase).toHaveBeenCalledWith(
      '/wt/s1',
      'main',
      { base: 'main', branch: 'feat/notes', mergedTip: 'deadbee', baseTip: 'merged11' },
      { git: sandboxGit },
    );
    expect(dispatchTurn).toHaveBeenCalledWith(
      's1',
      expect.stringContaining('detached at the merged commit'),
      undefined,
      { displayPrompt: 'Saved to project' },
    );
    await app.close();
  });

  // The worktree reset detaches HEAD and drops the branch, so it must never run
  // beside a live turn — a turn can start between the busy check and the merge
  // landing. `runExclusive` both waits for idle and holds the lock while it runs.
  it('defers the worktree reset and the agent turn until the session is idle', async () => {
    await seedLocalSession();
    const app = buildLocal();
    const deferred: (() => Promise<void>)[] = [];
    runExclusive.mockImplementation(async (_id, fn) => {
      deferred.push(fn);
    });

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/merge' });

    expect(res.statusCode).toBe(200);
    expect(branchSvc.resetToLocalBase).not.toHaveBeenCalled();
    expect(dispatchTurn).not.toHaveBeenCalled();
    for (const fn of deferred) await fn();
    expect(branchSvc.resetToLocalBase).toHaveBeenCalledWith(
      '/wt/s1',
      'main',
      expect.objectContaining({ mergedTip: 'abc1234', baseTip: 'merge123' }),
      { git: sandboxGit },
    );
    expect(dispatchTurn).toHaveBeenCalled();
    await app.close();
  });

  // "Idle" only means no turn is in flight at that instant: a turn can have run and
  // committed between the merge and the deferred cleanup. The cleanup then declines to
  // reset, and the turn must say so rather than claim a detached, deleted branch.
  it('tells the agent the branch was kept when the cleanup declines to reset it', async () => {
    await seedLocalSession();
    branchSvc.resetToLocalBase.mockResolvedValue({ base: 'main', skipped: true });
    const app = buildLocal();

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/merge' });

    expect(res.statusCode).toBe(200);
    const prompt = dispatchTurn.mock.calls[0]?.[1] as string;
    const { note } = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)) as { note: string };
    expect(note).toContain('was merged into "main"');
    expect(note).toContain('merge again');
    expect(note).not.toContain('detached at the merged commit');
    expect(note).not.toContain('did not fully complete');
    await app.close();
  });

  // The two cleanup steps are not atomic together: the worktree can end up detached
  // while the branch survives (it moved on between the tip check and the delete). The
  // turn has to state both halves, or the commits left on that branch read as merged.
  it('tells the agent when the worktree was detached but the branch was kept', async () => {
    await seedLocalSession();
    branchSvc.resetToLocalBase.mockResolvedValue({ base: 'main', retainedBranch: 'feat/notes' });
    const app = buildLocal();

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/merge' });

    expect(res.statusCode).toBe(200);
    const prompt = dispatchTurn.mock.calls[0]?.[1] as string;
    const { note } = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)) as { note: string };
    expect(note).toContain('detached at that merged commit');
    expect(note).toContain('"feat/notes" was kept');
    expect(note).toContain('merge again');
    expect(note).not.toContain('was deleted');
    await app.close();
  });

  // The merge has already landed at this point, so the turn must report it — but it
  // must not claim a cleanup that may or may not have partially happened.
  it('still reports the merge when the worktree cleanup afterwards fails', async () => {
    await seedLocalSession();
    branchSvc.resetToLocalBase.mockRejectedValue(new Error('checkout failed'));
    const app = buildLocal();

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/merge' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ merged: true, base: 'main', branch: 'feat/thing' });
    const prompt = dispatchTurn.mock.calls[0]?.[1] as string;
    const { note } = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)) as { note: string };
    expect(note).toContain('was merged into "main"');
    expect(note).toContain('did not fully complete');
    expect(note).not.toContain('detached at the merged commit');
    await app.close();
  });

  it('merges into the clone directory a project pins rather than the derived one', async () => {
    await ctx.store.upsertProject({ ...localProject, cloneDir: 'notes' });
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'm',
      projectId: 'p1',
    });
    const app = buildLocal();

    expect((await app.inject({ method: 'POST', url: '/sessions/s1/merge' })).statusCode).toBe(200);
    expect(branchSvc.mergeIntoLocalBase).toHaveBeenCalledWith('/wt/s1', '/clones/notes', {
      git: sandboxGit,
    });
    await app.close();
  });

  it('refuses a GitHub-backed project, which merges through its pull request', async () => {
    await ctx.store.upsertProject({
      id: 'p1',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: '/wt/s1',
      model: 'm',
      projectId: 'p1',
    });
    const app = buildLocal();

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/merge' });

    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/pull request/i);
    expect(branchSvc.mergeIntoLocalBase).not.toHaveBeenCalled();
    await app.close();
  });

  it('refuses while a turn is in flight, before touching the repository', async () => {
    await seedLocalSession();
    isBusy.mockReturnValue(true);
    const app = buildLocal();

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/merge' });

    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/busy/);
    expect(branchSvc.mergeIntoLocalBase).not.toHaveBeenCalled();
    await app.close();
  });

  // A busy CHECK only holds for the instant it is read; the merge reads the branch tip
  // and commits it, so a turn starting midway would leave commits out of a merge the
  // operator is told succeeded. The route therefore claims the turn lock for the whole
  // merge — when the claim fails, nothing touches the repository.
  it('runs the merge under a claimed turn lock rather than a bare busy check', async () => {
    await seedLocalSession();
    tryRunExclusive.mockResolvedValue({ ran: false });
    const app = buildLocal();

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/merge' });

    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/busy/);
    expect(branchSvc.mergeIntoLocalBase).not.toHaveBeenCalled();
    await app.close();
  });

  it('maps a conflicting merge to 409 naming both branches', async () => {
    await seedLocalSession();
    branchSvc.mergeIntoLocalBase.mockRejectedValue(new MergeConflictError('feat/notes', 'main'));
    const app = buildLocal();

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/merge' });

    expect(res.statusCode).toBe(409);
    expect(res.json().error).toContain('"feat/notes" conflicts with "main"');
    expect(dispatchTurn).not.toHaveBeenCalled();
    await app.close();
  });

  it('maps a dirty worktree and an unusable base checkout to 409 without leaking the host path', async () => {
    await seedLocalSession();
    branchSvc.mergeIntoLocalBase.mockRejectedValue(new DirtyWorktreeError('/wt/s1'));
    const app = buildLocal();
    const dirty = await app.inject({ method: 'POST', url: '/sessions/s1/merge' });
    expect(dirty.statusCode).toBe(409);
    expect(dirty.json().error).toMatch(/uncommitted changes/);

    branchSvc.mergeIntoLocalBase.mockRejectedValue(
      new BaseCheckoutUnavailableError('/clones/__local__-notes', 'it has uncommitted changes'),
    );
    const unavailable = await app.inject({ method: 'POST', url: '/sessions/s1/merge' });
    expect(unavailable.statusCode).toBe(409);
    expect(unavailable.json().error).not.toContain('/clones');
    await app.close();
  });

  it('maps an option-shaped ref name to 409', async () => {
    await seedLocalSession();
    branchSvc.mergeIntoLocalBase.mockRejectedValue(new InvalidBranchNameError('-x'));
    const app = buildLocal();

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/merge' });

    expect(res.statusCode).toBe(409);
    expect(res.json().error).toContain('rename the branch');
    expect(dispatchTurn).not.toHaveBeenCalled();
    await app.close();
  });

  // The merge runs in the project's own container, against the clone mounted there —
  // that is what makes a repository the session controls safe to merge. The runner has
  // to be built for THAT project's container and THAT clone.
  it('builds the git runner for the session’s project and its clone', async () => {
    await seedLocalSession();
    const app = buildLocal();

    expect((await app.inject({ method: 'POST', url: '/sessions/s1/merge' })).statusCode).toBe(200);
    expect(sandboxGitFor).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'p1', containerName: 'dev-local-notes' }),
      '/clones/__local__-notes',
    );
    await app.close();
  });

  // Without the seam there is nowhere to run the merge except the server, against a
  // repository whose config the session writes. Falling back to that would reintroduce
  // exactly what routing into the sandbox removes, so the route refuses instead.
  it('503s rather than running the merge server-side when no sandbox runner is wired', async () => {
    await seedLocalSession();
    const app = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      branches: branchSvc as unknown as NonNullable<Parameters<typeof buildServer>[0]['branches']>,
      projectCloneRoot: '/clones',
    });

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/merge' });

    expect(res.statusCode).toBe(503);
    expect(branchSvc.mergeIntoLocalBase).not.toHaveBeenCalled();
    await app.close();
  });

  it('maps a stopped project to 409 that says to start it, without naming the container', async () => {
    await seedLocalSession();
    branchSvc.mergeIntoLocalBase.mockRejectedValue(new SandboxUnavailableError('dev-local-notes'));
    const app = buildLocal();

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/merge' });

    expect(res.statusCode).toBe(409);
    const { error } = res.json();
    expect(error).toMatch(/not running/);
    expect(error).not.toContain('dev-local-notes');
    expect(dispatchTurn).not.toHaveBeenCalled();
    await app.close();
  });

  // The one failure that does not leave the base as it was. "Resolve and retry" or
  // "start the project and merge again" would both invite a retry onto a checkout that
  // is still mid-merge.
  it('maps a base it could not restore to 409 that does not offer a retry', async () => {
    await seedLocalSession();
    branchSvc.mergeIntoLocalBase.mockRejectedValue(
      new BaseCheckoutStrandedError('feat/notes', 'main'),
    );
    const app = buildLocal();

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/merge' });

    expect(res.statusCode).toBe(409);
    const { error } = res.json();
    expect(error).toMatch(/mid-merge/);
    expect(error).toMatch(/check the project/);
    expect(dispatchTurn).not.toHaveBeenCalled();
    await app.close();
  });

  it('maps an already-merged branch to 409', async () => {
    await seedLocalSession();
    branchSvc.mergeIntoLocalBase.mockRejectedValue(new NothingToMergeError('feat/notes', 'main'));
    const app = buildLocal();

    const res = await app.inject({ method: 'POST', url: '/sessions/s1/merge' });

    expect(res.statusCode).toBe(409);
    expect(res.json().error).toContain('already contains this branch');
    await app.close();
  });

  it('404s an unknown session and 503s when branch support is unconfigured', async () => {
    await seedLocalSession();
    const app = buildLocal();
    expect((await app.inject({ method: 'POST', url: '/sessions/nope/merge' })).statusCode).toBe(
      404,
    );
    await app.close();

    const noBranches = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      projectCloneRoot: '/clones',
    });
    const res = await noBranches.inject({ method: 'POST', url: '/sessions/s1/merge' });
    expect(res.statusCode).toBe(503);
    await noBranches.close();
  });

  it('advertises the local merge base on the branch list, and only for a local project', async () => {
    await ctx.store.upsertProject(localProject);
    // The branch list short-circuits on a missing workspace, so this session needs a
    // worktree that exists on disk.
    await ctx.store.createSession({
      sessionId: 's1',
      worktree: process.cwd(),
      model: 'm',
      projectId: 'p1',
    });
    branchSvc.current.mockImplementation(async (wt: string) =>
      wt === '/clones/__local__-notes' ? 'trunk' : 'feat/notes',
    );
    branchSvc.switchable.mockResolvedValue([]);
    const app = buildLocal();
    const warn = vi.fn();
    app.addHook('onRequest', async (request) => {
      request.log.warn = warn;
    });

    branchSvc.hasProjectChanges.mockResolvedValue(false);
    const local = await app.inject({ method: 'GET', url: '/sessions/s1/branches' });
    expect(local.statusCode).toBe(200);
    expect(local.json()).toMatchObject({
      current: 'feat/notes',
      localMerge: { base: 'trunk', hasChanges: false },
    });
    expect(branchSvc.hasProjectChanges).toHaveBeenCalledWith(process.cwd(), 'trunk');
    expect(branchSvc.current).toHaveBeenCalledWith('/clones/__local__-notes', process.cwd());
    branchSvc.hasProjectChanges.mockResolvedValue(true);
    const changed = await app.inject({ method: 'GET', url: '/sessions/s1/branches' });
    expect(changed.json().localMerge.hasChanges).toBe(true);
    const gitError = Object.assign(new Error('git failed'), {
      stderr: 'fatal: detected dubious ownership',
    });
    branchSvc.hasProjectChanges.mockRejectedValueOnce(gitError);
    await app.inject({ method: 'GET', url: '/sessions/s1/branches' });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'file changes', stderr: gitError.stderr }),
      'verity: local project save status unavailable',
    );
    branchSvc.current.mockImplementation(async (wt: string) => {
      if (wt === '/clones/__local__-notes') throw gitError;
      return 'feat/notes';
    });
    await app.inject({ method: 'GET', url: '/sessions/s1/branches' });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'base branch', stderr: gitError.stderr }),
      'verity: local project save status unavailable',
    );
    await app.close();

    // Same session without a configured clone root: nothing to merge into locally.
    const rootless = buildLocal({ projectCloneRoot: undefined });
    const res = await rootless.inject({ method: 'GET', url: '/sessions/s1/branches' });
    expect(res.json().localMerge).toBeUndefined();
    await rootless.close();
  });
});
