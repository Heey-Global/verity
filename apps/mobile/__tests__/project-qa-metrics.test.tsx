// QA's weekly numbers in the app (docs/ci-supervision.md § Weekly development
// metrics): the "This week" tiles on the QA page, each number's own page, and
// both in the column beside the project on a wide screen.
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());
jest.mock('../lib/liveConnection', () => ({
  subscribeLiveRefresh: () => () => undefined,
  liveConnectionFor: () => ({ subscribeTopic: () => () => undefined }),
}));
jest.mock('../lib/taskDispatch', () => ({ dispatchTasks: jest.fn() }));
jest.mock('../lib/pulse', () => {
  const { Animated } = require('react-native');
  const value = new Animated.Value(1);
  return { useSyncedPulse: () => value };
});

import type { ProjectQAMetrics, ProjectQAState, QAMetric, VerityClient } from '@verity/mobile';
import { fireEvent, render, screen } from '@testing-library/react-native';

import ProjectQAMetricScreen from '../app/project/[id]/qa/metric/[metric]';
import { dispatchTasks } from '../lib/taskDispatch';
import ProjectQAScreen from '../app/project/[id]/qa/index';
import { ProjectQAPane } from '../components/project/ProjectQAView';
import {
  mockCreateVerityClient,
  mockPush,
  resetSettingsHarness,
  setSearchParams,
} from './support/settingsHarness';

afterEach(() => resetSettingsHarness());

const state = (patch: Partial<ProjectQAState> = {}): ProjectQAState => ({
  enabled: true,
  coding: true,
  mode: 'automatic',
  sessionId: 'qa-session',
  brakeAt: null,
  checkedAt: new Date().toISOString(),
  sources: { pullRequests: { readable: true, failing: 0 }, ci: { readable: true, failing: 0 } },
  issues: [],
  activity: [],
  repairSessions: [],
  ...patch,
});
const weeks = (values: ([number, number] | null)[]) =>
  values.map((pair, i) => ({
    start: new Date(Date.UTC(2026, 9, 12 + i * 7)).toISOString(),
    value: pair ? pair[0] : null,
    count: pair ? pair[1] : 0,
  }));
const metric = (
  values: ([number, number] | null)[],
  comparison: QAMetric['comparison'] = 'ok',
): QAMetric => ({ weeks: weeks(values), comparison });
const none = Array<null>(6).fill(null);
const metrics: ProjectQAMetrics = {
  collectedAt: new Date().toISOString(),
  limited: false,
  timeLost: null,
  metrics: {
    attemptsKnown: true,
    releaseWorkflows: [],
    ciDuration: metric([...none, [550, 41], [504, 48]]),
    greenFirstTry: {
      ...metric([...none, [0.68, 41], [0.76, 50]]),
      byWorkflow: [{ workflowId: 'ci', name: 'PR checks', success: 31, eligible: 39 }],
    },
    releaseDuration: metric([...none, null, null], 'unavailable'),
    mergeToRelease: metric([...none, null, null], 'unavailable'),
  },
};
const client = (data: ProjectQAMetrics, qa = state()) =>
  ({
    getProject: jest.fn().mockRejectedValue(new Error('offline')),
    projectQA: {
      state: jest.fn().mockResolvedValue(qa),
      metrics: jest.fn().mockResolvedValue(data),
    },
  }) as unknown as VerityClient;

describe('This week on the QA page', () => {
  it('shows the four numbers against last week and opens one', async () => {
    setSearchParams({ id: 'p' });
    mockCreateVerityClient.mockReturnValue(client(metrics));
    await render(<ProjectQAScreen />);
    expect(await screen.findByText('This week · against last week')).toBeTruthy();
    expect(screen.getByLabelText('46s faster, ready')).toBeTruthy();
    expect(screen.getAllByText('No release workflow found')).toHaveLength(2);
    await fireEvent.press(
      screen.getByRole('button', {
        name: 'Green on first try, 76%, 38 of 50 PR runs, 8 points up',
      }),
    );
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/project/[id]/qa/metric/[metric]',
      params: { id: 'p', metric: 'greenFirstTry' },
    });
  });

  it('says when the numbers come while QA watches, and nothing once it does not', async () => {
    setSearchParams({ id: 'p' });
    const empty = { collectedAt: null, limited: false, metrics: null, timeLost: null };
    mockCreateVerityClient.mockReturnValue(client(empty));
    const { unmount } = await render(<ProjectQAScreen />);
    expect(await screen.findByText(/after its first daily collection/u)).toBeTruthy();
    await unmount();
    mockCreateVerityClient.mockReturnValue(client(empty, state({ mode: 'paused' })));
    await render(<ProjectQAScreen />);
    expect(await screen.findByText(/^History/u)).toBeTruthy();
    expect(screen.queryByText('This week')).toBeNull();
  });
});

it('names why the numbers could not be read and reads them again', async () => {
  setSearchParams({ id: 'p' });
  const read = jest
    .fn()
    .mockRejectedValueOnce(new Error('Unexpected answer'))
    .mockResolvedValue(metrics);
  mockCreateVerityClient.mockReturnValue({
    getProject: jest.fn().mockRejectedValue(new Error('offline')),
    projectQA: { state: jest.fn().mockResolvedValue(state()), metrics: read },
  } as unknown as VerityClient);
  await render(<ProjectQAScreen />);
  expect(await screen.findByText('Unexpected answer')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByText('This week · against last week')).toBeTruthy();
});

it('words an answer it cannot read instead of listing schema issues', async () => {
  setSearchParams({ id: 'p' });
  const drift = Object.assign(new Error('[{"code":"invalid_type"}]'), { name: 'ZodError' });
  mockCreateVerityClient.mockReturnValue({
    getProject: jest.fn().mockRejectedValue(new Error('offline')),
    projectQA: {
      state: jest.fn().mockResolvedValue(state()),
      metrics: jest.fn().mockRejectedValue(drift),
    },
  } as unknown as VerityClient);
  await render(<ProjectQAScreen />);
  expect(await screen.findByText(/^Could not read the weekly numbers\./u)).toBeTruthy();
});

it('names the last collection while QA does not watch', async () => {
  setSearchParams({ id: 'p' });
  mockCreateVerityClient.mockReturnValue(
    client({ ...metrics, collectedAt: '2026-11-27T12:00:00Z' }, state({ mode: 'paused' })),
  );
  await render(<ProjectQAScreen />);
  expect(await screen.findByText(/only while it watches\. Last collected Nov 27\./u)).toBeTruthy();
});

describe('a weekly number’s own page', () => {
  it('shows the week, the comparison, each workflow and how it is counted', async () => {
    setSearchParams({ id: 'p', metric: 'greenFirstTry' });
    mockCreateVerityClient.mockReturnValue(client(metrics));
    await render(<ProjectQAMetricScreen />);
    expect(
      await screen.findByText('38 of 50 PR runs passed on their first attempt this week.'),
    ).toBeTruthy();
    expect(screen.getByText('8 points up on last week (68%, 41 PR runs)')).toBeTruthy();
    expect(screen.getByText('PR checks')).toBeTruthy();
    expect(screen.getByText('79% · 31 of 39')).toBeTruthy();
    expect(screen.getByText('How it is counted')).toBeTruthy();
  });

  it('refuses a number it does not know', async () => {
    setSearchParams({ id: 'p', metric: 'velocity' });
    mockCreateVerityClient.mockReturnValue(client(metrics));
    await render(<ProjectQAMetricScreen />);
    expect(screen.getByText('Number unavailable')).toBeTruthy();
  });
});

describe('weekly numbers beside the project on a wide screen', () => {
  it('opens a number in the same column and goes back', async () => {
    await render(
      <ProjectQAPane
        client={client(metrics)}
        projectId="p"
        onClose={jest.fn()}
        onOpenSession={jest.fn()}
      />,
    );
    await fireEvent.press(await screen.findByTestId('qa-metric-ciDuration'));
    expect(await screen.findByTestId('project-qa-metric')).toBeTruthy();
    expect(screen.getByText('CI duration')).toBeTruthy();
    expect(mockPush).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByLabelText('Back to QA'));
    expect(await screen.findByText('This week · against last week')).toBeTruthy();
  });
});

describe('where time is lost', () => {
  const found = {
    key: 'first-run-lint',
    title: 'Lint fails on the first run',
    evidence: '9 of 50 PR runs · 1h 10m of CI',
    goal: 'Solved when fewer than 1 in 10 PR runs fail on lint.',
    savedSeconds: 4200,
    taskId: '0b3c1d2e-aaaa-5bbb-8ccc-0123456789ab',
    task: { title: 'Fewer first-run lint failures in pull request CI', detail: 'Details' },
    taskCreated: false,
    fix: null,
  };
  const task = (over: Record<string, unknown> = {}) => ({
    id: found.taskId,
    revision: 1,
    status: 'open',
    sessionId: null,
    ...over,
  });
  const dispatch = dispatchTasks as jest.MockedFunction<typeof dispatchTasks>;
  beforeEach(() => dispatch.mockReset());
  function reader(first: ProjectQAMetrics, then: ProjectQAMetrics, more: Record<string, unknown>) {
    mockCreateVerityClient.mockReturnValue({
      getProject: jest.fn().mockRejectedValue(new Error('offline')),
      projectQA: {
        state: jest.fn().mockResolvedValue(state()),
        metrics: jest.fn().mockResolvedValueOnce(first).mockResolvedValue(then),
      },
      ...more,
    } as unknown as VerityClient);
  }

  it('starts a session on the suggestion’s task and opens it', async () => {
    setSearchParams({ id: 'p' });
    dispatch.mockResolvedValue('fix-session');
    const saveTask = jest.fn().mockResolvedValue(task());
    let answer: (data: ProjectQAMetrics) => void = () => undefined;
    const reload = new Promise<ProjectQAMetrics>((resolve) => (answer = resolve));
    mockCreateVerityClient.mockReturnValue({
      getProject: jest.fn().mockRejectedValue(new Error('offline')),
      projectQA: {
        state: jest.fn().mockResolvedValue(state()),
        metrics: jest
          .fn()
          .mockResolvedValueOnce({ ...metrics, timeLost: [found] })
          .mockReturnValue(reload),
      },
      saveTask,
    } as unknown as VerityClient);
    await render(<ProjectQAScreen />);
    expect(await screen.findByText('Where time is lost · last 7 days')).toBeTruthy();
    expect(screen.getByText('9 of 50 PR runs · 1h 10m of CI')).toBeTruthy();
    expect(
      screen.getByText(
        'Solved when fewer than 1 in 10 PR runs fail on lint. Worth about 1h 10m a week.',
      ),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Start fix' }));
    expect(await screen.findByText('Fix in progress')).toBeTruthy();
    expect(saveTask).toHaveBeenCalledWith(found.taskId, {
      projectId: 'p',
      title: found.task.title,
      detail: 'Details',
    });
    expect(dispatch).toHaveBeenCalledWith([task()]);
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/session/[id]',
      params: { id: 'fix-session' },
    });
    expect(screen.queryByRole('button', { name: 'Start fix' })).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Open session' }));
    expect(mockPush).toHaveBeenCalledTimes(2);
    // Once the reload answers, the server's word wins, also when it names no fix:
    // the task may have been dropped elsewhere meanwhile.
    answer({ ...metrics, timeLost: [{ ...found }] });
    expect(await screen.findByRole('button', { name: 'Start fix' })).toBeTruthy();
    expect(screen.queryByText('Fix in progress')).toBeNull();
  });

  it('opens the session a task already went to, and reopens a closed task before starting', async () => {
    setSearchParams({ id: 'p' });
    // Started on another device after this page loaded: open that session, start none.
    const saveTask = jest
      .fn()
      .mockResolvedValue(task({ sessionId: 'earlier', status: 'in_progress' }));
    reader({ ...metrics, timeLost: [found] }, { ...metrics, timeLost: [found] }, { saveTask });
    const { unmount } = await render(<ProjectQAScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Start fix' }));
    expect(await screen.findByText('Fix in progress')).toBeTruthy();
    expect(dispatch).not.toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/session/[id]', params: { id: 'earlier' } });
    await unmount();
    dispatch.mockResolvedValue('again');
    const updateTask = jest.fn().mockResolvedValue(task({ revision: 3 }));
    reader(
      { ...metrics, timeLost: [found] },
      { ...metrics, timeLost: [found] },
      { saveTask: jest.fn().mockResolvedValue(task({ status: 'done', revision: 2 })), updateTask },
    );
    await render(<ProjectQAScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Start fix' }));
    expect(await screen.findByText('Fix in progress')).toBeTruthy();
    expect(updateTask).toHaveBeenCalledWith(found.taskId, { expectedRevision: 2, status: 'open' });
    expect(dispatch).toHaveBeenCalledWith([task({ revision: 3 })]);
  });

  it('shows a fix the server knows, running or done, with its session', async () => {
    setSearchParams({ id: 'p' });
    const running = { ...found, taskCreated: true, fix: { sessionId: 's1', done: false } };
    const done = {
      ...found,
      key: 'reruns',
      taskCreated: true,
      fix: { sessionId: 's2', done: true },
    };
    reader({ ...metrics, timeLost: [running, done] }, metrics, {});
    await render(<ProjectQAScreen />);
    expect(await screen.findByText('Fix in progress')).toBeTruthy();
    expect(screen.getByLabelText('Fixed · QA checks it over the next 7 days, ready')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start fix' })).toBeNull();
    await fireEvent.press(screen.getAllByRole('button', { name: 'Open session' })[1]!);
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/session/[id]', params: { id: 's2' } });
  });

  it('shows a task ticked off by hand as fixed, with no session to open', async () => {
    setSearchParams({ id: 'p' });
    reader(
      {
        ...metrics,
        timeLost: [{ ...found, taskCreated: true, fix: { sessionId: null, done: true } }],
      },
      metrics,
      {},
    );
    await render(<ProjectQAScreen />);
    expect(
      await screen.findByLabelText('Fixed · QA checks it over the next 7 days, ready'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open session' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Start fix' })).toBeNull();
  });

  it('says when nothing stands out, and stays away before the server judged the week', async () => {
    setSearchParams({ id: 'p' });
    mockCreateVerityClient.mockReturnValue(client({ ...metrics, timeLost: [] }));
    const { unmount } = await render(<ProjectQAScreen />);
    expect(await screen.findByText('Nothing stands out in the last 7 days.')).toBeTruthy();
    await unmount();
    mockCreateVerityClient.mockReturnValue(client(metrics));
    await render(<ProjectQAScreen />);
    expect(await screen.findByTestId('qa-metric-ciDuration')).toBeTruthy();
    // A section that only says suggestions will come someday tells the user nothing.
    expect(screen.queryByText(/^Where time is lost/u)).toBeNull();
  });
});
