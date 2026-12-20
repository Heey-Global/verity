import { openVerityWith, subscribeVerityPrefill, takeVerityPrefill } from '../lib/verityPrefill';
import { queryNativeHosts } from '../__tests__/support/nativeHosts';
jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('../lib/verityConversation', () => ({
  useVerity: jest.fn(),
  sendToVerity: jest.fn(async () => undefined),
  answerVerity: jest.fn(async () => undefined),
  retryOutgoing: jest.fn(),
  discardOutgoing: jest.fn(),
  dismissVerityNotice: jest.fn(),
  decideVerityApproval: jest.fn(async () => undefined),
  readVerityApprovalInput: jest.fn(),
}));
const mockVoice = {
  state: 'idle',
  error: undefined as string | undefined,
  toggle: jest.fn(),
  abort: jest.fn(),
  onComposerEdit: jest.fn(),
};
jest.mock('../hooks/useVoiceInput', () => ({ useVoiceInput: () => mockVoice }));
jest.mock('../hooks/useAttachmentImageSource', () => ({ useAttachmentImageSource: () => null }));
jest.mock('../hooks/useAttachmentMenuAnchor', () => ({
  useAttachmentMenuAnchor: (_button: unknown, onOpen: (anchor: object) => void) => () =>
    onOpen({ x: 12, y: 700, width: 40, height: 40 }),
}));
// No photo library here, so the menu lists "Take photo" instead of its camera tile.
jest.mock('../lib/recentImages', () => ({
  useRecentImages: () => ({ state: { kind: 'unavailable' }, openSettings: jest.fn() }),
}));
jest.mock('../lib/attachments', () => ({
  ...jest.requireActual('../lib/attachments'),
  pickFiles: jest.fn(),
  pickImagesFromLibrary: jest.fn(),
  captureImage: jest.fn(),
}));

import { act, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import type { AssistantConversationItem } from '@verity/mobile';
import { router } from 'expo-router';

import { pickFiles } from '../lib/attachments';

import {
  answerVerity,
  decideVerityApproval,
  readVerityApprovalInput,
  sendToVerity,
  useVerity,
  type VerityState,
} from '../lib/verityConversation';
import { dayLabel, VerityPanel } from './VerityPanel';

const ready: VerityState = {
  access: 'ready',
  outbox: [],
  notice: null,
  conversation: {
    availability: 'ready',
    sessionId: 'assistant',
    revision: 3,
    state: 'idle',
    items: [
      { kind: 'message', id: 'm-1', at: 1, text: 'Remember the Hansen offer' },
      {
        kind: 'task',
        id: 't-2',
        at: 2,
        title: 'Update Hansen offer',
        projectId: 'site',
        state: 'saved',
      },
    ],
    question: null,
    approvals: [],
  },
};

beforeEach(() => {
  jest.clearAllMocks();
  mockVoice.state = 'idle';
  mockVoice.error = undefined;
  jest.mocked(useVerity).mockReturnValue(ready);
});

it('starts listening when opened from a tap and sends with the project as context', async () => {
  const screen = await render(<VerityPanel mode="voice" projectId="site" onClose={jest.fn()} />);
  expect(mockVoice.toggle).toHaveBeenCalledTimes(1);
  // A task is an outcome Verity reports, and saying so is part of the outcome.
  expect(screen.getByText('Task · no work started')).toBeTruthy();
  expect(screen.getByLabelText('Saved, ready')).toBeTruthy();
  await fireEvent.changeText(screen.getByLabelText('Message to Verity'), 'Is Hansen done?');
  await fireEvent.press(screen.getByLabelText('Send to Verity'));
  expect(sendToVerity).toHaveBeenCalledWith({
    text: 'Is Hansen done?',
    input: 'text',
    projectId: 'site',
  });
});

it('opens for typing without the microphone when held', async () => {
  await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
  expect(mockVoice.toggle).not.toHaveBeenCalled();
});

it('answers her question with the question’s id, so a stale tap is caught', async () => {
  jest.mocked(useVerity).mockReturnValue({
    ...ready,
    conversation: {
      ...ready.conversation!,
      state: 'needs_you',
      question: {
        id: 'q-4',
        question: 'Which client?',
        options: [{ label: 'Hansen' }, { label: 'Müller' }],
        multiSelect: false,
      },
    },
  });
  const screen = await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
  await fireEvent.press(screen.getByText('Müller'));
  expect(answerVerity).toHaveBeenCalledWith('q-4', ['Müller']);
});

it.each([
  ['Hand over', true],
  ['Decline', false],
])('loads a handoff after reopening and handles %s in the panel', async (action, allow) => {
  const briefing = 'Read the full briefing before transferring the task.';
  jest
    .mocked(readVerityApprovalInput)
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValue({
      target: { newSession: { project: 'p1' } },
      title: 'Update the offer',
      briefing,
    });
  jest.mocked(useVerity).mockReturnValue({
    ...ready,
    conversation: {
      ...ready.conversation!,
      state: 'needs_you',
      items: [
        {
          kind: 'assignment',
          id: 'handoff-perm-1',
          at: 1,
          title: 'Update the offer',
          project: 'Hansen',
          state: 'pending',
          approvalId: 'perm-1',
        },
      ],
      approvals: [{ id: 'perm-1', tool: 'verity_session_handoff' }],
    },
  });
  const panel = <VerityPanel mode="text" projectId={null} onClose={jest.fn()} />;
  const first = await render(panel);
  expect(first.queryByText('Hand over')).toBeNull();
  await fireEvent.press(await first.findByText('Retry'));
  await fireEvent.press(await first.findByText('Show briefing'));
  expect(first.getByTestId('handoff-briefing-text')).toHaveTextContent(briefing);
  await first.unmount();
  const screen = await render(panel);
  expect(await screen.findAllByTestId('handoff-card')).toHaveLength(1);
  expect(screen.queryByText(briefing)).toBeNull();
  await fireEvent.press(await screen.findByText(action));
  expect(decideVerityApproval).toHaveBeenCalledWith(
    { id: 'perm-1', tool: 'verity_session_handoff' },
    allow,
  );
  expect(readVerityApprovalInput).toHaveBeenCalledWith('perm-1');
  expect(router.push).not.toHaveBeenCalled();
});

it('says why Verity cannot listen and keeps unsent words with retry and discard', async () => {
  jest.mocked(useVerity).mockReturnValue({
    access: 'ready',
    notice: null,
    conversation: { ...ready.conversation!, availability: 'disabled', sessionId: null, items: [] },
    outbox: [
      {
        kind: 'message',
        requestId: 'r-1',
        scope: 'a',
        createdAt: 1,
        text: 'Call Jonas',
        input: 'voice',
        held: true,
        error: 'Verity is switched off in settings.',
      },
    ],
  });
  const screen = await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
  expect(screen.getByText(/Verity is switched off\. What you say stays here/)).toBeTruthy();
  expect(screen.getByText('Call Jonas')).toBeTruthy();
  expect(screen.getByText('Retry')).toBeTruthy();
  expect(screen.getByText('Discard')).toBeTruthy();
});

it('tells a member who is not an administrator that Verity is not theirs to use', async () => {
  jest.mocked(useVerity).mockReturnValue({ ...ready, access: 'denied', conversation: null });
  const screen = await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
  expect(screen.getByText(/available to administrators/)).toBeTruthy();
});

it('stops dictation on send and sends once the final words are in', async () => {
  const screen = await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
  mockVoice.state = 'recording';
  await fireEvent.changeText(screen.getByLabelText('Message to Verity'), 'Call Hansen');
  await fireEvent.press(screen.getByLabelText('Send to Verity'));
  expect(mockVoice.toggle).toHaveBeenCalledTimes(1);
  expect(mockVoice.abort).not.toHaveBeenCalled();
  expect(sendToVerity).not.toHaveBeenCalled();
  // The recognizer delivered its final result and stopped.
  await fireEvent.changeText(screen.getByLabelText('Message to Verity'), 'Call Hansen tomorrow');
  mockVoice.state = 'idle';
  await screen.rerender(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
  expect(sendToVerity).toHaveBeenCalledWith(
    expect.objectContaining({ text: 'Call Hansen tomorrow' }),
  );
});

it('keeps the words instead of sending when dictation failed', async () => {
  const screen = await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
  mockVoice.state = 'recording';
  await fireEvent.changeText(screen.getByLabelText('Message to Verity'), 'Call Han');
  await fireEvent.press(screen.getByLabelText('Send to Verity'));
  mockVoice.state = 'idle';
  mockVoice.error = 'Speech recognition stopped.';
  await screen.rerender(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
  expect(sendToVerity).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue('Call Han')).toBeTruthy();
});

// The panel looked unlike Verity anywhere else: a bare title, "Listening" twice,
// unmarked answers and a composer of its own (docs/design-system.md § 5.8).
it('wears Verity’s identity, says listening once and marks her answers', async () => {
  mockVoice.state = 'recording';
  jest.mocked(useVerity).mockReturnValue({
    ...ready,
    conversation: {
      ...ready.conversation!,
      items: [
        ...ready.conversation!.items,
        { kind: 'reply', id: 'r-3', at: 3, text: 'Saved it for the Hansen project.' },
      ],
    },
  });
  const onClose = jest.fn();
  const screen = await render(<VerityPanel mode="voice" projectId="site" onClose={onClose} />);
  expect(screen.getAllByTestId('verity-mark').length).toBeGreaterThanOrEqual(2);
  expect(screen.queryByText('Listening')).toBeNull();
  expect(screen.getByLabelText('Message to Verity').props.placeholder).toBe('Listening…');
  expect(screen.getByRole('button', { name: 'Stop dictation' })).toBeTruthy();
  expect(screen.getByTestId('verity-reply')).toHaveTextContent('Saved it for the Hansen project.');
  expect(screen.queryByLabelText('Open full conversation')).toBeNull();
});

describe('meetings Verity prepares', () => {
  const prepared = {
    kind: 'meeting' as const,
    id: 't-5',
    at: Date.now(),
    action: 'prepare' as const,
    mode: 'online' as const,
    eventKey: 'ev-1',
    title: 'Hansen call',
  };
  const withItems = (...items: AssistantConversationItem[]): VerityState => ({
    ...ready,
    conversation: {
      ...ready.conversation!,
      revision: 9,
      items: [...ready.conversation!.items, ...items],
    },
  });

  it('opens the filled-in start screen once, when it is readied while the panel is open', async () => {
    const onClose = jest.fn();
    jest.mocked(useVerity).mockReturnValue(withItems({ ...prepared, state: 'pending' }));
    const screen = await render(<VerityPanel mode="text" projectId={null} onClose={onClose} />);
    expect(router.push).not.toHaveBeenCalled();
    jest.mocked(useVerity).mockReturnValue(withItems({ ...prepared, state: 'ready' }));
    await screen.rerender(<VerityPanel mode="text" projectId={null} onClose={onClose} />);
    await screen.rerender(<VerityPanel mode="text" projectId={null} onClose={onClose} />);
    expect(router.push).toHaveBeenCalledTimes(1);
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/meeting/[sessionId]',
      params: {
        sessionId: 'assistant',
        prepare: '1',
        request: expect.any(String),
        source: 'online',
        eventKey: 'ev-1',
      },
    });
    expect(onClose).toHaveBeenCalled();
  });

  it('does not pull the user into a meeting a turn they left was still readying', async () => {
    jest
      .mocked(useVerity)
      .mockReturnValue(withItems({ ...prepared, at: Date.now() - 10 * 60_000, state: 'pending' }));
    const screen = await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
    jest
      .mocked(useVerity)
      .mockReturnValue(withItems({ ...prepared, at: Date.now() - 10 * 60_000, state: 'ready' }));
    await screen.rerender(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
    expect(router.push).not.toHaveBeenCalled();
  });

  it('does not open a meeting readied long ago that a refresh brings in', async () => {
    const screen = await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
    jest
      .mocked(useVerity)
      .mockReturnValue(withItems({ ...prepared, at: Date.now() - 10 * 60_000, state: 'ready' }));
    await screen.rerender(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
    expect(router.push).not.toHaveBeenCalled();
  });

  // Reopening the panel later must not throw the user into an old meeting.
  it('leaves meetings that were there before the panel opened to a tap', async () => {
    jest
      .mocked(useVerity)
      .mockReturnValue(
        withItems({ ...prepared, mode: 'in_person', eventKey: null, state: 'ready' }),
      );
    const screen = await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
    await screen.rerender(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
    expect(router.push).not.toHaveBeenCalled();
    expect(screen.getByText('Ready to start · in person')).toBeTruthy();
    await fireEvent.press(screen.getByText('Open start screen'));
    expect(router.push).toHaveBeenCalledWith({
      pathname: '/meeting/[sessionId]',
      params: {
        sessionId: 'assistant',
        prepare: '1',
        request: expect.any(String),
        source: 'presence',
      },
    });
  });

  it('opens the running meeting Verity joined, and the start screen when she could not', async () => {
    jest
      .mocked(useVerity)
      .mockReturnValue(
        withItems(
          { ...prepared, id: 't-6', action: 'join', state: 'ready' },
          { ...prepared, id: 't-7', action: 'join', state: 'failed' },
        ),
      );
    const screen = await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
    await fireEvent.press(screen.getByText('Open meeting'));
    expect(router.push).toHaveBeenLastCalledWith({
      pathname: '/meeting/[sessionId]',
      params: { sessionId: 'assistant' },
    });
    expect(screen.getByText('Verity could not join')).toBeTruthy();
    await fireEvent.press(screen.getByText('Open start screen'));
    expect(router.push).toHaveBeenLastCalledWith({
      pathname: '/meeting/[sessionId]',
      params: {
        sessionId: 'assistant',
        prepare: '1',
        request: expect.any(String),
        source: 'online',
        eventKey: 'ev-1',
      },
    });
  });
});

it('renders her replies as the session chat does, not as raw Markdown', async () => {
  jest.mocked(useVerity).mockReturnValue({
    ...ready,
    conversation: {
      ...ready.conversation!,
      items: [
        {
          kind: 'reply',
          id: 'r-1',
          at: 1,
          text: 'Two meetings:\n\n- **Wed, 11.11.:** Deep OCR\n- **Fri, 13.11.:** Swimshorts',
        },
      ],
    },
  });
  const screen = await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
  const reply = screen.getByTestId('verity-reply');
  // A plain Text showed the markers; the reply must read as a list with bold dates.
  expect(reply).not.toHaveTextContent(/\*\*/);
  // Each line is its own text: none may still start with the list marker.
  expect(within(reply).queryAllByText(/^\s*- /)).toHaveLength(0);
  expect(screen.getAllByText('•')).toHaveLength(2);
  expect(screen.getByText('Wed, 11.11.:')).toBeTruthy();
});

// A cited page is model output: it opens only as a row that names it, and the raw
// link list must not be shown a second time in the text above it.
it('moves cited project knowledge out of the reply into rows that open the page', async () => {
  const onClose = jest.fn();
  jest.mocked(useVerity).mockReturnValue({
    ...ready,
    conversation: {
      ...ready.conversation!,
      items: [
        {
          kind: 'reply',
          id: 'r-1',
          at: 1,
          text: 'Devices pair with an installation key.\n\nSources: [Pairing](verity://knowledge/p1/insights/pairing.md)',
        },
      ],
    },
  });
  const screen = await render(<VerityPanel mode="text" projectId={null} onClose={onClose} />);
  expect(screen.queryByText(/Sources:/)).toBeNull();
  await fireEvent.press(screen.getByLabelText('Open source Pairing'));
  expect(onClose).toHaveBeenCalled();
  expect(router.push).toHaveBeenCalledWith({
    pathname: '/project/[id]/knowledge',
    params: { id: 'p1', file: 'insights/pairing.md' },
  });
});

it('shows the whole conversation, with a heading where a new day starts', async () => {
  const now = new Date(2026, 10, 8, 12).getTime();
  const yesterday = new Date(2026, 10, 7, 9).getTime();
  const items: AssistantConversationItem[] = Array.from({ length: 12 }, (_, index) => ({
    kind: 'message',
    id: `m-${String(index)}`,
    at: index < 6 ? yesterday + index : now + index,
    text: `Message ${String(index)}`,
  }));
  const clock = jest.spyOn(Date, 'now').mockReturnValue(now + 100);
  try {
    jest.mocked(useVerity).mockReturnValue({
      ...ready,
      conversation: { ...ready.conversation!, items },
    });
    const screen = await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
    // The panel used to cut the conversation to its last eight entries.
    expect(screen.getByText('Message 0')).toBeTruthy();
    expect(screen.getByText('Message 11')).toBeTruthy();
    expect(screen.getAllByText('Yesterday')).toHaveLength(1);
    expect(screen.getAllByText('Today')).toHaveLength(1);
  } finally {
    clock.mockRestore();
  }
});

it('labels a day once, by name for today and yesterday', () => {
  const now = new Date(2026, 10, 8, 12).getTime();
  const morning = new Date(2026, 10, 8, 8).getTime();
  const yesterday = new Date(2026, 10, 7, 23).getTime();
  const older = new Date(2026, 10, 2, 10).getTime();
  expect(dayLabel(morning, undefined, now)).toBe('Today');
  expect(dayLabel(now, morning, now)).toBeNull();
  expect(dayLabel(morning, yesterday, now)).toBe('Today');
  expect(dayLabel(yesterday, older, now)).toBe('Yesterday');
  expect(dayLabel(older, undefined, now)).not.toMatch(/Today|Yesterday/);
});

it('marks a waiting question as a normal next step, not as a problem', async () => {
  jest.mocked(useVerity).mockReturnValue({
    ...ready,
    conversation: { ...ready.conversation!, state: 'needs_you' },
  });
  const screen = await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
  expect(screen.getByLabelText('Needs you, waiting for you')).toBeTruthy();
});

it('shows a handoff’s published result on its card: Done, or Open with the blocker', async () => {
  const card = (
    id: string,
    result: Extract<AssistantConversationItem, { kind: 'assignment' }>['result'],
  ) =>
    ({
      kind: 'assignment',
      id,
      at: 1,
      title: `Backup check ${id}`,
      project: 'heey-global/deep-ocr',
      state: 'sent',
      sessionId: 't1',
      result,
    }) as const;
  jest.mocked(useVerity).mockReturnValue({
    ...ready,
    conversation: {
      ...ready.conversation!,
      items: [
        card('a', undefined),
        card('b', { delivered: true, summary: 'Documents are excluded.', at: 2 }),
        card('c', {
          delivered: false,
          summary: 'Prepared, not deployed.',
          blocker: 'Needs your approval.',
          at: 3,
        }),
      ],
    },
  });
  const screen = await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
  // Without a result the card keeps saying where the work went.
  expect(screen.getByText('The session is working')).toBeTruthy();
  expect(screen.getByText('Done')).toBeTruthy();
  expect(screen.getByText('Open')).toBeTruthy();
  expect(screen.getAllByTestId('handoff-result').map((node) => node.props.children)).toEqual([
    'Documents are excluded.',
    'Prepared, not deployed.',
  ]);
  expect(screen.getByText('Blocker: Needs your approval.')).toBeTruthy();
});

it('opens the target session from the completed handoff', async () => {
  const handedOff = new Date(2026, 10, 20, 9).getTime();
  const answered = new Date(2026, 10, 21, 14, 32).getTime();
  jest.mocked(useVerity).mockReturnValue({
    ...ready,
    conversation: {
      ...ready.conversation!,
      items: [
        {
          kind: 'assignment',
          id: 'a',
          at: handedOff,
          title: 'Backup check',
          project: 'heey-global/deep-ocr',
          state: 'sent',
          sessionId: 't1',
          result: { delivered: true, summary: 'Excluded.', at: answered },
        },
      ],
    },
  });
  const screen = await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
  await fireEvent.press(screen.getByText('Open session'));
  expect(router.push).toHaveBeenCalledWith('/session/t1');
});

it('uses the session composer without an engine chip, its plus adding photos and files', async () => {
  const lease = {
    kind: 'file',
    mediaType: 'application/pdf',
    fileName: 'Lease.pdf',
    data: 'JVBERi0=',
  } as const;
  jest.mocked(pickFiles).mockResolvedValue([lease]);
  const screen = await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
  expect(screen.queryByText(/sonnet|opus|codex/i)).toBeNull();
  // The unsent draft outlives the panel, so an earlier test's text may still be there.
  await fireEvent.changeText(screen.getByLabelText('Message to Verity'), '');
  expect(
    screen.getByRole('button', { name: 'Send to Verity' }).props.accessibilityState,
  ).toMatchObject({ disabled: true });

  await fireEvent.press(screen.getByRole('button', { name: 'Add content or connect a service' }));
  // The session chat's sources; meetings and connectors belong to a session.
  for (const label of ['Take photo', 'Choose photo', 'Choose file'])
    expect(screen.getByRole('button', { name: label })).toBeTruthy();
  expect(screen.queryByText('Live Meeting')).toBeNull();
  expect(screen.queryByText('Transcribe audio file')).toBeNull();
  expect(screen.queryByText('Connectors')).toBeNull();

  // iOS calls onDismiss after the menu host is removed, which Jest does not simulate.
  const dismiss = queryNativeHosts(screen, 'Modal').find((modal) => modal.props.onDismiss)?.props
    .onDismiss;
  expect(dismiss).toEqual(expect.any(Function));
  await fireEvent.press(screen.getByRole('button', { name: 'Choose file' }));
  await act(() => dismiss());
  await waitFor(() => expect(screen.getByLabelText('File Lease.pdf')).toBeTruthy());

  // A file needs no caption.
  await fireEvent.press(screen.getByRole('button', { name: 'Send to Verity' }));
  await waitFor(() =>
    expect(sendToVerity).toHaveBeenCalledWith({
      text: '',
      input: 'text',
      projectId: null,
      attachments: [lease],
    }),
  );
  expect(screen.queryByLabelText('File Lease.pdf')).toBeNull();
});

it('shows what was attached to a message, as a session chat does', async () => {
  jest.mocked(useVerity).mockReturnValue({
    ...ready,
    conversation: {
      ...ready.conversation!,
      items: [
        {
          kind: 'message',
          id: 'm-1',
          at: 1,
          text: 'Compare these',
          attachments: [
            { kind: 'image', mediaType: 'image/png', id: 'a'.repeat(64) },
            {
              kind: 'file',
              mediaType: 'application/pdf',
              fileName: 'Lease.pdf',
              id: 'b'.repeat(64),
            },
          ],
        },
      ],
    },
  });
  const screen = await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
  expect(screen.getByText('Compare these')).toBeTruthy();
  expect(screen.getByLabelText('View attached image 1 full screen')).toBeTruthy();
  expect(screen.getByLabelText('File Lease.pdf')).toBeTruthy();
});

// "Discuss with Verity" on the support report: the panel opens with the report
// in the composer, and nothing is sent until the person taps send.
it('opens with a prefilled message and attachment that only leave on send', async () => {
  const attachment = {
    kind: 'file' as const,
    mediaType: 'application/json',
    fileName: 'verity-support-report.json',
    data: 'e30=',
  };
  // The bubble is what opens the panel; without it nothing could show the prefill.
  const detach = subscribeVerityPrefill(() => undefined);
  expect(openVerityWith({ text: 'Please look at this report.', attachments: [attachment] })).toBe(
    true,
  );
  const screen = await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
  detach();
  expect(screen.getByLabelText('Message to Verity').props.value).toBe(
    'Please look at this report.',
  );
  expect(sendToVerity).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByLabelText('Send to Verity'));
  expect(sendToVerity).toHaveBeenCalledWith(
    expect.objectContaining({ text: 'Please look at this report.', attachments: [attachment] }),
  );
  // Taken once: the next opening starts empty.
  expect(takeVerityPrefill()).toBeNull();
});

it('takes a prefill that arrives while the panel is already open', async () => {
  const screen = await render(<VerityPanel mode="text" projectId={null} onClose={jest.fn()} />);
  await act(async () => {
    openVerityWith({ text: 'Late report.', attachments: [] });
  });
  expect(screen.getByLabelText('Message to Verity').props.value).toBe('Late report.');
  expect(takeVerityPrefill()).toBeNull();
});

it('drops a prefill when nothing can show the panel', () => {
  // Kept, it would surface later in an unrelated conversation.
  expect(openVerityWith({ text: 'Nobody listens.', attachments: [] })).toBe(false);
  expect(takeVerityPrefill()).toBeNull();
});
