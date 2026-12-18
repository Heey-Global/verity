import { EXIT_PLAN_MODE_CAVEAT, EXIT_PLAN_MODE_TITLE } from '@verity/mobile';
import { fireEvent, render, screen } from '@testing-library/react-native';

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

const setup = { command: 'npm ci', manager: 'npm', supported: true, configFile: '.npmrc' };
const exception = {
  manager: 'npm',
  command:
    'npm ci\nRelease-age exception for this installation only (3 days):\n@org/app@2.15.0: available 2026-12-17T14:15:36.924Z',
  packages: ['@org/app@2.15.0'],
  minimumAgeDays: 3,
  supported: false,
};
async function installCard(input: unknown, canAnswer = true) {
  const onDecide = jest.fn();
  await render(
    <PermissionApprovalCard
      sessionId="s1"
      pending={{ ...exitPlan(input), tool: 'verity_package_install' }}
      deciding={false}
      dead={false}
      canAnswer={canAnswer}
      onDecide={onDecide}
    />,
  );
  return onDecide;
}

it('keeps a saved project preference distinct from cancelling an installation', async () => {
  const decide = await installCard(setup);
  expect(screen.getByText('npm ci')).toBeTruthy();
  expect(screen.getByText('npm safety')).toBeTruthy();
  expect(screen.getByText('For new package versions across this project')).toBeTruthy();
  expect(
    screen.getByText(/“No delay” stops future delay setup prompts for all package managers/),
  ).toBeTruthy();
  await fireEvent.press(screen.getByText('No delay'));
  expect(decide).toHaveBeenCalledWith('toolu_1', {
    behavior: 'allow',
    updatedInput: { action: 'skip' },
  });
  await fireEvent.press(screen.getByText('Use 3-day delay'));
  expect(decide).toHaveBeenCalledWith('toolu_1', {
    behavior: 'allow',
    updatedInput: { action: 'configure' },
  });
});

it('shows the scoped release and expiry before allowing just this install', async () => {
  const decide = await installCard(exception);
  expect(screen.getByText('@org/app')).toBeTruthy();
  expect(screen.queryByText(/stops future delay setup prompts/)).toBeNull();
  expect(screen.getByText('Version 2.15.0 · npm ci')).toBeTruthy();
  expect(screen.getByText('Wait ends Dec 17, 2026 at 14:15:37 UTC')).toBeTruthy();
  expect(screen.queryByText(/can't delay/)).toBeNull();
  expect(screen.queryByTestId('permission-request-details')).toBeNull();
  await fireEvent.press(screen.getByLabelText(/^Show install details/));
  expect(screen.getByTestId('permission-request-details')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText(/^Hide install details/));
  expect(screen.queryByTestId('permission-request-details')).toBeNull();
  expect(decide).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Cancel'));
  expect(decide).toHaveBeenCalledWith('toolu_1', { behavior: 'deny' });
  await fireEvent.press(screen.getByText('Skip wait once'));
  expect(decide).toHaveBeenCalledWith('toolu_1', {
    behavior: 'allow',
    updatedInput: { action: 'install' },
  });
});

it('shows the package without offering a decision to a viewer', async () => {
  await installCard(exception, false);
  expect(screen.getByText('@org/app')).toBeTruthy();
  expect(screen.queryByText('Skip wait once')).toBeNull();
  expect(screen.queryByText('Cancel')).toBeNull();
});

it('discloses a saved project-wide skip for unsupported package managers', async () => {
  await installCard({ ...setup, supported: false, manager: 'other' });
  expect(
    screen.getByText(/“Install anyway” stops future delay setup prompts for all package managers/),
  ).toBeTruthy();
});

it('keeps long handoff destinations out of the heading and shows them in full once', async () => {
  const input = {
    target: {
      sessionId: 'internal-id',
      sessionName: 'Containerstart nach Firewallaktivierung',
      sessionProject: 'acme/site',
      sessionLastActivityAt: 200,
    },
    title: 'Investigate',
    briefing: 'Check polling.',
  };
  await render(
    <PermissionApprovalCard
      sessionId="s1"
      pending={{ ...exitPlan(input), tool: 'verity_session_handoff' }}
      deciding={false}
      dead={false}
      onDecide={() => {}}
    />,
  );
  expect(screen.getByRole('header', { name: 'Send briefing?' })).toBeTruthy();
  expect(
    screen.getByText(
      'To session “Containerstart nach Firewallaktivierung” in project acme/site (last active 1970-01-01T00:00:00.200Z)',
    ),
  ).toBeTruthy();
  expect(screen.getByText('Check polling.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Allow Verity · Session · Handoff' })).toBeEnabled();
});

it.each([
  ['start', 'Start linked session?'],
  ['link', 'Link sessions?'],
])('shows full-width coordination details for %s', async (operation, title) => {
  const input = {
    operation,
    scope: 'Only this assignment',
    message: 'Check the cluster. '.repeat(40).trim(),
    targetProject: { name: 'Example', id: 'project-id' },
  };
  await render(
    <PermissionApprovalCard
      sessionId="s1"
      pending={{ ...exitPlan(input), tool: 'verity_session_coordinate' }}
      deciding={false}
      dead={false}
      onDecide={() => {}}
    />,
  );
  expect(screen.getByRole('header', { name: title })).toBeTruthy();
  for (const label of ['Scope', 'Message', 'Target project'])
    expect(screen.getByText(label).parent).toHaveStyle({ flexDirection: 'column' });
  expect(screen.getByText(input.message)).toBeTruthy();
  expect(screen.getByText('project-id')).toBeTruthy();
});

// The assistant may have read project knowledge before preparing a mail; the card
// must say so, or the approval is given blind to what may leave the project.
it('names the projects whose knowledge the turn read on an outbound card', async () => {
  await render(
    <PermissionApprovalCard
      sessionId="s1"
      pending={{
        ...exitPlan({
          action: 'send_draft',
          draftId: 'd1',
          to: ['team@example.com'],
          cc: [],
          bcc: [],
          subject: 'Pairing',
          body: 'Hello',
          externalUrls: [],
          attachments: [],
          knowledgeFrom: ['team/verity'],
        }),
        tool: 'verity_gmail',
      }}
      deciding={false}
      dead={false}
      onDecide={() => {}}
    />,
  );
  expect(screen.getByText(/May contain project knowledge from team\/verity/)).toBeTruthy();
});
