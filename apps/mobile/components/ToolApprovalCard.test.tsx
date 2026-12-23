// The card reads the approver's rights only when it offers a destination to remember.
jest.mock('../lib/client', () => ({ createVerityClient: jest.fn(() => null) }));
import { fireEvent, render, screen } from '@testing-library/react-native';

import { hasToolApprovalCard, ToolApprovalCard } from './ToolApprovalCard';

const docker = (input: Record<string, unknown>) => ({ tool: 'verity_docker', input });

it('offers the three access answers for a Docker read', async () => {
  const allow = jest.fn();
  const deny = jest.fn();
  await render(
    <ToolApprovalCard
      request={docker({ operation: 'read_logs', container: 'verity-server', tail: 50 })}
      actions={{ allow, deny, deciding: false, disabled: false }}
    />,
  );
  expect(screen.getByRole('header', { name: 'Docker: Read logs?' })).toBeTruthy();
  expect(screen.queryByText('Container verity-server')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Collapse request' }));
  expect(screen.getByText('Container verity-server')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Expand request' }));
  expect(screen.getByText('verity-server')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Allow for this session' }));
  expect(allow.mock.calls).toEqual([['session']]);
  expect(deny).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Show technical details' }));
  expect(screen.getByText('docker logs --tail 50 verity-server')).toBeTruthy();
});

it('offers the same answers for a change, scoped to exactly that change', async () => {
  // The server keys a change's session allowance on the exact request; the card says so.
  const allow = jest.fn();
  await render(
    <ToolApprovalCard
      request={docker({ operation: 'exec', container: 'web', command: ['df', '-h'] })}
      actions={{ allow, deny: jest.fn(), deciding: false, disabled: false }}
    />,
  );
  expect(screen.getByText('df -h')).toBeTruthy();
  expect(screen.getByText(/An allow covers exactly this command/u)).toBeTruthy();
  const session = screen.getByRole('button', { name: 'Allow for this session' });
  expect(session.props.accessibilityHint).toMatch(/exactly this Docker change/u);
  await fireEvent.press(session);
  expect(allow.mock.calls).toEqual([['session']]);
});

it('leaves an unreadable Docker request to the generic prompt', () => {
  expect(hasToolApprovalCard(docker({ operation: 'prune' }))).toBe(false);
  expect(hasToolApprovalCard(docker({ operation: 'list_images' }))).toBe(true);
  expect(hasToolApprovalCard({ tool: 'verity_secret_run', input: {} })).toBe(true);
  expect(hasToolApprovalCard({ tool: 'verity_gmail', input: {} })).toBe(false);
});
