import { IMPLEMENT_PLAN_DISPLAY, IMPLEMENT_PLAN_PROMPT } from '@verity/events';
import { createTestDb } from '@verity/store/testing';
import { it, expect, vi } from 'vitest';
import { Conductor } from './conductor.js';
import type { RunnerClient, StartTurnHooks } from './runner-contract.js';

it.each([false, true])(
  'drains an approved implementation past a native exit (recovered: %s)',
  async (recovered) => {
    const db = await createTestDb();
    try {
      const { store } = db;
      await store.createSession({ sessionId: 's1', worktree: '/wt/s1', model: 'm' });
      const done = { sessionId: 's1', exitCode: 0, stderr: '', aborted: false };
      const controls = { steer: async () => false, cancel: async () => true };
      const denied = vi.fn().mockResolvedValue(true);
      const live = (hooks: StartTurnHooks) => {
        hooks.onPermissionRequest?.({
          toolName: 'ExitPlanMode',
          toolUseId: 'exit',
          requestId: '1',
          input: {},
        });
        return {
          ...controls,
          result: new Promise<typeof done>((resolve) => {
            denied.mockImplementation(async () => {
              setTimeout(() => resolve(done), 0);
              return true;
            });
          }),
          answerPermission: denied,
        };
      };
      const started: string[] = [];
      const runner: RunnerClient = {
        attach: (_, hooks) => live(hooks),
        startTurn: (opts, hooks) => {
          if (opts.prompt === 'go') return live(hooks);
          started.push(opts.prompt ?? '');
          return {
            ...controls,
            result: Promise.resolve(done),
            answerPermission: async () => false,
          };
        },
      };
      const c = new Conductor({
        store,
        permissionControl: true,
        worktreeExists: async () => true,
        runner: () => runner,
        runnerRecovery: {
          discover: async () => ({
            status: 'live',
            target: {
              sessionId: 's1',
              turnId: 't1',
              eventFilePath: '/rt/events',
              controlSocketPath: '/rt/control',
            },
          }),
        },
      });
      if (recovered) {
        const { seq } = await store.appendEvent('s1', { t: 'prompt', text: 'go' });
        await store.markTurnRunning({ sessionId: 's1', promptSeq: seq });
        await store.bindTurnIdentity('s1', { turnId: 't1', startCommandId: 'c1' });
      } else {
        await c.dispatchTurn('s1', 'go');
        await vi.waitFor(() => expect(c.pendingPermissions('s1')).toEqual(['exit']));
      }
      await store.startSessionPlanning('s1');
      const revision = await store.presentSessionPlan('s1', 'Approved work');
      if (recovered) {
        await store.enqueuePlanImplementation(
          {
            sessionId: 's1',
            id: 'q',
            prompt: IMPLEMENT_PLAN_PROMPT,
            opts: { displayPrompt: IMPLEMENT_PLAN_DISPLAY },
          },
          revision!,
        );
        await c.recover();
      } else {
        await c.dispatchTurn(
          's1',
          IMPLEMENT_PLAN_PROMPT,
          {},
          {
            planningRevision: revision!,
            displayPrompt: IMPLEMENT_PLAN_DISPLAY,
            queueBehindActiveTurn: true,
          },
        );
      }
      await vi.waitFor(() =>
        expect(denied).toHaveBeenCalledWith('exit', expect.objectContaining({ behavior: 'deny' })),
      );
      await vi.waitFor(() =>
        expect(started).toEqual([expect.stringContaining(IMPLEMENT_PLAN_PROMPT)]),
      );
      await vi.waitFor(() => expect(c.isBusy('s1')).toBe(false));
      expect(await store.listQueuedTurns()).toHaveLength(0);
    } finally {
      await db.close();
    }
  },
);
