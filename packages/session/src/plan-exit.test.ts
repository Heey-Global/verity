import { IMPLEMENT_PLAN_DISPLAY, IMPLEMENT_PLAN_PROMPT } from '@verity/events';
import { it, expect, vi } from 'vitest';
import { PlanExit } from './plan-exit.js';
it.each([true, false])(
  'declines only the prior turn native exit, already pending: %s',
  (before) => {
    const deny = vi.fn().mockResolvedValue(true);
    const guard = new PlanExit(() => true, deny);
    const turn = {};
    const request = { toolName: 'ExitPlanMode', toolUseId: 'exit', requestId: '1', input: {} };
    guard.pending('s', turn, request);
    expect(deny).not.toHaveBeenCalled();
    guard.queued('s', turn, 'id', before ? new Map([['exit', request]]) : undefined);
    if (!before) guard.pending('s', turn, request);
    guard.pending('s', {}, request);
    guard.pending('s', turn, { ...request, toolName: 'Bash' });
    expect(deny).toHaveBeenCalledTimes(1);
    expect(deny).toHaveBeenCalledWith('s', 'exit', expect.objectContaining({ behavior: 'deny' }));
  },
);

it('restores a queued implementation and stops declining exits after retraction', () => {
  const deny = vi.fn().mockResolvedValue(true);
  const queue = new Set(['id']);
  const guard = new PlanExit((_, id) => queue.has(id), deny);
  const turn = {};
  const request = { toolName: 'ExitPlanMode', toolUseId: 'exit', requestId: '1', input: {} };
  guard.recover(
    {
      sessionId: 's',
      id: 'id',
      prompt: IMPLEMENT_PLAN_PROMPT,
      opts: { displayPrompt: IMPLEMENT_PLAN_DISPLAY },
    },
    turn,
    new Map([['exit', request]]),
  );
  expect(deny).toHaveBeenCalledTimes(1);
  queue.clear();
  guard.pending('s', turn, request);
  expect(deny).toHaveBeenCalledTimes(1);
});
