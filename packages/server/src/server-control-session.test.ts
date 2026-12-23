import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { app, ctx, startSession, worktreeRoot } from './server-fixture.test-helper.js';

describe('POST /verity-control/session', () => {
  it('creates a reusable control-plane Verity Control session', async () => {
    await ctx.store.updateVeritySettings({
      claudeCodeOauthCredentialsJson: '{"claudeAiOauth":{"accessToken":"claude-fixture"}}',
    });
    const res = await app.inject({ method: 'POST', url: '/verity-control/session' });

    expect(res.statusCode).toBe(201);
    const { sessionId }: { sessionId: string } = res.json();
    expect(startSession).not.toHaveBeenCalled();
    await expect(ctx.store.getSession(sessionId)).resolves.toMatchObject({
      name: 'Verity Control',
      projectId: null,
    });
    expect(await ctx.store.getEvents(sessionId)).toEqual([]);
    expect(await ctx.store.consumePendingNotes(sessionId)).toEqual([]);
  });

  it('reuses the legacy Concierge session when its worktree still exists', async () => {
    const worktree = mkdtempSync(join(worktreeRoot, 'concierge-existing-'));
    await ctx.store.createSession({
      sessionId: 'concierge-existing',
      worktree,
      model: 'm',
      name: 'Concierge',
    });

    const res = await app.inject({ method: 'POST', url: '/verity-control/session' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sessionId: 'concierge-existing' });
    expect(startSession).not.toHaveBeenCalled();
    await expect(ctx.store.getSession('concierge-existing')).resolves.toMatchObject({
      name: 'Verity Control',
    });
  });

  it('reuses an existing Verity Control session', async () => {
    const worktree = mkdtempSync(join(worktreeRoot, 'verity-control-existing-'));
    await ctx.store.createSession({
      sessionId: 'verity-control-existing',
      worktree,
      model: 'm',
      name: 'Verity Control',
    });

    const res = await app.inject({ method: 'POST', url: '/verity-control/session' });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sessionId: 'verity-control-existing' });
    expect(startSession).not.toHaveBeenCalled();
    await expect(ctx.store.getSession('verity-control-existing')).resolves.toMatchObject({
      name: 'Verity Control',
    });
  });

  it('does not reuse project-bound sessions named Concierge', async () => {
    await ctx.store.updateVeritySettings({
      claudeCodeOauthCredentialsJson: '{"claudeAiOauth":{"accessToken":"claude-fixture"}}',
    });
    await ctx.store.upsertProject({
      id: 'p-concierge',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    const worktree = mkdtempSync(join(worktreeRoot, 'project-concierge-'));
    await ctx.store.createSession({
      sessionId: 'project-concierge',
      worktree,
      model: 'm',
      name: 'Concierge',
      projectId: 'p-concierge',
    });
    const res = await app.inject({ method: 'POST', url: '/verity-control/session' });

    expect(res.statusCode).toBe(201);
    const { sessionId }: { sessionId: string } = res.json();
    expect(sessionId).not.toBe('project-concierge');
    expect(startSession).not.toHaveBeenCalled();
  });
});
