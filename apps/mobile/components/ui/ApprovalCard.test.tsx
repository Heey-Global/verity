import { fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { ApprovalCard } from './index';

const leading = { icon: 'tool' as const };

it('keeps the decisions in view while folded, and the main one last', async () => {
  const allow = jest.fn();
  const deny = jest.fn();
  await render(
    <ApprovalCard
      pinned
      leading={leading}
      title="Allow Acme Books · Create Invoice?"
      subtitle="Connector tool · 6 details"
      actions={[
        { label: 'Deny', icon: 'x', onPress: deny },
        { label: 'Allow once', variant: 'primary', onPress: allow },
      ]}
    >
      <Text>Customer</Text>
    </ApprovalCard>,
  );
  expect(screen.queryByText('Approval required')).toBeNull();
  expect(screen.getByText('Customer')).toBeTruthy();
  const labels = screen.getAllByRole('button').map((button) => button.props.accessibilityLabel);
  expect(labels.slice(-2)).toEqual(['Deny', 'Allow once']);

  await fireEvent.press(screen.getByRole('button', { name: 'Collapse request' }));
  expect(screen.queryByText('Customer')).toBeNull();
  expect(screen.getByText('Allow Acme Books · Create Invoice?')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Allow once' }));
  expect(allow).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole('button', { name: 'Expand request' }));
  expect(screen.getByText('Customer')).toBeTruthy();
});

it('hides without deciding, from an X outside the fold toggle', async () => {
  const dismiss = jest.fn();
  await render(
    <ApprovalCard pinned leading={leading} title="Use secret X?" onDismiss={dismiss}>
      <Text>Body</Text>
    </ApprovalCard>,
  );
  await fireEvent.press(
    screen.getByRole('button', { name: 'Hide request. It stays open in the chat.' }),
  );
  expect(dismiss).toHaveBeenCalledTimes(1);
  // Hiding is not folding: the content stays as it was.
  expect(screen.getByText('Body')).toBeTruthy();
});

it('does not fold a copy in the transcript', async () => {
  await render(
    <ApprovalCard
      leading={leading}
      title="Use secret X?"
      status={{ intent: 'ready', label: 'Allowed once' }}
      attention={false}
    >
      <Text>Body</Text>
    </ApprovalCard>,
  );
  expect(screen.queryByRole('button', { name: 'Collapse request' })).toBeNull();
  expect(screen.getByText('Allowed once')).toBeTruthy();
});

it('keeps the footer when folded, so a warning stays next to its button', async () => {
  await render(
    <ApprovalCard
      pinned
      leading={leading}
      title="Run trusted command?"
      expanded={false}
      footer={<Text>Plaintext access</Text>}
      actions={[{ label: 'Deny', onPress: () => undefined }]}
    >
      <Text>Body</Text>
    </ApprovalCard>,
  );
  expect(screen.queryByText('Body')).toBeNull();
  expect(screen.getByText('Plaintext access')).toBeTruthy();
});
