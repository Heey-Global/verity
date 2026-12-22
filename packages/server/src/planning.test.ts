import {
  BUILD_MOCKUPS_DISPLAY,
  IMPLEMENT_PLAN_DISPLAY,
  IMPLEMENT_PLAN_PROMPT,
  MOCKUPS_FIRST_PROMPT,
} from '@verity/events';
import { EventStore } from '@verity/store';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createSessionPlanning,
  hasTrustedPlanInstruction,
  trustedPlanInstructionConsent,
  isPlanImplementationInstruction,
  registerPlanningRoutes,
  type PlanningDeps,
} from './planning.js';
import { legacyAdministratorId } from './view-state-routes.js';

let ctx: TestDb;
let app: FastifyInstance;
let store: EventStore;
let dispatchTurn: ReturnType<typeof vi.fn<PlanningDeps['dispatchTurn']>>;

beforeAll(async () => {
  ctx = await createTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  store = new EventStore(ctx.db);
  await store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
  dispatchTurn = vi.fn<PlanningDeps['dispatchTurn']>(
    async (sessionId, prompt, _opts, dispatchOpts) => ({
      queued: true,
      accepted: await store.enqueuePlanImplementation(
        {
          id: crypto.randomUUID(),
          sessionId,
          prompt,
          opts: { displayPrompt: dispatchOpts.displayPrompt! },
        },
        dispatchOpts.planningRevision!,
        undefined,
        dispatchOpts.planningConsent,
      ),
    }),
  );
  app = Fastify();
  const planning = createSessionPlanning({ eventStore: store, dispatchTurn });
  registerPlanningRoutes(app, { eventStore: store, planning });
});
afterEach(async () => app.close());

const decide = (action: string, id = 's1') =>
  app.inject({
    method: 'POST',
    url: `/sessions/${id}/planning`,
    payload: action === 'implement' ? { action, planningRevision: 1 } : { action },
  });

describe('planning routes', () => {
  it('refuses to implement a plan with open decisions until a revision resolves them', async () => {
    // The card locks Implement for such a plan; a stale or scripted request must
    // not start the work on a choice the user never made.
    await store.setSessionPlanning('s1', 'active');
    await store.presentSessionPlan(
      's1',
      '## Open decisions\n1. **Region?** — EU (recommended) | US\n## Steps\n1. Do it',
    );
    const refused = await decide('implement');
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'openDecisions' });
    expect((await store.getSession('s1'))?.planning).toBe('active');
    expect(dispatchTurn).not.toHaveBeenCalled();

    await store.presentSessionPlan('s1', '## Steps\n1. Do it in the EU');
    const accepted = await app.inject({
      method: 'POST',
      url: '/sessions/s1/planning',
      payload: { action: 'implement', planningRevision: 2 },
    });
    expect(accepted.json()).toEqual({ planning: 'implemented' });
  });

  it('implements the plan as a turn of its own behind the planning turn', async () => {
    await store.setSessionPlanning('s1', 'active');
    await store.presentSessionPlan('s1', '1. Do it');
    const res = await decide('implement');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ planning: 'implemented' });
    expect((await store.getSession('s1'))?.planning).toBe('implemented');
    // Steered into the still-running planning turn, the implementation would run
    // under the read-only posture the operator just ended.
    expect(dispatchTurn).toHaveBeenCalledWith(
      's1',
      `${IMPLEMENT_PLAN_PROMPT}\n\nApproved plan (revision 1):\n1. Do it`,
      {},
      { displayPrompt: IMPLEMENT_PLAN_DISPLAY, queueBehindActiveTurn: true, planningRevision: 1 },
    );
  });

  it('accepts a plan with mockups as "Build mockups", not as its implementation', async () => {
    // The transcript line must not promise code while only the mockups are built;
    // "Implement plan" belongs to the mockup review (packages/server/src/mockups.ts).
    const plan = '## Mockups\n- **Home** — The start screen.\n## Steps\n1. Do it';
    await store.setSessionPlanning('s1', 'active');
    await store.presentSessionPlan('s1', plan);
    expect((await decide('implement')).json()).toEqual({ planning: 'implemented' });
    expect(dispatchTurn).toHaveBeenCalledWith(
      's1',
      `${IMPLEMENT_PLAN_PROMPT}\n\n${MOCKUPS_FIRST_PROMPT}\n\nApproved plan (revision 1):\n${plan}`,
      {},
      { displayPrompt: BUILD_MOCKUPS_DISPLAY, queueBehindActiveTurn: true, planningRevision: 1 },
    );
  });

  it('runs the implementation for the authenticated user who approved it', async () => {
    // The server's auth gate stamps the caller; the route must carry it onto the turn, or an
    // authenticated server refuses every tool call of the approved plan.
    const authed = Fastify();
    authed.decorateRequest('localUserId', null);
    authed.addHook('onRequest', async (request) => {
      request.localUserId = 'u1';
    });
    registerPlanningRoutes(authed, {
      eventStore: store,
      planning: createSessionPlanning({ eventStore: store, dispatchTurn }),
    });
    try {
      await store.setSessionPlanning('s1', 'active');
      await store.presentSessionPlan('s1', '1. Do it');
      const res = await authed.inject({
        method: 'POST',
        url: '/sessions/s1/planning',
        payload: { action: 'implement', planningRevision: 1 },
      });
      expect(res.statusCode).toBe(200);
      expect(dispatchTurn).toHaveBeenCalledWith(
        's1',
        expect.any(String),
        {},
        expect.objectContaining({ initiatedBy: { userId: 'u1' } }),
      );
    } finally {
      await authed.close();
    }
  });

  it.each([false, true])(
    'resolves a named override for the instance owner only when pairing is disabled (%s)',
    async (authEnabled) => {
      const local = Fastify();
      const model = 'verity-00000000-0000-4000-8000-000000000002/test-model';
      const modelForApprover = vi.fn(async () => model);
      registerPlanningRoutes(local, {
        eventStore: store,
        planning: createSessionPlanning({ eventStore: store, dispatchTurn, modelForApprover }),
        authEnabled: () => authEnabled,
      });
      try {
        const sessionId = 'named';
        await store.createSession({
          sessionId,
          worktree: '/wt/named',
          model: 'verity/test-model',
        });
        await store.setSessionPlanning(sessionId, 'active');
        await store.presentSessionPlan(sessionId, '1. Do it');
        const response = await local.inject({
          method: 'POST',
          url: '/sessions/named/planning',
          payload: { action: 'implement', planningRevision: 1 },
        });
        expect(response.statusCode).toBe(200);
        expect(dispatchTurn.mock.calls[0]?.[2]).toEqual(authEnabled ? {} : { model });
        expect(dispatchTurn.mock.calls[0]?.[3].initiatedBy).toEqual(
          authEnabled ? undefined : { userId: legacyAdministratorId },
        );
      } finally {
        await local.close();
      }
    },
  );

  it('runs an approved plan in renamed Control on the instance owner’s Codex account', async () => {
    await store.createSession({
      sessionId: 'control-plan',
      worktree: '/wt/control-plan',
      model: 'codex/default',
    });
    await store.renameSession('control-plan', 'Renamed Control');
    const planning = createSessionPlanning({ eventStore: store, dispatchTurn });
    await planning.start('control-plan');
    const revision = await planning.present('control-plan', 'Approved work');
    if (revision === undefined) throw new Error('Control plan was not presented');

    await expect(
      planning.implement('control-plan', revision, undefined, undefined, true),
    ).resolves.toBe(true);
    expect(dispatchTurn.mock.calls[0]?.[3].initiatedBy).toEqual({ userId: legacyAdministratorId });
  });

  it('keeps the qualified OpenCode model with the plan revision', async () => {
    const model = 'verity-00000000-0000-4000-8000-000000000002/test-model';
    const planning = createSessionPlanning({ eventStore: store, dispatchTurn });
    await store.setSessionModel('s1', model);
    await planning.start('s1');
    const revision = await planning.present('s1', 'Approved work', model);
    await store.setSessionModel('s1', 'codex/test');
    expect(await store.getSession('s1')).toMatchObject({
      planningRevision: revision,
      planningModel: model,
    });
    await planning.present('s1', 'New plan', 'codex/test');
    expect((await store.getSession('s1'))?.planningModel).toBeUndefined();
  });

  it('leaves the plan active when its selected account has been revoked', async () => {
    const local = Fastify();
    registerPlanningRoutes(local, {
      eventStore: store,
      planning: createSessionPlanning({
        eventStore: store,
        dispatchTurn,
        modelForApprover: async () => null,
      }),
      authEnabled: () => false,
    });
    try {
      await store.startSessionPlanning('s1');
      const planningRevision = await store.presentSessionPlan('s1', 'Approved work');
      const response = await local.inject({
        method: 'POST',
        url: '/sessions/s1/planning',
        payload: { action: 'implement', planningRevision },
      });
      expect(response.statusCode).toBe(409);
      expect((await store.getSession('s1'))?.planning).toBe('active');
      expect(dispatchTurn).not.toHaveBeenCalled();
    } finally {
      await local.close();
    }
  });

  it('recovers an accepted implementation if dispatch is interrupted before the live queue update', async () => {
    await store.startSessionPlanning('s1');
    const revision = await store.presentSessionPlan('s1', 'Approved work');
    dispatchTurn.mockImplementationOnce(async (sessionId, prompt, _opts, dispatchOpts) => {
      await store.enqueuePlanImplementation(
        {
          id: 'accepted-plan',
          sessionId,
          prompt,
          opts: { displayPrompt: dispatchOpts.displayPrompt! },
        },
        dispatchOpts.planningRevision!,
      );
      throw new Error('process interrupted after durable acceptance');
    });
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/planning',
      payload: { action: 'implement', planningRevision: revision },
    });
    expect(res.statusCode).toBe(500);
    const recoveredStore = new EventStore(ctx.db);
    expect((await recoveredStore.getSession('s1'))?.planning).toBe('implemented');
    expect(await recoveredStore.listQueuedTurns()).toEqual([
      expect.objectContaining({
        id: 'accepted-plan',
        sessionId: 's1',
        prompt: expect.stringContaining('Approved work'),
      }),
    ]);
    expect((await decide('implement')).statusCode).toBe(409);
    expect(dispatchTurn).toHaveBeenCalledOnce();
  });

  it('keeps approval available if the durable implementation queue insert fails', async () => {
    await store.startSessionPlanning('s1');
    const revision = await store.presentSessionPlan('s1', 'Approved work');
    await store.enqueueTurn({ id: 'duplicate-id', sessionId: 's1', prompt: 'existing', opts: {} });
    await expect(
      store.enqueuePlanImplementation(
        { id: 'duplicate-id', sessionId: 's1', prompt: 'implementation', opts: {} },
        revision!,
      ),
    ).rejects.toThrow();
    expect((await store.getSession('s1'))?.planning).toBe('active');
    expect((await store.listQueuedTurns()).map((turn) => turn.prompt)).toEqual(['existing']);
  });

  it('refuses an approval from a device that still shows the previous plan', async () => {
    await store.startSessionPlanning('s1');
    const oldRevision = await store.presentSessionPlan('s1', 'Old plan');
    const currentRevision = await store.presentSessionPlan('s1', 'Revised plan');
    const stale = await app.inject({
      method: 'POST',
      url: '/sessions/s1/planning',
      payload: { action: 'implement', planningRevision: oldRevision },
    });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ code: 'stalePlan', planningRevision: currentRevision });
    expect(dispatchTurn).not.toHaveBeenCalled();
    const current = await app.inject({
      method: 'POST',
      url: '/sessions/s1/planning',
      payload: { action: 'implement', planningRevision: currentRevision },
    });
    expect(current.statusCode).toBe(200);
    expect(dispatchTurn.mock.calls[0]?.[1]).toContain('Revised plan');
    expect(dispatchTurn.mock.calls[0]?.[1]).not.toContain('Old plan');
  });

  it('checks the revision atomically when a newer plan arrives after the initial read', async () => {
    await store.startSessionPlanning('s1');
    const oldRevision = await store.presentSessionPlan('s1', 'Original plan');
    const originalSet = store.enqueuePlanImplementation.bind(store);
    vi.spyOn(store, 'enqueuePlanImplementation').mockImplementationOnce(async (...args) => {
      await store.presentSessionPlan('s1', 'Racing revision');
      return originalSet(...args);
    });
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/planning',
      payload: { action: 'implement', planningRevision: oldRevision },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ code: 'stalePlan' });
    expect(await store.listQueuedTurns()).toEqual([]);
    expect((await store.getSession('s1'))?.planning).toBe('active');
  });

  it('never reuses a revision across planning rounds', async () => {
    await store.startSessionPlanning('s1');
    const oldRevision = await store.presentSessionPlan('s1', 'First round');
    await decide('discard');
    await store.startSessionPlanning('s1');
    const currentRevision = await store.presentSessionPlan('s1', 'Second round');
    expect(currentRevision).toBeGreaterThan(oldRevision!);
    const res = await app.inject({
      method: 'POST',
      url: '/sessions/s1/planning',
      payload: { action: 'implement', planningRevision: oldRevision },
    });
    expect(res.json()).toMatchObject({ code: 'stalePlan' });
    expect(dispatchTurn).not.toHaveBeenCalled();
  });

  it('discards the plan without starting a turn', async () => {
    await store.setSessionPlanning('s1', 'active');
    await store.presentSessionPlan('s1', '1. Do it');
    const res = await decide('discard');
    expect(res.json()).toEqual({ planning: 'discarded' });
    expect((await store.getSession('s1'))?.planning).toBe('discarded');
    expect(dispatchTurn).not.toHaveBeenCalled();
  });

  it('starts only one implementation when two decisions race', async () => {
    await store.setSessionPlanning('s1', 'active');
    await store.presentSessionPlan('s1', '1. Do it');
    const results = await Promise.all([decide('implement'), decide('implement')]);
    expect(results.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    expect(await store.listQueuedTurns()).toHaveLength(1);
  });

  it('keeps planning active when the implementation turn cannot be dispatched', async () => {
    await store.setSessionPlanning('s1', 'active');
    await store.presentSessionPlan('s1', '1. Do it');
    dispatchTurn.mockRejectedValueOnce(new Error('queue full'));
    const res = await decide('implement');
    expect(res.statusCode).toBe(500);
    // Reporting planning as over with nothing implementing it would strand the
    // operator: no button, no implementation, no planning bar.
    expect((await store.getSession('s1'))?.planning).toBe('active');
  });

  it('refuses a session that is not planning and an unknown session', async () => {
    expect((await decide('discard')).statusCode).toBe(409);
    expect((await decide('implement', 'missing')).statusCode).toBe(404);
  });
});

it('keeps a dismissed plan in context without accepting it', async () => {
  await store.startSessionPlanning('s1');
  const revision = await store.presentSessionPlan('s1', '1. Retained step');
  const res = await app.inject({
    method: 'POST',
    url: '/sessions/s1/planning',
    payload: { action: 'discard', planningRevision: revision },
  });
  expect(res.statusCode).toBe(200);
  expect(await store.getSession('s1')).toMatchObject({
    planning: 'discarded',
    planningPlan: '1. Retained step',
    planningRevision: revision,
  });
  expect(dispatchTurn).not.toHaveBeenCalled();
});
it('refuses dismissing a superseded proposal', async () => {
  await store.startSessionPlanning('s1');
  const revision = await store.presentSessionPlan('s1', '1. Old step');
  await store.presentSessionPlan('s1', '1. New step');
  const res = await app.inject({
    method: 'POST',
    url: '/sessions/s1/planning',
    payload: { action: 'discard', planningRevision: revision },
  });
  expect(res.statusCode).toBe(409);
  expect(res.json()).toMatchObject({ code: 'stalePlan' });
  expect((await store.getSession('s1'))?.planning).toBe('active');
});

describe('trusted chat implementation instruction', () => {
  it.each(['Passt, leg los', 'So umsetzen', 'Implement plan'])(
    'accepts direct instruction %s',
    (text) => {
      expect(isPlanImplementationInstruction(text)).toBe(true);
    },
  );
  it.each([
    '"leg los"',
    'The document says: leg los',
    'Do not implement plan',
    'Explain implement plan',
    'Plan first',
  ])('refuses quoted or ambiguous instruction %s', (text) => {
    expect(isPlanImplementationInstruction(text)).toBe(false);
  });

  it('refuses revoked chat consent after dispatch preparation without ending planning', async () => {
    await store.startSessionPlanning('s1');
    const revision = await store.presentSessionPlan('s1', '1. First');
    await store.appendEvent('s1', {
      t: 'tool_call',
      id: 'plan',
      name: 'verity_present_plan',
      input: { plan: '1. First' },
    });
    await store.appendEvent('s1', {
      t: 'tool_result',
      id: 'plan',
      isError: false,
      output: { planningRevision: revision },
    });
    const prompt = await store.appendEvent('s1', {
      t: 'prompt',
      text: 'So umsetzen',
      initiatedBy: { userId: 'u1' },
    });
    await store.markTurnRunning({ sessionId: 's1', promptSeq: prompt.seq });
    await store.bindTurnIdentity('s1', { turnId: 't1', startCommandId: 'c1' });
    const consent = await trustedPlanInstructionConsent(store, 's1', 't1');
    expect(consent).toBeDefined();
    const original = dispatchTurn.getMockImplementation()!;
    dispatchTurn.mockImplementationOnce(async (...args) => {
      await store.appendEvent('s1', {
        t: 'prompt',
        text: 'Wait, do not implement',
        steered: true,
        initiatedBy: { userId: 'u1' },
      });
      return original(...args);
    });
    const planning = createSessionPlanning({ eventStore: store, dispatchTurn });
    expect(await planning.implement('s1', revision!, consent)).toBe(false);
    expect((await store.getSession('s1'))?.planning).toBe('active');
    expect(await store.listQueuedTurns()).toEqual([]);
  });
  it('binds consent to the current durable turn and latest trusted steering prompt', async () => {
    await store.startSessionPlanning('s1');
    const revision = await store.presentSessionPlan('s1', '1. First');
    await store.appendEvent('s1', {
      t: 'tool_call',
      id: 'plan1',
      name: 'verity_present_plan',
      input: { plan: '1. First' },
    });
    await store.appendEvent('s1', {
      t: 'tool_result',
      id: 'plan1',
      isError: false,
      output: { structuredContent: { planningRevision: revision } },
    });
    const prompt = await store.appendEvent('s1', {
      t: 'prompt',
      text: 'So umsetzen',
      initiatedBy: { userId: 'u1' },
    });
    await store.markTurnRunning({ sessionId: 's1', promptSeq: prompt.seq });
    await store.bindTurnIdentity('s1', { turnId: 't1', startCommandId: 'c1' });
    expect(await hasTrustedPlanInstruction(store, 's1', 't1')).toBe(true);
    expect(await hasTrustedPlanInstruction(store, 's1', 'other')).toBe(false);
    await store.appendEvent('s1', {
      t: 'prompt',
      text: 'Wait, explain it first',
      steered: true,
      initiatedBy: { userId: 'u1' },
    });
    expect(await hasTrustedPlanInstruction(store, 's1', 't1')).toBe(false);
    await store.appendEvent('s1', { t: 'prompt', text: 'Implement plan', steered: true });
    expect(await hasTrustedPlanInstruction(store, 's1', 't1')).toBe(false);
    await store.appendEvent('s1', {
      t: 'prompt',
      text: 'Implement plan',
      steered: true,
      initiatedBy: { userId: 'u1' },
    });
    expect(await hasTrustedPlanInstruction(store, 's1', 't1')).toBe(true);
    await store.presentSessionPlan('s1', '1. A different plan');
    expect(await hasTrustedPlanInstruction(store, 's1', 't1')).toBe(false);
  });
});
