import { fireEvent, render, screen } from '@testing-library/react-native';
import type { BranchPullRequest } from '../../hooks/useBranches';
import { PullRequestBarGroup } from './PullRequestBarGroup';

const checks = { completed: 2, total: 3, successful: 2, failed: 0, pending: 1 };

function pull(name: string, pipeline: BranchPullRequest['pipeline']): BranchPullRequest {
  return {
    number: 42,
    title: `Update ${name}`,
    url: `https://github.com/team/${name}/pull/42`,
    phase: 'open',
    pipeline,
    checks: pipeline === 'failure' ? { ...checks, failed: 1 } : checks,
    mergeable: pipeline === 'success',
    repository: { id: name, name, repo: name, owner: 'team', isDefault: name === 'app' },
  };
}

it('expands into status-ordered repository rows and routes merge and dismiss independently', async () => {
  const ready = pull('app', 'success');
  const running = pull('worker', 'running');
  const failed = pull('api', 'failure');
  const closed = { ...pull('docs', 'success'), phase: 'closed' } as const;
  const onMerge = jest.fn().mockResolvedValue({ ok: true });
  const onDismiss = jest.fn();
  await render(
    <PullRequestBarGroup
      pullRequests={[running, ready, closed, failed]}
      confirmHint={async () => true}
      onMerge={onMerge}
      onRefresh={jest.fn()}
      onDismiss={onDismiss}
      codeHost={undefined}
    />,
  );

  expect(screen.queryByText('api #42 · Update api')).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: /4 pull requests/ }));
  expect(screen.getAllByRole('link').map((link) => link.props.accessibilityLabel)).toEqual([
    'Open api #42 on GitHub',
    'Open app #42 on GitHub',
    'Open worker #42 on GitHub',
    'Open docs #42 on GitHub',
  ]);
  expect(screen.getByText('2/3 checks run')).toBeTruthy();
  expect(screen.getByText(/closed ·/)).toBeTruthy();
  await fireEvent.press(
    screen.getByRole('button', { name: 'Merge pull request 42 in app', disabled: false }),
  );
  await fireEvent.press(
    screen.getByRole('button', { name: 'Hide pull request 42 in docs status' }),
  );
  await screen.findByRole('button', { name: 'Merge pull request 42 in app', busy: false });
  expect(onMerge).toHaveBeenCalledWith(42, 'app', undefined);
  expect(onDismiss).toHaveBeenCalledWith(closed);
});

it('shows the retryable merge error until the user refreshes', async () => {
  const message =
    'Pull request checks or mergeability are still being evaluated. Refresh status before merging.';
  const onRefresh = jest.fn();
  await render(
    <PullRequestBarGroup
      pullRequests={[pull('app', 'success')]}
      confirmHint={async () => true}
      onMerge={jest.fn().mockResolvedValue({ ok: false, retryable: true, message })}
      onRefresh={onRefresh}
      onDismiss={jest.fn()}
      codeHost={undefined}
    />,
  );

  await fireEvent.press(screen.getByRole('button', { name: 'Merge pull request 42 in app' }));
  expect(await screen.findByText(message)).toBeTruthy();
  await fireEvent.press(
    screen.getByRole('button', { name: 'Refresh status of pull request 42 in app' }),
  );
  expect(onRefresh).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(message)).toBeNull();
});

// Merging adds code to the project: without Code the server refuses it, even
// when the code host would let this person merge.
it('offers no merge to a member without Code in the project', async () => {
  await render(
    <PullRequestBarGroup
      pullRequests={[{ ...pull('app', 'success'), viewerCanMerge: true }]}
      confirmHint={async () => true}
      onMerge={undefined}
      onRefresh={jest.fn()}
      onDismiss={jest.fn()}
      codeHost={undefined}
    />,
  );
  expect(screen.queryByRole('button', { name: /^Merge pull request/, disabled: false })).toBeNull();
  expect(screen.getByText('No merge access')).toBeTruthy();
});

it('shows check progress while permissions load without offering a merge', async () => {
  const { rerender } = await render(
    <PullRequestBarGroup
      pullRequests={[pull('worker', 'running')]}
      confirmHint={async () => true}
      onMerge={null}
      onRefresh={jest.fn()}
      onDismiss={jest.fn()}
      codeHost={undefined}
    />,
  );
  expect(screen.getByText('Running…')).toBeTruthy();
  expect(screen.queryByText('No merge access')).toBeNull();
  expect(screen.queryByRole('button', { name: /^Merge pull request/ })).toBeNull();
  await rerender(
    <PullRequestBarGroup
      pullRequests={[pull('worker', 'success')]}
      confirmHint={async () => true}
      onMerge={null}
      onRefresh={jest.fn()}
      onDismiss={jest.fn()}
      codeHost={undefined}
    />,
  );
  expect(screen.getByText('Checking…')).toBeTruthy();
  expect(screen.queryByText('No merge access')).toBeNull();
  expect(screen.queryByRole('button', { name: /^Merge pull request/ })).toBeNull();
});
