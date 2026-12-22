jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('../../lib/verityConversation', () => ({
  useVerity: jest.fn(),
  sendToVerity: jest.fn(async () => undefined),
  answerVerity: jest.fn(async () => undefined),
  retryOutgoing: jest.fn(),
  discardOutgoing: jest.fn(),
  dismissVerityNotice: jest.fn(),
  decideVerityApproval: jest.fn(async () => undefined),
  readVerityApprovalInput: jest.fn(async () => {
    throw new Error('Offline');
  }),
}));
jest.mock('../../hooks/useVoiceInput', () => ({
  useVoiceInput: () => ({
    state: 'idle',
    error: undefined,
    toggle: jest.fn(),
    abort: jest.fn(),
    onComposerEdit: jest.fn(),
  }),
}));

import { act, fireEvent, render } from '@testing-library/react-native';
import type { AssistantConversation, AssistantConversationItem } from '@verity/mobile';
import { router } from 'expo-router';

import {
  decideVerityApproval,
  readVerityApprovalInput,
  useVerity,
} from '../../lib/verityConversation';
import { VerityPanel } from '../VerityPanel';

type Assignment = Extract<AssistantConversationItem, { kind: 'assignment' }>;

const BRIEFING = 'Look up #2965.\nRelabel it if it is marked breaking.\nDo not merge.';
const input = {
  target: { newSession: { project: 'heey-global/verity' } },
  title: '#2965 must not be a breaking change',
  briefing: BRIEFING,
};
const card = (extra: Partial<Assignment> = {}): Assignment => ({
  kind: 'assignment',
  id: 't-2',
  at: 1,
  title: input.title,
  project: 'heey-global/verity',
  state: 'pending',
  ...extra,
});

async function show(conversation: Partial<AssistantConversation>) {
  jest.mocked(useVerity).mockReturnValue({
    access: 'ready',
    outbox: [],
    notice: null,
    conversation: {
      availability: 'ready',
      sessionId: 'assistant',
      revision: 3,
      state: 'idle',
      items: [],
      question: null,
      approvals: [],
      ...conversation,
    },
  });
  return await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
}

const waiting = async () =>
  await show({
    state: 'needs_you',
    items: [card({ approvalId: 'gw-1' })],
    approvals: [{ id: 'gw-1', tool: 'verity_session_handoff', input }],
  });

beforeEach(() => jest.clearAllMocks());

it('shows a waiting handoff as the approval itself: where it goes, the task, the answers', async () => {
  const screen = await waiting();
  expect(screen.getByTestId('handoff-route').props.accessibilityLabel).toBe(
    'From Verity to heey-global/verity, New session',
  );
  expect(screen.getByText(input.title)).toBeTruthy();
  // One card per approval: the handoff's own card, never a second generic one.
  expect(screen.getAllByTestId('handoff-card')).toHaveLength(1);
  expect(screen.queryByTestId('verity-approval')).toBeNull();
  expect(screen.getByText('Hand over')).toBeTruthy();
  expect(screen.getByText('Decline')).toBeTruthy();
});

it('folds the briefing with its size and opens it in full, verbatim', async () => {
  const screen = await waiting();
  expect(screen.queryByTestId('handoff-briefing-text')).toBeNull();
  await fireEvent.press(screen.getByText('Show briefing'));
  expect(screen.getByText('65 characters · 3 lines')).toBeTruthy();
  expect(screen.getByText('Hide briefing')).toBeTruthy();
  expect(screen.getByTestId('handoff-briefing-text').props.children).toBe(BRIEFING);
});

it('decides on the card without opening the briefing or the session', async () => {
  const screen = await waiting();
  await act(async () => {
    await fireEvent.press(screen.getByText('Hand over'));
  });
  expect(decideVerityApproval).toHaveBeenCalledWith(
    { id: 'gw-1', tool: 'verity_session_handoff', input },
    true,
  );
  await act(async () => {
    await fireEvent.press(screen.getByText('Decline'));
  });
  expect(decideVerityApproval).toHaveBeenLastCalledWith(
    { id: 'gw-1', tool: 'verity_session_handoff', input },
    false,
  );
  expect(router.push).not.toHaveBeenCalled();
});

it('keeps an unreadable handoff in the panel without offering approval', async () => {
  const screen = await show({
    state: 'needs_you',
    items: [card({ approvalId: 'gw-1' })],
    approvals: [{ id: 'gw-1', tool: 'verity_session_handoff' }],
  });
  expect(screen.queryByText('Hand over')).toBeNull();
  expect(await screen.findByText('Retry')).toBeTruthy();
  expect(router.push).not.toHaveBeenCalled();
});

it('fetches the request when retrying an unreadable inline briefing', async () => {
  jest.mocked(readVerityApprovalInput).mockResolvedValueOnce(input);
  const screen = await show({
    items: [card({ approvalId: 'gw-1' })],
    approvals: [{ id: 'gw-1', tool: 'verity_session_handoff', input: { title: input.title } }],
  });
  expect(screen.queryByText('Hand over')).toBeNull();
  await fireEvent.press(screen.getByText('Retry'));
  expect(await screen.findByText('Hand over')).toBeTruthy();
  expect(readVerityApprovalInput).toHaveBeenCalledWith('gw-1');
});

it('shows the same verified destination before and after the handoff', async () => {
  const target = { sessionId: 's-1' };
  const names = {
    project: 'Heey OCR',
    projectRef: 'team/site',
    sessionName: 'Resolve conflict in PR #826',
  };
  const waiting = await show({
    items: [card({ approvalId: 'gw-1', ...names })],
    approvals: [{ id: 'gw-1', tool: 'verity_session_handoff', input: { ...input, target } }],
  });
  const label = 'From Verity to Heey OCR, Resolve conflict in PR #826';
  expect(waiting.getByTestId('handoff-route').props.accessibilityLabel).toBe(label);
  expect(waiting.getByText('team/site')).toBeTruthy();
  expect(waiting.queryByText(/s-1/)).toBeNull();
  await waiting.unmount();

  const sent = await show({ items: [card({ state: 'sent', sessionId: 's-1', ...names })] });
  expect(sent.getByTestId('handoff-route').props.accessibilityLabel).toBe(label);
  expect(sent.getByText('The session is working')).toBeTruthy();
  expect(sent.getByText('Open session')).toBeTruthy();
});

it('keeps the card after the decision: handed over, then the result, or not handed over', async () => {
  const screen = await show({
    items: [
      card({ id: 'a', state: 'sent', sessionId: 's-1' }),
      card({
        id: 'b',
        state: 'sent',
        sessionId: 's-2',
        result: { delivered: true, summary: 'Retitled to feat:.', at: 2 },
      }),
      card({ id: 'c', state: 'failed', declined: true }),
      card({ id: 'd', state: 'failed' }),
    ],
  });
  expect(screen.getAllByTestId('handoff-route')).toHaveLength(4);
  expect(screen.getByText('The session is working')).toBeTruthy();
  expect(screen.getByText('Done')).toBeTruthy();
  expect(screen.getByText("You didn't hand it over · nothing was sent")).toBeTruthy();
  expect(screen.getByText('Could not hand it over')).toBeTruthy();
  expect(screen.queryByText('Hand over')).toBeNull();
  await fireEvent.press(screen.getAllByText('Open session')[0]!);
  expect(router.push).toHaveBeenCalledWith('/session/s-1');
});

it('decides another approval inline when its summary carries the whole request', async () => {
  const screen = await show({
    state: 'needs_you',
    approvals: [{ id: 'p-1', tool: 'WebFetch', input: { url: 'https://api.exa.ai' } }],
  });
  expect(screen.getByText('https://api.exa.ai')).toBeTruthy();
  await act(async () => {
    await fireEvent.press(screen.getByText('Allow'));
  });
  expect(decideVerityApproval).toHaveBeenCalledWith(
    { id: 'p-1', tool: 'WebFetch', input: { url: 'https://api.exa.ai' } },
    true,
  );
});

it('keeps the installation-specific decision intact inside the panel', async () => {
  const screen = await show({
    state: 'needs_you',
    approvals: [
      {
        id: 'p-2',
        tool: 'verity_package_install',
        input: { manager: 'npm', command: 'npm ci', supported: true },
      },
    ],
  });
  expect(screen.getByTestId('verity-approval')).toBeTruthy();
  expect(screen.queryByText('Allow once')).toBeNull();
  await fireEvent.press(screen.getByText('No delay'));
  expect(decideVerityApproval).toHaveBeenCalledWith(expect.objectContaining({ id: 'p-2' }), {
    behavior: 'allow',
    updatedInput: { action: 'skip' },
  });
  expect(router.push).not.toHaveBeenCalled();
});

// Older servers can associate a request with a card belonging to a different project.
it('blocks handoff when the destination session cannot be named', async () => {
  const bare = { target: { sessionId: 's-9' }, title: input.title, briefing: BRIEFING };
  const screen = await show({
    state: 'needs_you',
    items: [card({ approvalId: 'gw-1', project: 'acme/elsewhere' })],
    approvals: [{ id: 'gw-1', tool: 'verity_session_handoff', input: bare }],
  });
  expect(screen.getByTestId('handoff-route').props.accessibilityLabel).toBe(
    'From Verity to Project, Session name unavailable',
  );
  expect(screen.queryByText(/elsewhere|s-9/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Hand over' })).toBeDisabled();
});

it.each(['New session', 'Its one open session'])(
  'identifies an existing session titled %s',
  async (sessionName) => {
    const screen = await show({
      items: [card({ project: 'Heey OCR', sessionId: 's-1', sessionName, state: 'sent' })],
    });
    expect(screen.getByText('Existing session')).toBeTruthy();
    expect(screen.getByText(sessionName)).toBeTruthy();
  },
);

it('blocks handoff when multiple sessions share the displayed title', async () => {
  const screen = await show({
    items: [
      card({
        approvalId: 'gw-1',
        project: 'Heey OCR',
        sessionName: 'Release',
        sessionNameAmbiguous: true,
      }),
    ],
    approvals: [
      {
        id: 'gw-1',
        tool: 'verity_session_handoff',
        input: { ...input, target: { sessionId: 's-1' } },
      },
    ],
  });
  expect(screen.getByText('Multiple sessions match this destination.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Hand over' })).toBeDisabled();
});

it('accepts a display name only for the project reference in the approval', async () => {
  const screen = await show({
    state: 'needs_you',
    items: [
      card({ approvalId: 'gw-1', project: 'Verity', projectRef: 'heey-global/verity' }),
      card({ id: 'other', approvalId: 'gw-2', project: 'Unrelated', projectRef: 'acme/elsewhere' }),
    ],
    approvals: ['gw-1', 'gw-2'].map((id) => ({ id, tool: 'verity_session_handoff', input })),
  });
  const labels = screen
    .getAllByTestId('handoff-route')
    .map((route) => route.props.accessibilityLabel);
  expect(screen.getAllByText('heey-global/verity')).toHaveLength(2);
  expect(labels).toEqual([
    'From Verity to Verity, New session',
    'From Verity to heey-global/verity, New session',
  ]);
});

it('offers neither answers nor a way to the session when there is no session', async () => {
  const screen = await show({
    sessionId: null,
    state: 'needs_you',
    approvals: [
      { id: 'p-1', tool: 'verity_gmail' },
      { id: 'p-2', tool: 'WebFetch', input: { url: 'https://api.exa.ai' } },
    ],
  });
  expect(screen.queryByText('Review in session')).toBeNull();
  expect(screen.queryByText('Allow')).toBeNull();
});

it('sends one decision for a double tap', async () => {
  let finish: () => void = () => undefined;
  jest
    .mocked(decideVerityApproval)
    .mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)));
  const screen = await waiting();
  const button = screen.getByText('Hand over');
  await act(async () => {
    await fireEvent.press(button);
    await fireEvent.press(button);
  });
  await act(async () => finish());
  expect(decideVerityApproval).toHaveBeenCalledTimes(1);
});
