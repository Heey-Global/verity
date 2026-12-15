import { getNativeHost, queryNativeHosts } from '../../__tests__/support/nativeHosts';
import { render, screen } from '@testing-library/react-native';

import { PermissionRequestDetails } from './PermissionRequestDetails';

it('keeps every unknown request field readable in the session', async () => {
  const summary = 'Build investigation. '.repeat(40);
  const input = { summary, changes: [{ path: '/w/file', content: 'last field' }] };
  const view = await render(<PermissionRequestDetails input={input} />);
  expect(screen.getByTestId('permission-request-details')).toBeTruthy();
  // Whole, never shortened: the operator approves what they can read.
  expect(screen.getByText(summary).props.numberOfLines).toBeUndefined();
  expect(screen.getByText('Changes')).toBeTruthy();
  expect(screen.getByText('1.')).toBeTruthy();
  expect(screen.getByText('/w/file')).toBeTruthy();
  expect(screen.getByText('last field')).toBeTruthy();
  expect(getNativeHost(view, 'RCTScrollView').props.nestedScrollEnabled).toBe(true);
});

it('shows no JSON syntax for any field', async () => {
  await render(
    <PermissionRequestDetails input={{ sendEmail: true, recipients: ['a@example.com'] }} />,
  );
  expect(screen.getByText('Send email')).toBeTruthy();
  expect(screen.getByText('Yes')).toBeTruthy();
  expect(screen.queryByText(/[{}"[\]]/)).toBeNull();
});

it('renders malformed values without losing the approval card', async () => {
  await render(<PermissionRequestDetails input={{ summary: 'a‮b', size: 1n }} />);
  expect(screen.getByText('a<U+202E>b')).toBeTruthy();
  expect(screen.getByText('1')).toBeTruthy();
});

it('leaves scrolling to a pinned card that already scrolls its body', async () => {
  const view = await render(<PermissionRequestDetails input={{ summary: 'x' }} inline />);
  expect(screen.getByTestId('permission-request-details')).toBeTruthy();
  expect(queryNativeHosts(view, 'RCTScrollView')).toHaveLength(0);
});
