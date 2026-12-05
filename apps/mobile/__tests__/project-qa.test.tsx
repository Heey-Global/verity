// A coding project's QA role in the app (docs/ci-supervision.md): the pinned
// row on the project page, the QA page with what waits for the user and what QA
// did, and the issue detail where the user answers when QA stopped.
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());
// The QA screens read the project detail, which otherwise keeps a live subscription open.
jest.mock('../lib/liveConnection', () => ({
  subscribeLiveRefresh: () => () => undefined,
  liveConnectionFor: () => ({ subscribeTopic: () => () => undefined }),
}));
// The shared working pulse loops for the app's lifetime; a still value lets Jest exit.
jest.mock('../lib/pulse', () => {
  const { Animated } = require('react-native');
  const value = new Animated.Value(1);
  return { useSyncedPulse: () => value };
});

import type { ProjectQAState, ProjectQASummary, QAIssue, VerityClient } from '@verity/mobile';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Linking } from 'react-native';

import ProjectQAIssueScreen from '../app/project/[id]/qa/[issue]';
import ProjectQAScreen from '../app/project/[id]/qa/index';
import { ProjectQARole } from '../components/project/ProjectQARole';
import { ProjectQAPane } from '../components/project/ProjectQAView';
import { workFilter } from '../components/project/ProjectWork';
import {
  mockCreateVerityClient,
  mockPush,
  resetSettingsHarness,
  setSearchParams,
} from './support/settingsHarness';

afterEach(() => resetSettingsHarness());

const summary = (patch: Partial<ProjectQASummary> = {}): ProjectQASummary => ({
  mode: 'automatic',
  health: 'healthy',
  checkedAt: new Date().toISOString(),
  open: 3,
  repairing: 1,
  needsYou: 1,
  failingPullRequests: 1,
  failingWorkflows: 0,
  withSessions: 0,
  qaRepair: null,
  stopped: [],
  ...patch,
});
const issue = (patch: Partial<QAIssue> = {}): QAIssue => ({
  id: 'issue-88',
  key: 'pr:88',
  title: 'Update sigstore to v5',
  author: 'renovate[bot]',
  state: 'needs_you',
  reason: 'rounds-exhausted',
  detail: 'sigstore v5 changed its signing API.',
  revision: '9c03e1fabc',
  failing: 'typecheck',
  checks: ['typecheck'],
  url: 'https://github.com/acme/app/pull/88',
  incidents: 1,
  roundsUsed: 2,
  roundsAllowed: 2,
  repairing: false,
  sessionId: 'repair',
  sessionName: 'Fix Renovate typecheck',
  originSessionId: null,
  detectedAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  stage: null,
  repairNow: false,
  ...patch,
});
const state = (issues: QAIssue[]): ProjectQAState => ({
  enabled: true,
  coding: true,
  mode: 'automatic',
  sessionId: 'qa-session',
  brakeAt: null,
  checkedAt: new Date().toISOString(),
  sources: { pullRequests: { readable: true, failing: 1 }, ci: { readable: true, failing: 0 } },
  issues,
  activity: [
    {
      id: '2',
      at: new Date().toISOString(),
      kind: 'needs_you',
      key: 'pr:88',
      title: 'Update sigstore to v5',
      issueId: 'issue-88',
      sessionId: null,
      sessionName: null,
      owned: false,
      detail: 'rounds-exhausted',
    },
    {
      id: '1',
      at: new Date().toISOString(),
      kind: 'failed',
      key: 'pr:91',
      title: 'Login flow',
      issueId: 'running',
      sessionId: 'login',
      sessionName: 'Login',
      owned: true,
      detail: null,
    },
  ],
  repairSessions: [{ session_id: 'repair', issue_id: 'issue-88', owned: true, archived: false }],
});

describe('QA row', () => {
  it('says in a few words what QA needs or does, and opens QA', async () => {
    const onOpen = jest.fn();
    const stopped = {
      id: 'issue-88',
      key: 'pr:88',
      title: 'Update sigstore to v5',
      reason: 'rounds-exhausted' as const,
      detail: null,
      updatedAt: new Date().toISOString(),
    };
    const { rerender } = await render(
      <ProjectQARole
        summary={summary({ stopped: [stopped] })}
        canManage
        onOpen={onOpen}
        onTurnOn={jest.fn()}
      />,
    );
    expect(screen.getByText('Needs you')).toBeTruthy();
    expect(screen.getByText('PR #88 “Update sigstore to v5”')).toBeTruthy();
    await fireEvent.press(screen.getByText('QA'));
    expect(onOpen).toHaveBeenCalled();
    await rerender(
      <ProjectQARole
        summary={summary({ needsYou: 0, withSessions: 1 })}
        canManage
        onOpen={onOpen}
        onTurnOn={jest.fn()}
      />,
    );
    expect(screen.getByText('Watching')).toBeTruthy();
    expect(screen.getByText('1 PR with their sessions')).toBeTruthy();
    await rerender(
      <ProjectQARole
        summary={summary({ needsYou: 0, open: 0, repairing: 0, failingPullRequests: 0 })}
        canManage
        onOpen={onOpen}
        onTurnOn={jest.fn()}
      />,
    );
    expect(screen.getByText('All clear')).toBeTruthy();
    expect(screen.getByText(/^Checked \d\d:\d\d$/)).toBeTruthy();
  });

  it('claims nothing while paused and offers to turn a switched-off QA on only to managers', async () => {
    const { rerender } = await render(
      <ProjectQARole
        summary={summary({ mode: 'paused' })}
        canManage
        onOpen={jest.fn()}
        onTurnOn={jest.fn()}
      />,
    );
    expect(screen.getByText('Paused · not watching')).toBeTruthy();
    expect(screen.queryByText('Watching')).toBeNull();
    const onTurnOn = jest.fn();
    await rerender(
      <ProjectQARole
        summary={summary({ mode: 'off' })}
        canManage
        onOpen={jest.fn()}
        onTurnOn={onTurnOn}
      />,
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Turn on' }));
    expect(onTurnOn).toHaveBeenCalled();
    await rerender(
      <ProjectQARole
        summary={summary({ mode: 'off' })}
        canManage={false}
        onOpen={jest.fn()}
        onTurnOn={onTurnOn}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Turn on' })).toBeNull();
  });

  it('keeps the sessions QA works its cases in out of All but not out of favorites', () => {
    const session = { sessionId: 'repair', favorite: true } as never;
    const other = { sessionId: 'other', favorite: true } as never;
    const qa = new Set(['repair']);
    expect(workFilter(session, 'all', qa)).toBe(false);
    // A favorite is the user's own pick, and for an older QA session the only way back.
    expect(workFilter(session, 'favorites', qa)).toBe(true);
    expect(workFilter({ sessionId: 'plain', favorite: false } as never, 'favorites', qa)).toBe(
      false,
    );
    expect(workFilter(other, 'all', qa)).toBe(true);
  });
});

describe('QA page', () => {
  it('shows what waits for the user, the cases in progress and their history, and opens an issue and the chat', async () => {
    setSearchParams({ id: 'p' });
    mockCreateVerityClient.mockReturnValue({
      getProject: jest.fn().mockRejectedValue(new Error('offline')),
      projectQA: {
        state: jest.fn().mockResolvedValue(
          state([
            issue(),
            issue({
              id: 'running',
              key: 'pr:91',
              title: 'Login flow',
              state: 'open',
              repairing: true,
              roundsUsed: 1,
            }),
            issue({ id: 'done', key: 'pr:90', title: 'Bump glob', state: 'resolved' }),
            issue({
              id: 'self',
              key: 'pr:89',
              title: 'Flaky e2e',
              state: 'resolved',
              roundsUsed: 0,
              originSessionId: null,
            }),
          ]),
        ),
      },
    } as unknown as VerityClient);
    await render(<ProjectQAScreen />);
    expect(await screen.findByText('Needs you · 1')).toBeTruthy();
    // One row per case with the phase it is in, not one row per step QA took.
    expect(screen.getByText('In progress · 1')).toBeTruthy();
    expect(screen.getByText('Login flow')).toBeTruthy();
    expect(screen.getByText('PR #91 · typecheck · QA repairs, try 1 of 2')).toBeTruthy();
    expect(screen.getByLabelText('Phase 2 of 4: Repairing')).toBeTruthy();
    expect(screen.queryByText('PR #91 “Login flow” failed')).toBeNull();
    expect(screen.getByText('History · last 30 days')).toBeTruthy();
    expect(screen.getByText('2 cases · 1 repaired · 1 fixed on its own')).toBeTruthy();
    expect(screen.getByText('Bump glob')).toBeTruthy();
    // A case nobody worked on waits behind one row instead of filling the history.
    expect(screen.queryByText('Flaky e2e')).toBeNull();
    await fireEvent.press(screen.getByText('1 fixed on its own'));
    expect(screen.getByText('Flaky e2e')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    await fireEvent.press(screen.getByText('PR #88 “Update sigstore to v5”'));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/project/[id]/qa/[issue]',
      params: { id: 'p', issue: 'issue-88' },
    });
    await fireEvent.press(screen.getByText('Chat'));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/session/[id]',
      params: { id: 'qa-session' },
    });
  });

  it('opens the chat before QA ever reviewed the project', async () => {
    setSearchParams({ id: 'p' });
    const chat = jest.fn().mockResolvedValue('new-qa');
    mockCreateVerityClient.mockReturnValue({
      getProject: jest.fn().mockRejectedValue(new Error('offline')),
      projectQA: {
        state: jest.fn().mockResolvedValue({ ...state([]), sessionId: null, activity: [] }),
        chat,
      },
    } as unknown as VerityClient);
    await render(<ProjectQAScreen />);
    expect(await screen.findByText(/^No cases yet\./)).toBeTruthy();
    expect(screen.queryByText(/^In progress/)).toBeNull();
    await act(async () => {
      await fireEvent.press(screen.getByText('Chat'));
    });
    expect(chat).toHaveBeenCalledWith('p');
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/session/[id]', params: { id: 'new-qa' } });
  });

  it('answers a stopped case, lists its failed checks and leads to the pull request and session', async () => {
    setSearchParams({ id: 'p', issue: 'issue-88' });
    const decide = jest.fn().mockResolvedValue(state([issue({ state: 'open', reason: null })]));
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    mockCreateVerityClient.mockReturnValue({
      getProject: jest.fn().mockRejectedValue(new Error('offline')),
      projectQA: { state: jest.fn().mockResolvedValue(state([issue()])), decide },
    } as unknown as VerityClient);
    await render(<ProjectQAIssueScreen />);
    expect(
      await screen.findByText('QA tried and it still fails. sigstore v5 changed its signing API.'),
    ).toBeTruthy();
    expect(screen.getByText('Next: Your answer. QA does nothing until then.')).toBeTruthy();
    expect(screen.getByText('Failed checks')).toBeTruthy();
    expect(screen.getByText('typecheck')).toBeTruthy();
    // The checks once showed twice, under the timeline and again as "Evidence".
    expect(screen.queryByText('Evidence')).toBeNull();
    // The case's own steps, from QA's activity.
    expect(screen.getByText('What happened')).toBeTruthy();
    expect(screen.getByText('PR #88 “Update sigstore to v5” needs you')).toBeTruthy();
    expect(screen.queryByText('PR #91 “Login flow” failed')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Open on GitHub' }));
    expect(openURL).toHaveBeenCalledWith('https://github.com/acme/app/pull/88');
    await fireEvent.press(screen.getByRole('button', { name: 'Open session' }));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/session/[id]', params: { id: 'repair' } });
    await act(async () => {
      await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    });
    expect(decide).toHaveBeenCalledWith('p', 'issue-88', 'another_round');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull());
    openURL.mockRestore();
  });

  it('says what comes next for a case nobody repairs yet, and when', async () => {
    setSearchParams({ id: 'p', issue: 'issue-88' });
    const at = new Date(2026, 10, 21, 5, 37).toISOString();
    mockCreateVerityClient.mockReturnValue({
      getProject: jest.fn().mockRejectedValue(new Error('offline')),
      projectQA: {
        state: jest.fn().mockResolvedValue({
          ...state([
            issue({
              state: 'open',
              reason: null,
              url: null,
              sessionId: null,
              stage: { phase: 'failed', blocker: { kind: 'next_review', at } },
            }),
          ]),
          activity: [],
        }),
      },
    } as unknown as VerityClient);
    await render(<ProjectQAIssueScreen />);
    expect(await screen.findByText('Next: QA starts a repair at 05:37.')).toBeTruthy();
    expect(screen.getByLabelText('Phase 1 of 4: Failed')).toBeTruthy();
    // Without activity the case still shows when it failed, as a red step.
    expect(screen.getByText('What happened')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open on GitHub' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open session' })).toBeNull();
  });
});

describe('Repair now', () => {
  it('starts one try where the server offers it and shows the case it answers with', async () => {
    setSearchParams({ id: 'p', issue: 'issue-88' });
    const watched = issue({
      state: 'open',
      reason: null,
      repairNow: true,
      stage: { phase: 'failed', blocker: { kind: 'watching' } },
    });
    const repairNow = jest.fn().mockResolvedValue({
      ...state([{ ...watched, repairNow: false, stage: { phase: 'repairing', blocker: null } }]),
      activity: [],
    });
    mockCreateVerityClient.mockReturnValue({
      getProject: jest.fn().mockRejectedValue(new Error('offline')),
      projectQA: {
        state: jest.fn().mockResolvedValue({ ...state([watched]), activity: [] }),
        repairNow,
      },
    } as unknown as VerityClient);
    await render(<ProjectQAIssueScreen />);
    expect(
      await screen.findByText('Next: Nothing. Repairs are off, QA only watches this project.'),
    ).toBeTruthy();
    await act(async () => {
      await fireEvent.press(screen.getByRole('button', { name: 'Repair now' }));
    });
    expect(repairNow).toHaveBeenCalledWith('p', 'issue-88');
    expect(await screen.findByText('Next: QA is repairing it, try 2 of 2.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Repair now' })).toBeNull();
  });

  it('is not offered where it cannot help', async () => {
    setSearchParams({ id: 'p', issue: 'issue-88' });
    mockCreateVerityClient.mockReturnValue({
      getProject: jest.fn().mockRejectedValue(new Error('offline')),
      projectQA: {
        state: jest.fn().mockResolvedValue({
          ...state([
            issue({
              state: 'open',
              reason: null,
              stage: { phase: 'failed', blocker: { kind: 'fork' } },
            }),
          ]),
          activity: [],
        }),
      },
    } as unknown as VerityClient);
    await render(<ProjectQAIssueScreen />);
    // The page explains the fork instead of offering a repair QA can't push.
    expect(
      await screen.findByText(
        'Next: Nothing. The pull request comes from a fork QA can’t push to.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Repair now' })).toBeNull();
  });
});

describe('QA beside the project on a wide screen', () => {
  it('opens an issue in the same column, goes back and closes', async () => {
    const client = {
      getProject: jest.fn().mockRejectedValue(new Error('offline')),
      projectQA: { state: jest.fn().mockResolvedValue(state([issue()])) },
    } as unknown as VerityClient;
    const onClose = jest.fn();
    const onOpenSession = jest.fn();
    await render(
      <ProjectQAPane
        client={client}
        projectId="p"
        onClose={onClose}
        onOpenSession={onOpenSession}
      />,
    );
    expect(await screen.findByText('QA · Project')).toBeTruthy();
    await fireEvent.press(screen.getByText('PR #88 “Update sigstore to v5”'));
    expect(await screen.findByTestId('project-qa-issue')).toBeTruthy();
    expect(mockPush).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText('Back to QA'));
    expect(await screen.findByText('History · last 30 days')).toBeTruthy();
    await fireEvent.press(screen.getByText('Chat'));
    expect(onOpenSession).toHaveBeenCalledWith('qa-session');
    await fireEvent.press(screen.getByLabelText('Close QA'));
    expect(onClose).toHaveBeenCalled();
  });
});
