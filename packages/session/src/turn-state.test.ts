import { MEMORY_SYSTEM_PROMPT, PLANNING_ACTIVE_SYSTEM_PROMPT } from '@verity/events';
import { createIsolatedTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { RunTurnOptions } from './backend-contract.js';
import {
  RUNNER_SUPERVISOR_BACKENDS,
  type Backend,
  type RunnerSupervisorBackend,
} from './backend.js';
import type { ConductorDeps } from './conductor-deps.js';
import { Conductor } from './conductor.js';

let ctx: TestDb;
beforeAll(async () => {
  ctx = await createIsolatedTestDb();
});
afterAll(async () => {
  await ctx.close();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  await ctx.store.createSession({ sessionId: 's', worktree: '/wt/s', model: 'test' });
});

const CHANGES = '# Current Verity state: changes';
const FULL = 'These are the complete current values';

function setup(kind: RunnerSupervisorBackend, deps: Partial<ConductorDeps> = {}) {
  const runs: RunTurnOptions[] = [];
  const turn = { exitCode: 0, compacts: false };
  const backend: Backend = {
    runnerSupervisorBackend: kind,
    run: async (opts) => {
      runs.push(opts);
      await opts.onSession?.('thread');
      if (turn.compacts) await ctx.store.appendEvent('s', { t: 'compaction', boundary: true });
      return { sessionId: 'thread', exitCode: turn.exitCode, stderr: '', aborted: false };
    },
  };
  const create = () =>
    new Conductor({ store: ctx.store, backend, worktreeExists: async () => true, ...deps });
  return { runs, turn, create };
}

const review = (verdict: 'open' | 'discarded') =>
  ctx.store.updateSessionMockups('s', (current) => ({
    ...current,
    state: 'pending',
    revision: 1,
    screens: [
      { name: 'Menu', attachment: 'a', mediaType: 'image/png', width: 1, height: 1, verdict },
    ],
  }));

describe.each(RUNNER_SUPERVISOR_BACKENDS)('changing state for %s', (kind) => {
  it('sends a mark made after the first turn with the message', async () => {
    const { runs, create } = setup(kind);
    const conductor = create();
    await review('open');
    await conductor.sendTurn('s', 'one');
    await review('discarded');
    await conductor.sendTurn('s', 'two');
    expect(runs[1]?.resumeSessionId).toBe('thread');
    expect(runs[1]?.prompt).toMatch(/^two\n/);
    expect(runs[1]?.appendSystemPrompt).not.toContain('Menu');
    expect(runs[1]?.prompt).toContain('- Menu: discarded');
    // The chat shows what the user wrote, without the added state.
    const prompts = (await ctx.store.getEvents('s')).filter((event) => event.t === 'prompt');
    expect(prompts.map((event) => event.text)).toEqual(['one', 'two']);
  });

  it('reports state that changed or ended, and never as policy', async () => {
    let tasks = '# Assigned tasks\n- #t1 First';
    const { runs, create } = setup(kind, { assignedTasksPrompt: () => tasks });
    const conductor = create();
    await ctx.store.setSessionPlanning('s', 'active');
    await review('open');
    await conductor.sendTurn('s', 'one');
    await ctx.store.setSessionPlanning('s', 'discarded');
    await review('discarded');
    tasks = '';
    await conductor.sendTurn('s', 'two');
    for (const run of runs)
      expect(run.appendSystemPrompt).not.toMatch(/Planning mode is active|#t1|Mockup review/);
    expect(runs[0]?.prompt).toContain(PLANNING_ACTIVE_SYSTEM_PROMPT);
    expect(runs[1]?.prompt).toContain('The user dismissed the plan.');
    expect(runs[1]?.prompt).toContain('Assigned tasks: no longer applies.');
  });

  it('ends a planning mode without revoking the standing instructions', async () => {
    const { runs, create } = setup(kind);
    const conductor = create();
    await ctx.store.setSessionPlanning('s', 'active');
    await conductor.sendTurn('s', 'one');
    await ctx.store.setSessionPlanning('s', 'implemented');
    await conductor.sendTurn('s', 'two');
    expect(runs[0]?.prompt).toContain(
      'including how to plan and the workspace rules, stay in force',
    );
    expect(runs[1]?.prompt).toContain('Active or dismissed planning mode: no longer applies.');
  });

  it('adds nothing while nothing changed', async () => {
    const { runs, create } = setup(kind, { assignedTasksPrompt: () => '- #t1 First' });
    const conductor = create();
    await conductor.sendTurn('s', 'one');
    await conductor.sendTurn('s', 'two');
    expect(runs[0]?.prompt).toContain('- #t1 First');
    expect(runs[1]?.prompt).toBe('two');
  });

  it.each(['restart', 'failed turn', 'compaction'])(
    'states everything again after a %s',
    async (cause) => {
      const { runs, turn, create } = setup(kind, {
        assignedTasksPrompt: () => '- #t1 First',
      });
      let conductor = create();
      await conductor.sendTurn('s', 'one');
      if (cause === 'failed turn') turn.exitCode = 1;
      if (cause === 'compaction') turn.compacts = true;
      if (cause === 'restart') conductor = create();
      else await conductor.sendTurn('s', 'between');
      turn.exitCode = 0;
      turn.compacts = false;
      await conductor.sendTurn('s', 'last');
      expect(runs.at(-1)?.prompt).toContain(FULL);
      expect(runs.at(-1)?.prompt).toContain('- #t1 First');
    },
  );

  it('does not report secrets as gone when their lookup fails', async () => {
    await ctx.store.createProject({
      id: 'p',
      owner: 'o',
      repo: 'r',
      containerName: 'p',
      state: 'active',
    });
    await ctx.store.setSessionProject('s', 'p');
    let fail = false;
    const { runs, create } = setup(kind, {
      brokeredSecretAliases: async () => {
        if (fail) throw new Error('offline');
        return ['API_KEY'];
      },
    });
    const conductor = create();
    await conductor.sendTurn('s', 'one');
    fail = true;
    await conductor.sendTurn('s', 'two');
    expect(runs[0]?.prompt).toContain('API_KEY');
    expect(runs[1]?.prompt).toContain('Names listed earlier may still be valid.');
    expect(runs[1]?.prompt).not.toContain('no longer applies');
  });
});

describe('an agent with its own system prompt', () => {
  const kind = 'claude-acp';

  it('gets the complete policy on every turn', async () => {
    // It reads the prompt again only after a compaction; the short resume form would
    // then replace the policy for good.
    const { runs, create } = setup(kind);
    const conductor = create();
    await conductor.sendTurn('s', 'one');
    await conductor.sendTurn('s', 'two');
    expect(runs[1]?.resumeSessionId).toBe('thread');
    expect(runs[1]?.appendSystemPrompt).toContain(MEMORY_SYSTEM_PROMPT);
    expect(runs[1]?.appendSystemPrompt).toBe(runs[0]?.appendSystemPrompt);
  });

  it('leaves a command alone and delivers the change with the next message', async () => {
    const { runs, create } = setup(kind);
    const conductor = create();
    await conductor.sendTurn('s', 'one');
    await review('discarded');
    await conductor.sendTurn('s', '/compact');
    await conductor.sendTurn('s', 'two');
    expect(runs[1]?.prompt).toBe('/compact');
    expect(runs[2]?.prompt).toContain(CHANGES);
    expect(runs[2]?.prompt).toContain('- Menu: discarded');
  });

  it.each(['/review the login', '/tmp is full, clean it up'])(
    'delivers the state with %j, which starts work',
    async (message) => {
      const { runs, create } = setup(kind);
      await ctx.store.setSessionPlanning('s', 'active');
      await create().sendTurn('s', message);
      expect(runs[0]?.prompt?.startsWith(message)).toBe(true);
      expect(runs[0]?.prompt).toContain(PLANNING_ACTIVE_SYSTEM_PROMPT);
    },
  );

  it('does not take a command for the delivery of state a failed turn lost', async () => {
    const { runs, turn, create } = setup(kind);
    const conductor = create();
    await conductor.sendTurn('s', 'one');
    await review('discarded');
    turn.exitCode = 1;
    await conductor.sendTurn('s', 'lost');
    turn.exitCode = 0;
    await conductor.sendTurn('s', '/compact');
    await conductor.sendTurn('s', 'two');
    expect(runs.at(-1)?.prompt).toContain('- Menu: discarded');
  });
});
