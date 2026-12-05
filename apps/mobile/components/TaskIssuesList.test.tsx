import { act, fireEvent, render } from '@testing-library/react-native';
import type { RepositoryIssues } from '@verity/mobile';
import { FIRST_ISSUES, TaskIssuesList } from './TaskIssuesList';
import { createVerityClient } from '../lib/client';
import { dispatchTaskIssue, taskIssueRecords, taskIssueRetry } from '../lib/taskIssueDispatch';
jest.mock('../lib/client', () => ({ createVerityClient: jest.fn(() => null) }));
jest.mock('../lib/taskIssueDispatch', () => ({
  dispatchTaskIssue: jest.fn(),
  taskIssueRetry: jest.fn(async () => null),
  taskIssueRecords: jest.fn(async () => []),
}));
const issues = Array.from({ length: FIRST_ISSUES + 1 }, (_, index) => ({
  number: index + 1,
  title: `Issue ${index + 1}`,
  url: `https://github.com/test/repo/issues/${index + 1}`,
  labels: index === FIRST_ISSUES ? ['bug'] : [],
  assignees: index === 0 ? ['me'] : [],
}));
const repository = (
  over: Partial<Extract<RepositoryIssues, { status: 'ok' }>> = {},
): Extract<RepositoryIssues, { status: 'ok' }> => ({
  id: 'default:p',
  name: 'test/repo',
  kind: 'github',
  owner: 'test',
  repo: 'repo',
  isDefault: true,
  status: 'ok',
  viewerLogin: null,
  issues,
  ...over,
});
const list = (repositories: RepositoryIssues[], extra: { currentSessionId?: string } = {}) => (
  <TaskIssuesList
    projectId="p"
    repositories={repositories}
    onRetry={jest.fn()}
    onOpenSession={jest.fn()}
    {...extra}
  />
);
/** Every listed issue answers with the same hand-over record. */
const records = (record: { retry: { targetSessionId?: string } | null; sessions: string[] }) =>
  jest
    .mocked(taskIssueRecords)
    .mockImplementation(async (_projectId, items) => items.map(() => record));
beforeEach(() => {
  jest.mocked(createVerityClient).mockReturnValue(null);
  jest.mocked(taskIssueRetry).mockResolvedValue(null);
  records({ retry: null, sessions: [] });
});

it('shows the first issues then expands and filters the API results', async () => {
  const ui = await render(list([repository()]));
  await act(async () => {});
  const last = `Issue ${String(FIRST_ISSUES + 1)}`;
  expect(ui.queryByText(last)).toBeNull();
  await fireEvent.press(ui.getByText(`Show all ${String(FIRST_ISSUES + 1)} issues`));
  expect(ui.getByText(last)).toBeTruthy();
  await fireEvent.press(ui.getByText('Bugs'));
  expect(ui.getByText(last)).toBeTruthy();
  expect(ui.queryByText('Issue 1')).toBeNull();
});

it('does not pretend installation authentication identifies your assignments', async () => {
  const ui = await render(list([repository()]));
  await act(async () => {});
  expect(ui.queryByText('Assigned to me')).toBeNull();
});

it('filters assignments when a viewer is known and offers this session', async () => {
  const ui = await render(list([repository({ viewerLogin: 'ME' })], { currentSessionId: 's' }));
  await act(async () => {});
  expect(ui.getAllByText('This session')).toHaveLength(FIRST_ISSUES);
  await fireEvent.press(ui.getByText('Assigned to me'));
  expect(ui.getByText('Issue 1')).toBeTruthy();
  expect(ui.queryByText('Issue 2')).toBeNull();
});

it('hands an issue to Verity with its repository', async () => {
  jest.mocked(dispatchTaskIssue).mockResolvedValue('created');
  const site = repository({ id: 'site', kind: 'forgejo', isDefault: false, issues: [issues[0]!] });
  const ui = await render(list([repository({ issues: [issues[1]!] }), site]));
  await act(async () => {});
  await act(async () => await fireEvent.press(ui.getByLabelText('Let Verity fix: Issue 1')));
  expect(dispatchTaskIssue).toHaveBeenCalledWith('p', issues[0], undefined, site);
});

it('keeps retry available when a created issue session has an unsent initial turn', async () => {
  jest.mocked(createVerityClient).mockReturnValue({
    listSessions: jest.fn(async () => [
      { sessionId: 'created', projectId: 'p', branch: 'fix/1-keyboard', resumable: true },
    ]),
  } as unknown as NonNullable<ReturnType<typeof createVerityClient>>);
  jest.mocked(taskIssueRetry).mockResolvedValue({});
  records({ retry: {}, sessions: [] });
  jest.mocked(dispatchTaskIssue).mockResolvedValue('created');
  const onOpen = jest.fn();
  const main = repository({ issues: [issues[0]!] });
  const ui = await render(
    <TaskIssuesList
      projectId="p"
      repositories={[main]}
      onRetry={jest.fn()}
      onOpenSession={onOpen}
    />,
  );
  await act(async () => {});
  // The session started for the issue opens from its row.
  expect(ui.getByText('In a session')).toBeTruthy();
  await act(async () => await fireEvent.press(ui.getByText('Retry')));
  expect(dispatchTaskIssue).toHaveBeenCalledWith('p', issues[0], undefined, main);
  expect(onOpen).toHaveBeenCalledWith('created');
});

// Branches are cut from the default repository, so its number in another
// repository's issue must not claim the default repository's session.
it('matches sessions to issues of the default repository only', async () => {
  jest.mocked(createVerityClient).mockReturnValue({
    listSessions: jest.fn(async () => [
      { sessionId: 'created', projectId: 'p', branch: 'fix/1-keyboard', resumable: true },
    ]),
  } as unknown as NonNullable<ReturnType<typeof createVerityClient>>);
  const site = repository({ id: 'site', isDefault: false, issues: [issues[0]!] });
  const ui = await render(list([repository({ issues: [] }), site]));
  await act(async () => {});
  expect(ui.queryByText('In a session')).toBeNull();
  expect(ui.getByLabelText('Let Verity fix: Issue 1')).toBeTruthy();
});

it('shows an unavailable repository in its own section and retries it', async () => {
  const onRetry = jest.fn();
  const ui = await render(
    <TaskIssuesList
      projectId="p"
      repositories={[
        repository({ issues: [issues[0]!] }),
        {
          id: 'infra',
          name: 'infra/deploy',
          kind: 'forgejo',
          owner: 'infra',
          repo: 'deploy',
          isDefault: false,
          status: 'unavailable',
        },
      ]}
      onRetry={onRetry}
      onOpenSession={jest.fn()}
    />,
  );
  await act(async () => {});
  expect(ui.getByText('Issue 1')).toBeTruthy();
  expect(ui.getByText('Could not load issues')).toBeTruthy();
  await fireEvent.press(ui.getByText('Retry'));
  expect(onRetry).toHaveBeenCalled();
  // With several repositories each section folds.
  await fireEvent.press(ui.getByLabelText('GitHub test/repo · 1 open'));
  expect(ui.queryByText('Issue 1')).toBeNull();
});

// Another repository's issue cannot name its session's branch; without the
// hand-over record its row would keep offering the V for work already running.
it('finds the session started for another repository’s issue', async () => {
  jest.mocked(createVerityClient).mockReturnValue({
    listSessions: jest.fn(async () => [
      { sessionId: 'started', projectId: 'p', branch: 'verity/abc', resumable: true },
    ]),
  } as unknown as NonNullable<ReturnType<typeof createVerityClient>>);
  records({ retry: null, sessions: ['started'] });
  const onOpen = jest.fn();
  const site = repository({ id: 'site', isDefault: false, issues: [issues[0]!] });
  const ui = await render(
    <TaskIssuesList
      projectId="p"
      repositories={[repository({ issues: [] }), site]}
      onRetry={jest.fn()}
      onOpenSession={onOpen}
    />,
  );
  await act(async () => {});
  expect(taskIssueRecords).toHaveBeenCalledWith(
    'p',
    expect.arrayContaining([{ number: 1, repository: site }]),
  );
  expect(ui.queryByLabelText('Let Verity fix: Issue 1')).toBeNull();
  await fireEvent.press(ui.getByText('Issue 1'));
  expect(onOpen).toHaveBeenCalledWith('started');
});

// A default-repository issue handed to an existing session keeps that
// session's branch, which names another issue or none.
it('finds a default-repository issue handed to an existing session', async () => {
  jest.mocked(createVerityClient).mockReturnValue({
    listSessions: jest.fn(async () => [
      { sessionId: 'other', projectId: 'p', branch: 'feat/77-else', resumable: true },
    ]),
  } as unknown as NonNullable<ReturnType<typeof createVerityClient>>);
  records({ retry: null, sessions: ['other'] });
  const ui = await render(list([repository({ issues: [issues[0]!] })]));
  await act(async () => {});
  expect(ui.queryByLabelText('Let Verity fix: Issue 1')).toBeNull();
  expect(ui.getByText('In a session')).toBeTruthy();
});
