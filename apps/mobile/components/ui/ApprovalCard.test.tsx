import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';

import { ACCESS_LABELS, ApprovalCard } from './index';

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

describe('access decisions', () => {
  const card = (access: Parameters<typeof ApprovalCard>[0]['access']) => (
    <ApprovalCard leading={leading} title="Share secrets?" access={access} />
  );

  it('offers the same three answers in the same order on every access card', async () => {
    const onDecide = jest.fn();
    await render(card({ onDecide, widerHint: 'Covers this host and port until the session ends' }));
    const labels = screen.getAllByRole('button').map((button) => button.props.accessibilityLabel);
    // A card that slipped "Always allow" or its own wording back in would change this list.
    expect(labels).toEqual([ACCESS_LABELS.deny, ACCESS_LABELS.once, ACCESS_LABELS.session]);
    expect(
      screen.getByRole('button', { name: ACCESS_LABELS.session }).props.accessibilityHint,
    ).toBe('Covers this host and port until the session ends');
    await fireEvent.press(screen.getByRole('button', { name: ACCESS_LABELS.session }));
    expect(onDecide).toHaveBeenCalledWith('session');
  });

  it('sends one answer per decision, and frees the buttons once a sent one fails', async () => {
    const onDecide = jest.fn();
    const { rerender } = await render(card({ onDecide }));
    // Without the guard a second tap would widen a once into a session grant, also
    // after a re-render that does not yet mark the first answer as pending.
    await fireEvent.press(screen.getByRole('button', { name: ACCESS_LABELS.once }));
    await rerender(card({ onDecide }));
    await fireEvent.press(screen.getByRole('button', { name: ACCESS_LABELS.session }));
    expect(onDecide.mock.calls).toEqual([['once']]);
    await rerender(card({ onDecide, pending: 'once' }));
    await rerender(card({ onDecide }));
    await fireEvent.press(screen.getByRole('button', { name: ACCESS_LABELS.session }));
    expect(onDecide.mock.calls).toEqual([['once'], ['session']]);
  });

  // An answer the parent drops never becomes pending. Without the release the buttons
  // look enabled but ignore every further tap until the card is remounted.
  it('frees the buttons when the parent never starts sending the answer', async () => {
    jest.useFakeTimers();
    try {
      const onDecide = jest.fn();
      await render(card({ onDecide }));
      await fireEvent.press(screen.getByRole('button', { name: ACCESS_LABELS.once }));
      await act(async () => jest.advanceTimersByTime(1_000));
      await fireEvent.press(screen.getByRole('button', { name: ACCESS_LABELS.once }));
      expect(onDecide.mock.calls).toEqual([['once'], ['once']]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('locks every answer while one is sent and when no decision is possible', async () => {
    const onDecide = jest.fn();
    const { rerender } = await render(card({ onDecide, pending: 'deny' }));
    for (const label of [ACCESS_LABELS.once, ACCESS_LABELS.session]) {
      expect(screen.getByRole('button', { name: label }).props.accessibilityState.disabled).toBe(
        true,
      );
    }
    await rerender(card({ onDecide, disabled: true }));
    for (const label of [ACCESS_LABELS.deny, ACCESS_LABELS.once, ACCESS_LABELS.session]) {
      await fireEvent.press(screen.getByRole('button', { name: label }));
    }
    expect(onDecide).not.toHaveBeenCalled();
  });

  it('offers the project instead of the session for access that only exists project-wide', async () => {
    const onDecide = jest.fn();
    await render(card({ onDecide, wider: 'project', widerHint: 'Permanent rule' }));
    const labels = screen.getAllByRole('button').map((button) => button.props.accessibilityLabel);
    expect(labels).toEqual([ACCESS_LABELS.deny, ACCESS_LABELS.once, ACCESS_LABELS.project]);
    expect(
      screen.getByRole('button', { name: ACCESS_LABELS.project }).props.accessibilityHint,
    ).toBe('Permanent rule');
    await fireEvent.press(screen.getByRole('button', { name: ACCESS_LABELS.project }));
    // The first answer locks the bar, so a later tap cannot send a second one.
    await fireEvent.press(screen.getByRole('button', { name: ACCESS_LABELS.once }));
    expect(onDecide.mock.calls).toEqual([['project']]);
  });
});
