import { renderHook } from '@testing-library/react-native';
import type { PendingPermission } from '@verity/mobile';

import { usePlanReply } from '../hooks/usePlanAnswers';

const pending = (tool: string): PendingPermission => ({
  toolUseId: 'p1',
  tool,
  input: {},
  riskClass: 'ask',
  createdAt: 0,
});

it.each([
  // The hidden prompt holds the turn: undeclined, the reply waits with nothing on screen to tap.
  ['declines the hidden plan exit', 'ExitPlanMode', true, true, 1],
  ['keeps it when the reply was not sent', 'ExitPlanMode', true, false, 0],
  ['keeps it when no plan card hides it', 'ExitPlanMode', false, true, 0],
  ['keeps every other request', 'Bash', true, true, 0],
])('%s', async (_name, tool, hasPlan, accepted, declined) => {
  const decide = jest.fn();
  const send = jest.fn((_text: string) => Promise.resolve(accepted));
  const { result } = await renderHook(() => usePlanReply(send, hasPlan && pending(tool), decide));
  await expect(result.current('change step 2')).resolves.toBe(accepted);
  expect(send).toHaveBeenCalledWith('change step 2');
  expect(decide).toHaveBeenCalledTimes(declined);
  if (declined) expect(decide).toHaveBeenCalledWith('p1', { behavior: 'deny' });
});
