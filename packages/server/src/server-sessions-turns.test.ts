import {
  InMemoryEventBus,
  QueueFullError,
  ControlCommandRejectedError,
  ControlDeliveryUnknownError,
  SessionBusyError,
  UnknownSessionError,
  WorktreeMissingError,
} from '@verity/session';
import { createSealableSecretCipher } from '@verity/store';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAuthTokenRegistry } from './auth.js';
import {
  app,
  bus,
  conductor,
  ctx,
  dequeue,
  dispatchTurn,
  repeatedVerityInstructions,
  runBackendHandoff,
} from './server-fixture.test-helper.js';
import {
  buildServer,
  DEFAULT_MODEL,
  isAttachmentBase64SizeAllowed,
  isAttachmentBase64TotalSizeAllowed,
} from './server.js';
import { createTurnCredentials } from './turn-credentials.js';

import { legacyAdministratorId } from './view-state-routes.js';

describe('POST /sessions/:id/turns', () => {
  it('accepts a turn (202) and dispatches it to the conductor', async () => {
    dispatchTurn.mockResolvedValueOnce({ queued: false });
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: 'keep going' },
    });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ sessionId: 's1', accepted: true, queued: false });
    expect(dispatchTurn).toHaveBeenCalledWith('s1', 'keep going', expect.any(Object));
  });

  // In a project several people work in, each person's turns run on their own
  // model and account; choosing a model is theirs alone and interrupts nobody.
  it("runs each person's turns on their own model in a shared session", async () => {
    await ctx.store.updateVeritySettings({
      claudeCodeOauthCredentialsJson: '{"claudeAiOauth":{"accessToken":"claude-token"}}',
    });
    await ctx.store.upsertProject({
      id: 'p-shared',
      owner: 'heey-global',
      repo: 'shared',
      containerName: 'dev-heey-global-shared',
      state: 'active',
    });
    await ctx.db
      .insertInto('users')
      .values({ id: 'lena', role: 'member', status: 'active' })
      .execute();
    await ctx.db
      .insertInto('project_memberships')
      .values({
        project_id: 'p-shared',
        user_id: 'lena',
        can_read: true,
        can_execute: true,
        can_manage: false,
      })
      .execute();
    await ctx.store.createSession({
      sessionId: 's-shared',
      worktree: '/wt/s-shared',
      // A superseded default: it must stay this session's model for its creator,
      // not be swapped for the current default once a newer model ships.
      model: 'claude-opus-5-5',
      projectId: 'p-shared',
    });
    await ctx.store.userProviderConnections.set('lena', 'codex', { credential: '{}' });
    const asLena = buildServer({
      eventStore: ctx.store,
      bus,
      conductor,
      listModels: () => Promise.resolve(['codex/gpt-5.5']),
    });
    asLena.addHook('onRequest', async (request) => {
      request.localUserId = 'lena';
    });
    try {
      dispatchTurn.mockResolvedValueOnce({ queued: false });
      const turn = await asLena.inject({
        method: 'POST',
        url: '/sessions/s-shared/turns',
        payload: { prompt: 'go' },
      });
      expect(turn.statusCode).toBe(202);
      expect(dispatchTurn).toHaveBeenLastCalledWith(
        's-shared',
        'go',
        expect.objectContaining({ model: 'codex/gpt-5.5' }),
        expect.objectContaining({ initiatedBy: { userId: 'lena' } }),
      );

      runBackendHandoff.mockClear();
      const chosen = await asLena.inject({
        method: 'PATCH',
        url: '/sessions/s-shared',
        payload: { model: 'codex/gpt-5.5' },
      });
      expect(chosen.statusCode).toBe(200);
      expect(runBackendHandoff).not.toHaveBeenCalled();
      expect((await ctx.store.getSession('s-shared'))?.model).toBe('claude-opus-5-5');

      await ctx.db
        .updateTable('users')
        .set({ display_name: 'Lena' })
        .where('id', '=', 'lena')
        .execute();
      const hers = await asLena.inject({ method: 'GET', url: '/sessions/s-shared' });
      expect(hers.json<{ model: string }>().model).toBe('codex/gpt-5.5');
      // Each message can name its sender; the viewer is told who they are.
      expect(hers.json()).toMatchObject({
        people: { lena: 'Lena', '00000000-0000-4000-8000-000000000001': 'Administrator' },
        viewerUserId: 'lena',
      });
      const admins = await app.inject({ method: 'GET', url: '/sessions/s-shared' });
      expect(admins.json<{ model: string }>().model).toBe('claude-opus-5-5');
    } finally {
      await asLena.close();
    }
  });

  it('forwards optional turn options to the conductor', async () => {
    dispatchTurn.mockResolvedValueOnce({ queued: false });
    await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: 'go', permissionMode: 'plan', model: 'claude-opus-4-8', timeoutMs: 5000 },
    });
    expect(dispatchTurn).toHaveBeenCalledWith('s1', 'go', {
      permissionMode: 'plan',
      model: 'claude-opus-4-8',
      timeoutMs: 5000,
      allowedTools: undefined,
      disallowedTools: undefined,
    });
  });

  it('threads a clientReplyId to the conductor as the idempotency key (ADR 0008)', async () => {
    dispatchTurn.mockResolvedValueOnce({ queued: false });
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: 'yes, do it', clientReplyId: 'reply-abc' },
    });
    expect(res.statusCode).toBe(202);
    expect(dispatchTurn).toHaveBeenCalledWith('s1', 'yes, do it', expect.any(Object), {
      clientReplyId: 'reply-abc',
    });
  });

  // Steered into a running reply, a second meeting question shares that reply and its
  // card shows the answer to the first question.
  it('queues a turn behind the active one only when the client asks for it', async () => {
    dispatchTurn.mockResolvedValueOnce({ queued: true });
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: 'meeting question', queueBehindActiveTurn: true },
    });
    expect(res.statusCode).toBe(202);
    expect(dispatchTurn).toHaveBeenCalledWith('s1', 'meeting question', expect.any(Object), {
      queueBehindActiveTurn: true,
    });
  });

  it('stamps the authenticated caller as the initiator, never a body-supplied one', async () => {
    const registry = await createAuthTokenRegistry(ctx.store, { enabled: true });
    const { token } = await registry.mint('phone');
    const gated = buildServer({
      eventStore: ctx.store,
      bus: new InMemoryEventBus(),
      conductor,
      secretCipher: createSealableSecretCipher(),
      authRegistry: registry,
    });
    try {
      dispatchTurn.mockResolvedValueOnce({ queued: false });
      const res = await gated.inject({
        method: 'POST',
        url: '/sessions/s1/turns',
        headers: { authorization: `Bearer ${token}` },
        payload: { prompt: 'go', initiatedBy: { userId: 'someone-else' } },
      });
      expect(res.statusCode).toBe(202);
      const caller = registry.resolveUserId(token);
      expect(caller).toBeDefined();
      expect(dispatchTurn).toHaveBeenCalledWith('s1', 'go', expect.any(Object), {
        initiatedBy: { userId: caller },
      });
    } finally {
      await gated.close();
    }
  });

  it('rejects unknown provider model overrides for project-bound sessions', async () => {
    await ctx.store.upsertProject({
      id: 'p-turn-model',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-project-turn',
      worktree: '/data/dev/heey-global-verity/.verity-sessions/agent-turn',
      model: 'claude-opus-4-8',
      projectId: 'p-turn-model',
    });

    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s-project-turn/turns',
      payload: { prompt: 'go', model: 'deepinfra/moonshotai/Kimi-K2.6' },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error:
        'project sessions currently support Claude, Codex, and configured OpenCode models only',
    });
    expect(dispatchTurn).not.toHaveBeenCalled();
  });

  it('allows configured OpenCode model overrides for project-bound sessions', async () => {
    await ctx.store.updateVeritySettings({
      opencodeBaseUrl: 'https://provider.example/v1',
      opencodeApiKey: 'provider-key',
      opencodeModels: 'model-a',
    });
    dispatchTurn.mockResolvedValueOnce({ queued: false });
    await ctx.store.upsertProject({
      id: 'p-turn-opencode',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-project-opencode-turn',
      worktree: '/data/dev/heey-global-verity/.verity-sessions/agent-opencode-turn',
      model: 'claude-opus-4-8',
      projectId: 'p-turn-opencode',
    });

    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s-project-opencode-turn/turns',
      payload: { prompt: 'go', model: 'verity/model-a' },
    });

    expect(res.statusCode).toBe(202);
    expect(dispatchTurn).toHaveBeenCalledWith(
      's-project-opencode-turn',
      'go',
      expect.objectContaining({ model: 'verity/model-a' }),
    );
  });

  it('attributes a named OpenCode request on a single-user server to the instance owner', async () => {
    dispatchTurn.mockResolvedValueOnce({ queued: false });
    await ctx.store.upsertProject({
      id: 'named-opencode-project',
      owner: 'test',
      repo: 'repo',
      containerName: 'named-opencode',
      state: 'active',
    });
    const connectionId = await ctx.store.userProviderConnections.add(
      legacyAdministratorId,
      'opencode',
      {
        credential: 'fixture-key',
        baseUrl: 'https://provider.example/v1',
        models: 'model-a',
      },
    );
    const model = `verity-${connectionId}/model-a`;
    await ctx.store.createSession({
      sessionId: 's-named-opencode',
      worktree: '/wt/opencode',
      projectId: 'named-opencode-project',
      model,
    });
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s-named-opencode/turns',
      payload: { prompt: 'go' },
    });
    expect(res.statusCode, res.body).toBe(202);
    expect(dispatchTurn).toHaveBeenCalledWith('s-named-opencode', 'go', expect.any(Object), {
      initiatedBy: { userId: legacyAdministratorId },
    });
  });

  it('rejects a stored OpenCode model after its central configuration is removed', async () => {
    await ctx.store.upsertProject({
      id: 'p-turn-stale-opencode',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-project-stale-opencode-turn',
      worktree: '/data/dev/heey-global-verity/.verity-sessions/agent-stale-opencode-turn',
      model: 'verity/model-a',
      projectId: 'p-turn-stale-opencode',
    });

    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s-project-stale-opencode-turn/turns',
      payload: { prompt: 'go' },
    });

    expect(res.statusCode).toBe(400);
    expect(dispatchTurn).not.toHaveBeenCalled();
  });

  it('rejects a turn (409) when the project sandbox is not active (SBX-4)', async () => {
    await ctx.store.upsertProject({
      id: 'p-inactive',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'failed',
    });
    await ctx.store.createSession({
      sessionId: 's-inactive',
      worktree: '/data/dev/heey-global-verity/.verity-sessions/agent-x',
      model: 'claude-opus-4-8',
      projectId: 'p-inactive',
    });

    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s-inactive/turns',
      payload: { prompt: 'go' },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/not active/);
    expect(dispatchTurn).not.toHaveBeenCalled();
  });

  it.each(['sleeping', 'waking'] as const)(
    'accepts a turn while the project sandbox is %s so preparation can wake it',
    async (state) => {
      dispatchTurn.mockResolvedValueOnce({ queued: false });
      await ctx.store.upsertProject({
        id: `p-${state}`,
        owner: 'heey-global',
        repo: 'verity',
        containerName: `dev-heey-global-verity-${state}`,
        state,
      });
      await ctx.store.createSession({
        sessionId: `s-${state}`,
        worktree: `/data/dev/heey-global-verity/.verity-sessions/agent-${state}`,
        model: 'claude-opus-4-8',
        projectId: `p-${state}`,
      });

      const res = await app.inject({
        method: 'POST',
        url: `/sessions/s-${state}/turns`,
        payload: { prompt: 'wake up and continue' },
      });

      expect(res.statusCode).toBe(202);
      expect(dispatchTurn).toHaveBeenCalledWith(
        `s-${state}`,
        'wake up and continue',
        expect.any(Object),
      );
    },
  );

  it('does not require an active sandbox for Verity Control turns', async () => {
    await ctx.store.updateVeritySettings({
      claudeCodeOauthCredentialsJson: '{"claudeAiOauth":{}}',
    });
    dispatchTurn.mockResolvedValueOnce({ queued: false });
    await ctx.store.upsertProject({
      id: 'verity-control',
      kind: 'control_plane',
      owner: 'verity',
      repo: 'control',
      containerName: 'verity-control',
      state: 'failed',
    });
    await ctx.store.createSession({
      sessionId: 's-control-turn',
      worktree: '/data/dev/heey-global-verity/.verity-sessions/agent-control',
      model: 'claude-opus-4-8',
      projectId: 'verity-control',
    });

    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s-control-turn/turns',
      payload: { prompt: 'go' },
    });

    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ sessionId: 's-control-turn', accepted: true, queued: false });
    expect(dispatchTurn).toHaveBeenCalledWith('s-control-turn', 'go', expect.any(Object), {
      initiatedBy: { userId: legacyAdministratorId },
    });
  });

  it('uses the administrator identity after a projectless Control session is renamed', async () => {
    await ctx.store.updateVeritySettings({ codexAuthJson: '{"tokens":{"access_token":"codex"}}' });
    await ctx.store.createSession({
      sessionId: 'renamed-control',
      worktree: '/wt/control',
      model: 'codex/default',
    });
    await ctx.store.renameSession('renamed-control', 'Renamed Control');
    dispatchTurn.mockResolvedValueOnce({ queued: false });

    const response = await app.inject({
      method: 'POST',
      url: '/sessions/renamed-control/turns',
      payload: { prompt: 'go' },
    });
    expect(response.statusCode, response.body).toBe(202);
    expect(dispatchTurn).toHaveBeenCalledWith('renamed-control', 'go', expect.any(Object), {
      initiatedBy: { userId: legacyAdministratorId },
    });
  });

  it('reserves the Control OpenCode credential for the instance owner', async () => {
    await ctx.store.updateVeritySettings({
      opencodeBaseUrl: 'https://provider.example/v1',
      opencodeApiKey: 'key',
      opencodeModels: 'test-model',
    });
    await ctx.store.upsertProject({
      id: 'control',
      kind: 'control_plane',
      owner: 'verity',
      repo: 'control',
      containerName: 'verity-control',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 'control-turn',
      worktree: '/wt/control',
      model: 'verity/test-model',
      projectId: 'control',
    });
    await ctx.db
      .insertInto('users')
      .values({ id: 'second-admin', role: 'administrator', status: 'active' })
      .execute();
    const secondary = buildServer({ eventStore: ctx.store, bus, conductor });
    secondary.addHook('onRequest', async (request) => {
      request.localUserId = 'second-admin';
    });
    const input = {
      method: 'POST' as const,
      url: '/sessions/control-turn/turns',
      payload: { prompt: 'go' },
    };
    try {
      const catalog = await secondary.inject('/models?projectId=control');
      expect(catalog.statusCode).toBe(200);
      expect(catalog.json().models).not.toContain('verity/test-model');
      expect(catalog.json().default).not.toBe('verity/test-model');
      const ownerCatalog = await app.inject('/models?projectId=control');
      expect(ownerCatalog.json().models).toContain('verity/test-model');
      const refused = await secondary.inject(input);
      expect(refused.statusCode).toBe(400);
      expect(refused.json().error).toContain('instance owner');
      expect(dispatchTurn).not.toHaveBeenCalled();
      dispatchTurn.mockResolvedValueOnce({ queued: false });
      expect((await app.inject(input)).statusCode).toBe(202);
    } finally {
      await secondary.close();
    }
  });

  it.each([null, 'control'])(
    'uses the viewer’s accounts to list, switch and dispatch Control models (%s)',
    async (projectId) => {
      const viewer = 'control-admin';
      await ctx.db
        .insertInto('users')
        .values({ id: viewer, role: 'administrator', status: 'active' })
        .execute();
      await ctx.store.userProviderConnections.set(viewer, 'claude', { credential: '{}' });
      await ctx.store.userProviderConnections.set(viewer, 'codex', { credential: '{}' });
      const provider = await ctx.store.userProviderConnections.add(viewer, 'opencode', {
        credential: 'personal-key',
        baseUrl: 'https://personal.example/v1',
        models: 'personal-model',
      });
      const shared = await ctx.store.sharedOpenCode.save(legacyAdministratorId, {
        credential: 'shared-key',
        baseUrl: 'https://shared.example/v1',
        models: 'shared-model',
      });
      await ctx.store.sharedOpenCode.setGrant(shared.id, viewer, true);
      if (projectId !== null) {
        await ctx.db
          .insertInto('projects')
          .values({
            id: projectId,
            kind: 'control_plane',
            owner: 'verity',
            repo: 'control',
            container_name: 'verity-control',
            created_by_user_id: viewer,
            state: 'active',
          })
          .execute();
      }
      await ctx.store.createSession({
        sessionId: 'control-account-turn',
        worktree: '/wt/control',
        name: 'Verity Control',
        model: 'codex/gpt-5.5',
        ...(projectId === null ? {} : { projectId }),
      });
      let controlRunnerReady = false;
      const server = buildServer({
        eventStore: ctx.store,
        bus,
        conductor,
        listModels: () => Promise.resolve(['codex/gpt-5.5']),
        turnCredentials: {
          ...createTurnCredentials({ namedOpenCodeEnabled: true }),
          namedOpenCodeEnabled: true,
          controlProviderAccountsAvailable: async () => controlRunnerReady,
        },
      });
      server.addHook('onRequest', async (request) => {
        request.localUserId = viewer;
      });
      const model = `verity-${provider}/personal-model`;
      const sharedModel = `verity-${shared.id}/shared-model`;
      const sessionUrl = '/sessions/control-account-turn';
      try {
        const catalogUrl =
          projectId === null ? '/models?control=true' : `/models?projectId=${projectId}`;
        const unavailable = await server.inject(catalogUrl);
        expect(unavailable.statusCode, unavailable.body).toBe(200);
        expect(unavailable.json<{ models: string[] }>().models).toEqual([]);
        const earlySwitch = await server.inject({
          method: 'PATCH',
          url: sessionUrl,
          payload: { model },
        });
        expect(earlySwitch.statusCode).toBe(400);
        const earlyTurn = await server.inject({
          method: 'POST',
          url: `${sessionUrl}/turns`,
          payload: { prompt: 'go' },
        });
        expect(earlyTurn.statusCode, earlyTurn.body).toBe(503);
        expect(dispatchTurn).not.toHaveBeenCalled();
        controlRunnerReady = true;
        const catalog = await server.inject(catalogUrl);
        expect(catalog.statusCode, catalog.body).toBe(200);
        const { models } = catalog.json<{ models: string[] }>();
        expect(models).toEqual(
          expect.arrayContaining([DEFAULT_MODEL, 'codex/gpt-5.5', model, sharedModel]),
        );
        expect(models).not.toContain('verity/personal-model');
        const unsupported = await server.inject({
          method: 'PATCH',
          url: sessionUrl,
          payload: { model: 'unsupported/model' },
        });
        expect(unsupported.statusCode, unsupported.body).toBe(400);
        expect(
          (await server.inject({ method: 'PATCH', url: sessionUrl, payload: { model } }))
            .statusCode,
        ).toBe(200);
        dispatchTurn.mockResolvedValueOnce({ queued: false });
        const turn = await server.inject({
          method: 'POST',
          url: `${sessionUrl}/turns`,
          payload: { prompt: 'go' },
        });
        expect(turn.statusCode, turn.body).toBe(202);
        await ctx.store.userProviderConnections.delete(viewer, 'codex');
        const disconnected = await server.inject({
          method: 'POST',
          url: `${sessionUrl}/turns`,
          payload: { prompt: 'go', model: 'codex/gpt-5.5' },
        });
        expect(disconnected.statusCode, disconnected.body).toBe(400);
        expect(dispatchTurn).toHaveBeenCalledTimes(1);
        await ctx.store.sharedOpenCode.setGrant(shared.id, viewer, false);
        const revoked = await server.inject({
          method: 'PATCH',
          url: sessionUrl,
          payload: { model: sharedModel },
        });
        expect(revoked.statusCode).toBe(400);
      } finally {
        await server.close();
      }
    },
  );

  it('allows Codex model overrides for project-bound sessions', async () => {
    dispatchTurn.mockResolvedValueOnce({ queued: false });
    await ctx.store.upsertProject({
      id: 'p-turn-codex',
      owner: 'heey-global',
      repo: 'verity',
      containerName: 'dev-heey-global-verity',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-project-codex-turn',
      worktree: '/data/dev/heey-global-verity/.verity-sessions/agent-codex-turn',
      model: 'claude-opus-4-8',
      projectId: 'p-turn-codex',
    });

    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s-project-codex-turn/turns',
      payload: { prompt: 'go', model: 'codex/default' },
    });

    expect(res.statusCode).toBe(202);
    expect(dispatchTurn).toHaveBeenCalledWith(
      's-project-codex-turn',
      'go',
      expect.objectContaining({ model: 'codex/default' }),
    );
  });

  it('forwards per-turn allow/deny tool lists to the conductor', async () => {
    dispatchTurn.mockResolvedValueOnce({ queued: false });
    await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: {
        prompt: 'go',
        allowedTools: ['Read', 'Bash(git *)'],
        disallowedTools: ['WebFetch'],
      },
    });
    expect(dispatchTurn).toHaveBeenCalledWith(
      's1',
      'go',
      expect.objectContaining({
        allowedTools: ['Read', 'Bash(git *)'],
        disallowedTools: ['WebFetch'],
      }),
    );
  });

  it('rejects a non-array tool list with 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: 'go', allowedTools: 'Read' },
    });
    expect(res.statusCode).toBe(400);
    expect(dispatchTurn).not.toHaveBeenCalled();
  });

  it('forwards image attachments to the conductor', async () => {
    dispatchTurn.mockResolvedValueOnce({ queued: false });
    const attachments = [{ kind: 'image', mediaType: 'image/png', data: 'aGk=' }];
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: 'look', attachments },
    });
    expect(res.statusCode).toBe(202);
    expect(dispatchTurn).toHaveBeenCalledWith(
      's1',
      'look',
      expect.objectContaining({ attachments }),
    );
  });

  it('accepts an attachments-only turn with an empty prompt (202)', async () => {
    dispatchTurn.mockResolvedValueOnce({ queued: false });
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: {
        prompt: '',
        attachments: [{ kind: 'image', mediaType: 'image/jpeg', data: 'eA==' }],
      },
    });
    expect(res.statusCode).toBe(202);
    expect(dispatchTurn).toHaveBeenCalledWith(
      's1',
      '',
      expect.objectContaining({
        attachments: [{ kind: 'image', mediaType: 'image/jpeg', data: 'eA==' }],
      }),
    );
  });

  it('rejects an empty turn with neither prompt nor attachments (400)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: '   ' },
    });
    expect(res.statusCode).toBe(400);
    expect(dispatchTurn).not.toHaveBeenCalled();
  });

  it('rejects an attachment with an unsupported media type (400)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: {
        prompt: 'x',
        attachments: [{ kind: 'image', mediaType: 'image/tiff', data: 'eA==' }],
      },
    });
    expect(res.statusCode).toBe(400);
    expect(dispatchTurn).not.toHaveBeenCalled();
  });

  it('names the empty attachments that made a turn unsendable (400)', async () => {
    // The whole send is discarded over these — prompt and valid attachments
    // included — so a 400 that identifies them only by array index leaves the
    // operator re-picking every file to find the ones with no bytes.
    const attachments = [
      { kind: 'file', mediaType: 'application/pdf', fileName: 'quarterly.pdf', data: '' },
      { kind: 'image', mediaType: 'image/png', data: 'aGk=' },
      { kind: 'file', mediaType: 'application/pdf', fileName: 'notes.pdf', data: '' },
    ];
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: 'review these', attachments },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json<{
      error: string;
      code: string;
      attachments: { index: number }[];
    }>();
    expect(body.code).toBe('invalidAttachments');
    const emptyIndices = attachments.flatMap((a, index) => (a.data.length === 0 ? [index] : []));
    expect(body.attachments.map((a) => a.index)).toEqual(emptyIndices);
    for (const index of emptyIndices) {
      expect(body.error).toContain(attachments[index]!.fileName);
    }
    // The attachment that was fine is not blamed, and no payload is echoed back.
    expect(body.error).not.toContain('aGk=');
    expect(dispatchTurn).not.toHaveBeenCalled();
  });

  it('keeps a non-attachment rejection generic (400)', async () => {
    // The error boundary deliberately never reflects schema detail; only the
    // attachment path is exempt, and only for names the client itself sent.
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: 'x', model: '' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid request' });
    expect(dispatchTurn).not.toHaveBeenCalled();
  });

  it('does not misreport malformed attachment data as oversized', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: {
        prompt: 'x',
        attachments: [
          { kind: 'file', mediaType: 'application/pdf', fileName: 'broken.pdf', data: 42 },
        ],
      },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json<{ error: string }>().error).toBe('"broken.pdf" has invalid data');
    expect(dispatchTurn).not.toHaveBeenCalled();
  });

  it('bounds an echoed attachment name instead of reflecting the body verbatim', async () => {
    // A rejected body never passed the schema, so its `fileName` is arbitrary
    // client input: a newline would forge a second line in the app's banner and
    // in the warn log, and the schema's length cap never ran on it.
    const fileName = `a\nb${'x'.repeat(400)}`;
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: {
        prompt: 'x',
        attachments: [{ kind: 'file', mediaType: 'application/pdf', fileName, data: '' }],
      },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json<{ error: string; attachments: { fileName: string }[] }>();
    const [rejected] = body.attachments;
    expect(rejected!.fileName).not.toContain('\n');
    expect(rejected!.fileName.length).toBeLessThanOrEqual(255);
    expect(body.error).not.toContain('\n');
  });

  it('accepts a turn body larger than Fastify’s 1 MiB default (real-screenshot size)', async () => {
    dispatchTurn.mockResolvedValueOnce({ queued: false });
    // ~2 MiB of base64 — over the 1 MiB default body limit, under the per-image cap.
    const data = 'a'.repeat(2 * 1024 * 1024);
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: 'big', attachments: [{ kind: 'image', mediaType: 'image/png', data }] },
    });
    expect(res.statusCode).toBe(202);
    expect(dispatchTurn).toHaveBeenCalled();
  });

  it('applies separate image and decoded-file size limits without allocating payloads', () => {
    expect(isAttachmentBase64SizeAllowed('image', 10_000_000)).toBe(true);
    expect(isAttachmentBase64SizeAllowed('image', 10_000_001)).toBe(false);
    // Adjacent decoded byte counts can share a base64 length and differ only in padding.
    expect(isAttachmentBase64SizeAllowed('file', 33_333_336, 2)).toBe(true);
    expect(isAttachmentBase64SizeAllowed('file', 33_333_336, 1)).toBe(false);
  });

  it('caps the decoded attachment total without allocating payloads', () => {
    const maximumFile = { base64Length: 33_333_336, paddingCharacters: 2 };
    expect(isAttachmentBase64TotalSizeAllowed([maximumFile, maximumFile])).toBe(true);
    expect(
      isAttachmentBase64TotalSizeAllowed([
        maximumFile,
        maximumFile,
        { base64Length: 4, paddingCharacters: 2 },
      ]),
    ).toBe(false);
  });

  it('rejects more than the attachment count limit (400)', async () => {
    const attachments = Array.from({ length: 9 }, () => ({
      kind: 'image',
      mediaType: 'image/png',
      data: 'aGk=',
    }));
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: 'x', attachments },
    });
    expect(res.statusCode).toBe(400);
    expect(dispatchTurn).not.toHaveBeenCalled();
  });

  it('maps an unknown session to 404', async () => {
    dispatchTurn.mockRejectedValueOnce(new UnknownSessionError('s1'));
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: 'go' },
    });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: expect.stringContaining('not found') });
  });

  it('queues a turn sent while one is in flight (202, queued: true)', async () => {
    // The conductor now enqueues a busy session's turn instead of throwing; the
    // route surfaces that as a 202 with `queued: true` (#90).
    dispatchTurn.mockResolvedValueOnce({ queued: true });
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: 'go' },
    });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ sessionId: 's1', accepted: true, queued: true });
  });

  it('strips repeated Verity instruction prefixes before dispatching a turn', async () => {
    dispatchTurn.mockResolvedValueOnce({ queued: false });
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: {
        prompt: `${repeatedVerityInstructions}

go`,
      },
    });

    expect(res.statusCode).toBe(202);
    expect(dispatchTurn).toHaveBeenCalledWith('s1', 'go', expect.any(Object));
  });

  it('maps a full queue to 429', async () => {
    dispatchTurn.mockRejectedValueOnce(new QueueFullError('s1', 10));
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: 'go' },
    });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ error: expect.stringContaining('queued') });
  });

  // A turn submitted while the ownership barrier holds the session (stop settling, or
  // a backend handoff in progress) must be REFUSED, not queued: the barrier exists so
  // no second process reaches the worktree. 409 tells the client to retry shortly.
  it('maps a turn submitted during a backend handoff to 409', async () => {
    dispatchTurn.mockRejectedValueOnce(new SessionBusyError('s1'));
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: 'go' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      error: expect.stringContaining('completing a stop or backend handoff'),
    });
  });

  // The message may already be with the agent, so it is neither queued nor reported
  // as the generic 500, which tells the sender nothing about that.
  it.each([
    new ControlDeliveryUnknownError('steer-1'),
    new ControlCommandRejectedError('steer-1', 'stale-lease'),
  ])('explains an unconfirmed steer with a 409 ($name)', async (error) => {
    dispatchTurn.mockRejectedValueOnce(error);
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: 'go' },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      error: expect.stringContaining('did not confirm'),
      code: 'deliveryUnconfirmed',
    });
  });

  it('maps a session whose worktree is gone to 410 Gone', async () => {
    dispatchTurn.mockRejectedValueOnce(new WorktreeMissingError('s1', '/wt/s1'));
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: 'go' },
    });
    expect(res.statusCode).toBe(410);
    expect(res.json()).toMatchObject({
      error: expect.stringContaining('workspace no longer exists'),
    });
  });

  it('rejects an empty/whitespace-only prompt with 400 before dispatching', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: '   ' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'invalid request' });
    expect(dispatchTurn).not.toHaveBeenCalled();
  });

  it('rejects a permission-bypassing mode with 400 before dispatching', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: 'go', permissionMode: 'bypassPermissions' },
    });
    expect(res.statusCode).toBe(400);
    expect(dispatchTurn).not.toHaveBeenCalled();
  });

  it('rejects an invalid session id with 400 before dispatching', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/bad%20id/turns',
      payload: { prompt: 'go' },
    });
    expect(res.statusCode).toBe(400);
    expect(dispatchTurn).not.toHaveBeenCalled();
  });

  it('maps an unexpected conductor error to a sanitized 500', async () => {
    dispatchTurn.mockRejectedValueOnce(new Error('boom INTERNAL'));
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/turns',
      payload: { prompt: 'go' },
    });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'internal error' });
    expect(res.body).not.toContain('INTERNAL');
  });
});

describe('POST /sessions/:id/recover-worktree', () => {
  it('repairs only the selected Verity-owned session boundary', async () => {
    const projectRoot = mkdtempSync(join(tmpdir(), 'verity-route-worktree-recovery-'));
    const sessionsRoot = join(projectRoot, '.verity-sessions');
    const worktree = join(sessionsRoot, 'agent-repair');
    const nested = join(worktree, 'nested');
    mkdirSync(nested, { recursive: true });
    await ctx.store.upsertProject({
      id: 'p-worktree-repair',
      owner: 'heey-global',
      repo: 'repair',
      containerName: 'verity-heey-global--repair',
      state: 'active',
    });
    await ctx.store.createSession({
      sessionId: 's-worktree-repair',
      worktree,
      model: 'claude-opus-4-8',
      projectId: 'p-worktree-repair',
    });
    chmodSync(nested, 0o600);
    chmodSync(worktree, 0o600);
    chmodSync(sessionsRoot, 0o600);
    chmodSync(projectRoot, 0o600);
    try {
      const response = await app.inject({
        method: 'POST',
        url: '/sessions/s-worktree-repair/recover-worktree',
      });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({
        sessionId: 's-worktree-repair',
        repaired: ['project-root', 'sessions-root', 'worktree'],
      });
      expect(lstatSync(nested).mode & 0o777).toBe(0o600);
    } finally {
      chmodSync(projectRoot, 0o700);
      chmodSync(sessionsRoot, 0o700);
      chmodSync(worktree, 0o700);
      rmSync(projectRoot, { recursive: true, force: true });
    }
  });
});

describe('POST /sessions/:id/queue/:itemId/cancel (retract, #80)', () => {
  it('retracts a queued turn (200) and returns its prompt', async () => {
    dequeue.mockResolvedValueOnce({ prompt: 'fix this typo' });
    const res = await app.inject({ method: 'POST', url: '/sessions/s1/queue/q1/cancel' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sessionId: 's1', itemId: 'q1', prompt: 'fix this typo' });
    expect(dequeue).toHaveBeenCalledWith('s1', 'q1');
  });

  it('404s a queued item that is already gone (drained / retracted)', async () => {
    dequeue.mockResolvedValueOnce(undefined);
    const res = await app.inject({ method: 'POST', url: '/sessions/s1/queue/stale/cancel' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: expect.stringContaining('stale') });
  });
});
