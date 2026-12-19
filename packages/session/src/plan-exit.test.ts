import { it, expect, vi } from 'vitest';
import { PlanExit } from './plan-exit.js';
it.each([true, false])(
  'declines only the prior turn native exit, already pending: %s',
  (before) => {
    const deny = vi.fn().mockResolvedValue(true);
    const guard = new PlanExit(deny);
    const turn = {};
    const request = { toolName: 'ExitPlanMode', toolUseId: 'exit', requestId: '1', input: {} };
    guard.pending('s', turn, request);
    expect(deny).not.toHaveBeenCalled();
    guard.queued('s', turn, before ? new Map([['exit', request]]) : undefined);
    if (!before) guard.pending('s', turn, request);
    guard.pending('s', {}, request);
    guard.pending('s', turn, { ...request, toolName: 'Bash' });
    expect(deny).toHaveBeenCalledTimes(1);
    expect(deny).toHaveBeenCalledWith('s', 'exit', expect.objectContaining({ behavior: 'deny' }));
  },
);
