// The card reads the approver's rights only when it offers a destination to remember.
jest.mock('../lib/client', () => ({ createVerityClient: jest.fn(() => null) }));
import { fireEvent, render, screen } from '@testing-library/react-native';

import { hasToolApprovalCard, ToolApprovalCard } from './ToolApprovalCard';

const docker = (input: Record<string, unknown>) => ({ tool: 'verity_docker', input });

it('offers the session allowance for a Docker read', async () => {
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
  await fireEvent.press(screen.getByRole('button', { name: 'Allow once' }));
  await fireEvent.press(
    screen.getByRole('button', { name: 'Allow read-only Docker this session' }),
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Deny' }));
  expect(allow.mock.calls).toEqual([[], ['session']]);
  expect(deny).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole('button', { name: 'Show technical details' }));
  expect(screen.getByText('docker logs --tail 50 verity-server')).toBeTruthy();
});

it('asks for each change on its own and shows the exec arguments', async () => {
  // The server never lets a session allowance cover a change; offering one here would
  // save a scope that then silently does nothing.
  await render(
    <ToolApprovalCard
      request={docker({ operation: 'exec', container: 'web', command: ['df', '-h'] })}
      actions={{ allow: jest.fn(), deny: jest.fn(), deciding: false, disabled: false }}
    />,
  );
  expect(screen.getByText('df -h')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Allow read-only Docker this session' })).toBeNull();
  expect(screen.getByText(/You approve this command only/u)).toBeTruthy();
});

it('leaves an unreadable Docker request to the generic prompt', () => {
  expect(hasToolApprovalCard(docker({ operation: 'prune' }))).toBe(false);
  expect(hasToolApprovalCard(docker({ operation: 'list_images' }))).toBe(true);
  expect(hasToolApprovalCard({ tool: 'verity_secret_run', input: {} })).toBe(true);
  expect(hasToolApprovalCard({ tool: 'verity_gmail', input: {} })).toBe(false);
});
