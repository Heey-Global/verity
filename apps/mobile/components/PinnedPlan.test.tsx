import { getNativeHost } from '../__tests__/support/nativeHosts';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { AccessibilityInfo, Dimensions, StyleSheet, Text } from 'react-native';
import type { TestInstance } from 'test-renderer';
import { PINNED_PLAN_MAX_HEIGHT_SHARE, PinnedPlan } from './PinnedPlan';

const markdown =
  '# Separate gestures\n\n## Goal\nStop accidental drags.\n\n## Steps\n1. **Require long press** — Update SessionList.tsx.\n2. **Add haptics** — Signal drag start.';
const props = {
  markdown,
  revision: 1,
  sendNonce: 0,
  renderMarkdown: (text: string) => <Text>{text}</Text>,
  updated: false,
  deciding: false,
  disabled: false,
  error: undefined,
  onDismiss: jest.fn(),
  onImplement: jest.fn(),
  onAnswerDecision: jest.fn(),
};

beforeEach(() => jest.clearAllMocks());

it('shows planned mockup screens before the implementation is approved', async () => {
  await render(
    <PinnedPlan
      {...props}
      markdown={`${markdown}\n\n## Mockups\n- Home review entry\n- Full-screen review`}
    />,
  );
  expect(screen.getByText('Mockups')).toBeOnTheScreen();
  expect(screen.getByText('Home review entry')).toBeOnTheScreen();
  expect(screen.getByText('Full-screen review')).toBeOnTheScreen();
});

it('presents concise bullet titles with descriptions reserved for details', async () => {
  await render(<PinnedPlan {...props} />);
  expect(screen.getByText('Separate gestures')).toBeOnTheScreen();
  expect(screen.queryByText('Stop accidental drags.')).toBeNull();
  expect(screen.getByText('Plan · 2 steps')).toBeOnTheScreen();
  expect(screen.getByText('Require long press')).toBeOnTheScreen();
  expect(screen.queryByText('Update SessionList.tsx.')).toBeNull();
  // Numbered, so a step can be named in the chat ("change step 2").
  expect(screen.getByText('1.')).toBeOnTheScreen();
  expect(screen.getByText('2.')).toBeOnTheScreen();
  expect(screen.getAllByRole('button')).toHaveLength(4);
  await fireEvent.press(screen.getByLabelText('Implement plan'));
  expect(props.onImplement).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByLabelText('Cancel plan'));
  expect(props.onDismiss).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Updated')).toBeNull();
});

it('replaces the proposal with its revision and blocks double decisions while saving', async () => {
  const view = await render(<PinnedPlan {...props} />);
  await view.rerender(
    <PinnedPlan
      {...props}
      markdown={markdown.replace('Add haptics', 'Keep haptics')}
      updated
      deciding
      error="Please retry"
    />,
  );
  expect(screen.getByText('Updated')).toBeOnTheScreen();
  expect(screen.queryByText('Add haptics')).toBeNull();
  expect(screen.getByText('Keep haptics')).toBeOnTheScreen();
  expect(screen.getByText('Please retry')).toBeOnTheScreen();
  expect(screen.getByLabelText('Implement plan')).toBeDisabled();
  expect(screen.getByLabelText('Cancel plan')).toBeDisabled();
  await fireEvent.press(screen.getByLabelText('Implement plan'));
  expect(props.onImplement).not.toHaveBeenCalled();
});

it('keeps the complete approved text visible when a proposal contains other sections', async () => {
  const fullPlan = `${markdown}\n\n## Risks\nPreserve navigation and do not change the public API.`;
  await render(<PinnedPlan {...props} markdown={fullPlan} />);
  await fireEvent.press(screen.getByLabelText('Show full plan'));
  expect(screen.getByText(fullPlan)).toBeOnTheScreen();
  expect(screen.getAllByRole('button')).toHaveLength(4);
});

it('collapses on sending and reopens a new revision, including identical text', async () => {
  const view = await render(<PinnedPlan {...props} />);
  expect(screen.getByText('Separate gestures')).toBeOnTheScreen();
  await fireEvent.press(screen.getByLabelText('Show full plan'));
  await view.rerender(<PinnedPlan {...props} sendNonce={1} />);
  expect(screen.queryByText(markdown)).toBeNull();
  // Collapsed, the card is one line: the title stays, the steps go.
  expect(screen.getByText('Separate gestures')).toBeOnTheScreen();
  expect(screen.queryByText('Require long press')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Expand plan'));
  expect(screen.getByText('Require long press')).toBeOnTheScreen();
  await fireEvent.press(screen.getByLabelText('Collapse plan'));
  await view.rerender(<PinnedPlan {...props} sendNonce={1} revision={2} updated />);
  expect(screen.getByText('Separate gestures')).toBeOnTheScreen();
  expect(screen.getByLabelText('Show full plan')).toBeOnTheScreen();
  expect(props.onDismiss).not.toHaveBeenCalled();
});

const spec = [
  '# Pricing page',
  '## Goal',
  'Pick a plan in two taps.',
  '## Acceptance criteria',
  '- Toggle above the plans',
  '- Recommended plan highlighted',
  '## Open decisions',
  '1. **Show prices incl. VAT?** — Incl. VAT (recommended) | Excl. VAT',
  '## Steps',
  '1. **Page** — build it.',
].join('\n');

const decisions = spec.replace(
  '1. **Show prices incl. VAT?** — Incl. VAT (recommended) | Excl. VAT',
  [
    '1. **Show prices incl. VAT?** — Incl. VAT (recommended) | Excl. VAT',
    '2. **Billing period?** — Monthly | Yearly (recommended)',
    '3. **Free trial?** — 14 days | 30 days',
  ].join('\n'),
);

it('puts the open decision under the title and keeps the steps one tap away', async () => {
  await render(<PinnedPlan {...props} markdown={spec} />);
  expect(screen.getByText('Plan · 1 step · 2 criteria · 1 decision')).toBeOnTheScreen();
  expect(screen.getByText('Show prices incl. VAT?')).toBeOnTheScreen();
  expect(screen.queryByText('Toggle above the plans')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Show plan steps'));
  expect(screen.getByText('Toggle above the plans')).toBeOnTheScreen();
  expect(screen.getByText('Show prices incl. VAT?')).toBeOnTheScreen();
});

it('preselects the recommendation and marks it with a tag, not a suffix', async () => {
  await render(<PinnedPlan {...props} markdown={spec} />);
  // A suffix would end up in the answer text the agent receives.
  expect(screen.queryByText('Incl. VAT · recommended')).toBeNull();
  expect(screen.getByText('Recommended')).toBeOnTheScreen();
  expect(screen.getByRole('radio', { name: 'Incl. VAT, recommended' })).toBeChecked();
  expect(screen.getByRole('radio', { name: 'Excl. VAT' })).not.toBeChecked();
  await fireEvent.press(screen.getByLabelText('Send answers'));
  expect(props.onAnswerDecision).toHaveBeenCalledWith('Show prices incl. VAT? → Incl. VAT');
});

it('shows one decision at a time and sends every answer in a single message', async () => {
  await render(<PinnedPlan {...props} markdown={decisions} />);
  expect(screen.getByText('Decision 1 of 3')).toBeOnTheScreen();
  expect(screen.queryByText('Billing period?')).toBeNull();
  await fireEvent.press(screen.getByRole('radio', { name: 'Excl. VAT' }));
  // Choosing moves on to the next decision.
  expect(screen.getByText('Decision 2 of 3')).toBeOnTheScreen();
  expect(screen.queryByText('Show prices incl. VAT?')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Next decision'));
  expect(screen.getByText('Free trial?')).toBeOnTheScreen();
  // Without a recommendation nothing is chosen, so nothing can be sent yet.
  expect(screen.getByLabelText('Send answers')).toBeDisabled();
  expect(screen.getByText('Choose an answer for each decision to send them.')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('radio', { name: '30 days' }));
  expect(screen.getByText('Send answers (3)')).toBeOnTheScreen();
  await fireEvent.press(screen.getByLabelText('Previous decision'));
  expect(screen.getByRole('radio', { name: 'Yearly, recommended' })).toBeChecked();
  await fireEvent.press(screen.getByLabelText('Send answers'));
  expect(props.onAnswerDecision).toHaveBeenCalledTimes(1);
  expect(props.onAnswerDecision).toHaveBeenCalledWith(
    'Show prices incl. VAT? → Excl. VAT\nBilling period? → Yearly\nFree trial? → 30 days',
  );
});

it('collapses once the answers are sent and reopens for the revised proposal', async () => {
  // Sending answers bypasses the composer, so no sendNonce change collapses it:
  // the full card stayed open over the transcript while the agent worked.
  const view = await render(<PinnedPlan {...props} markdown={spec} />);
  await fireEvent.press(screen.getByLabelText('Send answers'));
  expect(props.onAnswerDecision).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('Show prices incl. VAT?')).toBeNull();
  expect(screen.getByLabelText('Expand plan')).toBeOnTheScreen();
  await view.rerender(<PinnedPlan {...props} markdown={markdown} revision={2} updated />);
  expect(screen.getByLabelText('Collapse plan')).toBeOnTheScreen();
  expect(screen.getByLabelText('Implement plan')).toBeOnTheScreen();
});

it('starts a new revision from its own recommendations, not the earlier selection', async () => {
  const view = await render(<PinnedPlan {...props} markdown={decisions} />);
  await fireEvent.press(screen.getByRole('radio', { name: 'Excl. VAT' }));
  expect(screen.getByText('Decision 2 of 3')).toBeOnTheScreen();
  await view.rerender(<PinnedPlan {...props} markdown={decisions} revision={2} updated />);
  expect(screen.getByText('Decision 1 of 3')).toBeOnTheScreen();
  expect(screen.getByRole('radio', { name: 'Incl. VAT, recommended' })).toBeChecked();
});

it('bounds its height and keeps the actions outside the scrolling content', async () => {
  // An unbounded card pushed Implement and the composer off a phone screen.
  await render(<PinnedPlan {...props} markdown={decisions} />);
  const { height } = Dimensions.get('window');
  const style = StyleSheet.flatten(screen.getByTestId('pinned-plan').props.style);
  expect(style.maxHeight).toBe(Math.round(height * PINNED_PLAN_MAX_HEIGHT_SHARE));
  expect(style.maxHeight).toBeLessThan(height);
  const scroll = within(getNativeHost(screen, 'RCTScrollView'));
  expect(scroll.getByText('Show prices incl. VAT?')).toBeOnTheScreen();
  expect(scroll.queryByLabelText('Send answers')).toBeNull();
  expect(scroll.queryByLabelText('Cancel plan')).toBeNull();
  expect(screen.getByLabelText('Send answers')).toBeOnTheScreen();
});

it('measures its bound against the part of the window the keyboard leaves', async () => {
  // A share of the full window still overflows once the keyboard covers half of it.
  await render(<PinnedPlan {...props} markdown={decisions} keyboardHeight={300} />);
  const { height } = Dimensions.get('window');
  const style = StyleSheet.flatten(screen.getByTestId('pinned-plan').props.style);
  expect(style.maxHeight).toBe(Math.round((height - 300) * PINNED_PLAN_MAX_HEIGHT_SHARE));
  // With the keyboard up, the first tap on an answer must select it.
  expect(getNativeHost(screen, 'RCTScrollView').props.keyboardShouldPersistTaps).toBe('handled');
});

it('opens the collapsed card instead of sending answers out of sight', async () => {
  const view = await render(<PinnedPlan {...props} markdown={decisions} />);
  await view.rerender(<PinnedPlan {...props} markdown={decisions} sendNonce={1} />);
  expect(screen.queryByText('Decision 1 of 3')).toBeNull();
  // A screen reader must not announce a send that does not happen.
  expect(screen.queryByLabelText('Send answers')).toBeNull();
  expect(screen.getByText('Show answers (2)')).toBeOnTheScreen();
  await fireEvent.press(screen.getByLabelText('Show answers'));
  expect(props.onAnswerDecision).not.toHaveBeenCalled();
  expect(screen.getByText('Decision 1 of 3')).toBeOnTheScreen();
});

it('tells which decisions still belong in the chat when others have options', async () => {
  await render(<PinnedPlan {...props} markdown={decisions.replace('— 14 days | 30 days', '')} />);
  expect(screen.getByText('One decision has no options: answer it in the chat.')).toBeOnTheScreen();
});

it('keeps Implement away while a decision is open, and only then', async () => {
  // The server refuses such a plan; an Implement button would only produce an error.
  const view = await render(<PinnedPlan {...props} markdown={spec} />);
  expect(screen.queryByLabelText('Implement plan')).toBeNull();

  await view.rerender(
    <PinnedPlan {...props} markdown={spec.replace(/## Open decisions\n.*\n/, '')} revision={2} />,
  );
  expect(screen.queryByLabelText('Send answers')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Implement plan'));
  expect(props.onImplement).toHaveBeenCalledTimes(1);
});

it('leaves a decision without options to the chat', async () => {
  await render(
    <PinnedPlan {...props} markdown={spec.replace('— Incl. VAT (recommended) | Excl. VAT', '')} />,
  );
  expect(screen.getByText('Answer in the chat.')).toBeOnTheScreen();
  expect(screen.getByLabelText('Send answers')).toBeDisabled();
});

it('marks only answered decisions as done, not ones skipped with Next', async () => {
  // The trial decision has no recommendation, so skipping it leaves it open.
  const skipFirst = decisions.replace(
    /1\. \*\*Show prices.*\n2\. (.*)\n3\. (.*)/,
    '1. **Free trial?** — 14 days | 30 days\n2. $1\n3. **Show prices incl. VAT?** — Incl. VAT (recommended) | Excl. VAT',
  );
  await render(<PinnedPlan {...props} markdown={skipFirst} />);
  expect(screen.getByText('Free trial?')).toBeOnTheScreen();
  await fireEvent.press(screen.getByLabelText('Next decision'));
  await fireEvent.press(screen.getByLabelText('Next decision'));
  expect(screen.getByText('Decision 3 of 3')).toBeOnTheScreen();
  const color = (at: number) =>
    StyleSheet.flatten(
      (screen.getByTestId('decision-progress').children[at] as TestInstance).props.style,
    ).backgroundColor;
  const open = color(0);
  const answered = color(1);
  expect(answered).not.toBe(open);
});

it('stays on the answered decision while a screen reader is running', async () => {
  // Moving on would leave focus on a radio that no longer exists.
  jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValueOnce(true);
  await render(<PinnedPlan {...props} markdown={decisions} />);
  await act(async () => {});
  await fireEvent.press(screen.getByRole('radio', { name: 'Excl. VAT' }));
  expect(screen.getByText('Decision 1 of 3')).toBeOnTheScreen();
  expect(screen.getByRole('radio', { name: 'Excl. VAT' })).toBeChecked();
  await fireEvent.press(screen.getByLabelText('Next decision'));
  expect(screen.getByText('Decision 2 of 3')).toBeOnTheScreen();
});
