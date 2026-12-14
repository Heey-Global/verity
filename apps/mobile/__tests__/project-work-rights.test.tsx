jest.mock('../components/ui/SwipeActions', () => {
  const actual = jest.requireActual<typeof import('../components/ui/SwipeActions')>(
    '../components/ui/SwipeActions',
  );
  const { View } = require('react-native');
  return {
    ...actual,
    SwipeActionButton: (props: Parameters<typeof actual.SwipeActionButton>[0]) => (
      <View testID="swipe-action-props" buttonProps={props}>
        <actual.SwipeActionButton {...props} />
      </View>
    ),
  };
});
// The project page's session list (components/project/ProjectWork.tsx) for a
// member: each action follows the route it calls (ADR 0023 §1). Starting a
// session and the session's settings need Execute in its project; deleting
// needs Manage; a star is the person's own and needs only read access. A control the server would refuse fails only after
// the member pressed it.
import type { ProjectRecord, SessionSummary, VerityClient } from '@verity/mobile';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import { ProjectWork } from '../components/project/ProjectWork';
import { mockPush } from './support/settingsHarness';

jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());
jest.mock('../lib/useIsAdministrator', () => ({ useIsAdministrator: () => false }));

function session(id: string, projectId: string | null = 'p/1'): SessionSummary {
  return {
    sessionId: id,
    worktree: `/wt/${id}`,
    model: 'm',
    name: id,
    ...(projectId !== null ? { projectId } : {}),
    status: 'idle',
    usage: {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      turns: 0,
    },
    lastActivityAt: Date.now() - 60_000,
    inboxDismissed: [],
  };
}

const viewer = (rights: { execute: boolean; manage: boolean }): ProjectRecord['viewer'] => ({
  canExecute: rights.execute,
  canCode: false,
  canManage: rights.manage,
  isAdministrator: false,
  canDelete: false,
});

const client = {
  setSessionSeen: jest.fn().mockResolvedValue({}),
  setSessionInboxDismissed: jest.fn().mockResolvedValue([]),
  setProjectInboxDismissed: jest.fn().mockResolvedValue([]),
} as unknown as VerityClient;

async function renderWork(rights: ProjectRecord['viewer']) {
  await render(
    <ProjectWork
      client={client}
      projectId="p/1"
      viewer={rights}
      sessions={[session('blog')]}
      initialFilter="all"
      onOpenSession={jest.fn()}
      onChanged={jest.fn()}
    />,
  );
  await act(async () => undefined);
  return screen.queryAllByTestId('swipe-action-props').map(({ props }) => props.buttonProps.label);
}

it('offers a reader only their own star, and no new session', async () => {
  expect(await renderWork(viewer({ execute: false, manage: false }))).toEqual(['Favorite']);
  expect(screen.getByText('blog')).toBeTruthy();
  expect(screen.queryByLabelText('New session')).toBeNull();
});

it('lets a member who runs sessions start, star and edit one, but not delete it', async () => {
  expect(await renderWork(viewer({ execute: true, manage: false }))).toEqual(['Favorite', 'Edit']);
  expect(screen.getByLabelText('New session')).toBeTruthy();
});

it('lets a project manager delete a session as well', async () => {
  expect(await renderWork(viewer({ execute: true, manage: true }))).toEqual([
    'Favorite',
    'Edit',
    'Delete',
  ]);
});

// A session outside any project is an administrator's: the server refuses a
// member every change to it, even one who manages this project.
it('offers a member no action on a session outside a project', async () => {
  await render(
    <ProjectWork
      client={client}
      projectId="p/1"
      viewer={viewer({ execute: true, manage: true })}
      sessions={[session('loose', null)]}
      initialFilter="all"
      onOpenSession={jest.fn()}
      onChanged={jest.fn()}
    />,
  );
  await act(async () => undefined);
  expect(screen.getByText('loose')).toBeTruthy();
  expect(
    screen.queryAllByTestId('swipe-action-props').map(({ props }) => props.buttonProps.label),
  ).toEqual([]);
});

// In the wide split the plus must start the session in the pane beside the page.
// Navigating to `/new` there pushes a full-screen placeholder over the split and
// then bounces back through /session/[id] — the flash this guards against.
it('starts a new session in place when the host offers it, instead of navigating', async () => {
  const push = mockPush;
  push.mockClear();
  const onNewSession = jest.fn();
  await render(
    <ProjectWork
      client={client}
      projectId="p/1"
      viewer={viewer({ execute: true, manage: false })}
      sessions={[session('blog')]}
      initialFilter="all"
      onOpenSession={jest.fn()}
      onNewSession={onNewSession}
      onChanged={jest.fn()}
    />,
  );
  await act(async () => undefined);
  await act(async () => fireEvent.press(screen.getByLabelText('New session')));
  expect(onNewSession).toHaveBeenCalledWith('p/1');
  expect(push).not.toHaveBeenCalled();
});

it('navigates to the new-session route without an in-place host', async () => {
  const push = mockPush;
  push.mockClear();
  await renderWork(viewer({ execute: true, manage: false }));
  await act(async () => fireEvent.press(screen.getByLabelText('New session')));
  expect(push).toHaveBeenCalledWith({ pathname: '/new', params: { projectId: 'p/1' } });
});
