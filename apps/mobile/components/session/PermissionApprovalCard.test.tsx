import { EXIT_PLAN_MODE_CAVEAT, EXIT_PLAN_MODE_TITLE } from '@verity/mobile';
import { render, screen } from '@testing-library/react-native';

import { PermissionApprovalCard } from './PermissionApprovalCard';

const exitPlan = (input: unknown) => ({
  toolUseId: 'toolu_1',
  tool: 'ExitPlanMode',
  input,
  riskClass: 'ask' as const,
  createdAt: 0,
});

// Approving ExitPlanMode lets the agent change files whatever its input looks like.
// A newer input shape the summariser does not read must not turn the card into a
// generic "Allow once" without that warning.
it.each([
  ['a plan it reads', { plan: '# Ship it' }],
  ['an input with an unknown field', { plan: '# Ship it', allowedPrompts: ['run tests'] }],
  ['an empty plan', { plan: '' }],
])('words ExitPlanMode as implementation approval for %s', async (_case, input) => {
  const unread = 'allowedPrompts' in input;
  await render(
    <PermissionApprovalCard
      sessionId="s1"
      pending={exitPlan(input)}
      deciding={false}
      dead={false}
      onDecide={() => {}}
    />,
  );
  expect(screen.getByText(EXIT_PLAN_MODE_TITLE)).toBeTruthy();
  expect(screen.getByText(EXIT_PLAN_MODE_CAVEAT)).toBeTruthy();
  expect(screen.getByText('Approve plan')).toBeTruthy();
  expect(screen.queryByText('Allow once')).toBeNull();
  // A field nothing words (it may widen what the agent can do) stays in view.
  if (unread) expect(screen.getByText(/run tests/)).toBeTruthy();
});
