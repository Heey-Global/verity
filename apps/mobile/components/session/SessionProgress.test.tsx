import { fireEvent, render, screen, within } from '@testing-library/react-native';
import { sessionProgress, sessionProgressDetails, type SessionProgressInput } from '@verity/mobile';
import { Linking } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { BranchPullRequest } from '../../hooks/useBranches';
import { SessionProgress, type SessionProgressActions } from './SessionProgress';

const checks = { completed: 3, total: 3, successful: 3, failed: 0, pending: 0 };

function pull(
  name: string,
  number: number,
  over: Partial<BranchPullRequest> = {},
): BranchPullRequest {
  return {
    number,
    title: `Update ${name}`,
    url: `https://github.com/team/${name}/pull/${String(number)}`,
    phase: 'open',
    pipeline: 'success',
    checks,
    mergeable: true,
    repository: { id: name, name, repo: name, owner: 'team', isDefault: name === 'app' },
    ...over,
  };
}

function view(over: Partial<SessionProgressInput<BranchPullRequest>>) {
  const result = sessionProgress<BranchPullRequest>({
    pullRequests: [],
    planning: undefined,
    planWaiting: false,
    mockups: undefined,
    todo: null,
    working: false,
    branchPullRequest: undefined,
    ...over,
  });
  if (result === null) throw new Error('expected a progress view');
  return result;
}

/** The bar's props as the session screen passes them: the view and every step's details. */
function progress(over: Partial<SessionProgressInput<BranchPullRequest>>) {
  const input = {
    pullRequests: [],
    planning: undefined,
    planWaiting: false,
    mockups: undefined,
    todo: null,
    working: false,
    branchPullRequest: undefined,
    ...over,
  };
  const result = view(over);
  return { view: result, details: sessionProgressDetails(input, result) };
}

function actions(over: Partial<SessionProgressActions> = {}): SessionProgressActions {
  return {
    confirmHint: async () => true,
    onMerge: jest.fn().mockResolvedValue({ ok: true }),
    onRefresh: jest.fn(),
    onDismiss: jest.fn(),
    onReviewMockups: jest.fn(),
    onFix: jest.fn().mockResolvedValue(true),
    codeHost: undefined,
    ...over,
  };
}

it.each([
  { pipeline: 'running', mergeable: null, label: 'CI', colorRole: 'signature' },
  { pipeline: 'success', mergeable: true, label: 'Merge', colorRole: 'textMuted' },
  { pipeline: 'failure', mergeable: false, label: 'CI', colorRole: 'attention' },
] as const)('uses $colorRole for $label when the pipeline is $pipeline', async (entry) => {
  const { pipeline, mergeable, label, colorRole } = entry;
  const pr = pull('app', 43, { pipeline, mergeable });
  let color: string | undefined;

  function Progress() {
    color = useUnistyles().theme.colors[colorRole];
    return <SessionProgress view={view({ pullRequests: [pr] })} {...actions()} />;
  }

  await render(<Progress />);

  const lane = screen.getByTestId('progress-lane');
  expect(within(lane).getByText(label)).toHaveStyle({ color });
});

it('distinguishes a completed CI step from a merge that still needs to happen', async () => {
  let colors: ReturnType<typeof useUnistyles>['theme']['colors'] | undefined;

  function Progress() {
    colors = useUnistyles().theme.colors;
    return <SessionProgress view={view({ pullRequests: [pull('app', 43)] })} {...actions()} />;
  }

  await render(<Progress />);

  const bar = within(screen.getByTestId('progress-lane'));
  expect(bar.getByTestId('progress-segment-ci')).toHaveStyle({ backgroundColor: colors?.success });
  expect(bar.getByTestId('progress-segment-merge')).toHaveStyle({
    backgroundColor: colors?.border,
  });
  expect(bar.getByTestId('progress-segment-release')).toHaveStyle({
    backgroundColor: colors?.border,
  });
});

it('merges from the line above the lane, never from the lane itself', async () => {
  const ready = pull('app', 42, { headSha: 'abc123' });
  const handlers = actions();
  await render(<SessionProgress view={view({ pullRequests: [ready] })} {...handlers} />);

  expect(screen.getByText('Ready to merge')).toBeTruthy();
  // Exactly one merge control: the lane carries no buttons.
  const merges = screen.getAllByRole('button', { name: /^Merge pull request/ });
  expect(merges).toHaveLength(1);
  await fireEvent.press(screen.getByRole('button', { name: 'Merge pull request 42 in app' }));
  await screen.findByRole('button', { name: 'Merge pull request 42 in app', busy: false });
  expect(handlers.onMerge).toHaveBeenCalledWith(42, 'app', 'abc123');
});

// Merging adds code to the project: without Code the server refuses it, even
// when the code host would let this person merge.
it('offers no merge to a member without Code in the project', async () => {
  await render(
    <SessionProgress
      view={view({ pullRequests: [pull('app', 42, { viewerCanMerge: true })] })}
      {...actions({ onMerge: undefined })}
    />,
  );
  expect(screen.queryByRole('button', { name: /^Merge pull request/, disabled: false })).toBeNull();
  expect(screen.getByText('No merge access')).toBeTruthy();
});

it('waits instead of offering a merge while permissions load', async () => {
  await render(
    <SessionProgress
      view={view({ pullRequests: [pull('app', 42)] })}
      {...actions({ onMerge: null })}
    />,
  );
  expect(screen.getByText('Checking…')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /^Merge pull request/, disabled: false })).toBeNull();
});

it('shows the retryable merge error until the user refreshes', async () => {
  const message =
    'Pull request checks or mergeability are still being evaluated. Refresh status before merging.';
  const handlers = actions({
    onMerge: jest.fn().mockResolvedValue({ ok: false, retryable: true, message }),
  });
  await render(<SessionProgress view={view({ pullRequests: [pull('app', 42)] })} {...handlers} />);

  await fireEvent.press(screen.getByRole('button', { name: 'Merge pull request 42 in app' }));
  expect(await screen.findByText(message)).toBeTruthy();
  await fireEvent.press(
    screen.getByRole('button', { name: 'Refresh status of pull request 42 in app' }),
  );
  expect(handlers.onRefresh).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(message)).toBeNull();
});

it('shows an open merge question muted and a refusal in the attention color', async () => {
  let muted: string | undefined;
  let attention: string | undefined;
  function Progress({ retryable }: { retryable: boolean }) {
    const { colors } = useUnistyles().theme;
    muted = colors.textMuted;
    attention = colors.attention;
    const onMerge = jest.fn().mockResolvedValue({ ok: false, retryable, message: 'Not merged' });
    return (
      <SessionProgress view={view({ pullRequests: [pull('app', 42)] })} {...actions({ onMerge })} />
    );
  }
  for (const retryable of [true, false]) {
    const rendered = await render(<Progress retryable={retryable} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Merge pull request 42 in app' }));
    expect(await screen.findByText('Not merged')).toHaveStyle({
      color: retryable ? muted : attention,
    });
    await rendered.unmount();
  }
});

it('keeps a refused merge visible until the pull request changes', async () => {
  const onMerge = jest.fn().mockResolvedValue({ ok: false, message: 'Required review missing' });
  await render(
    <SessionProgress view={view({ pullRequests: [pull('app', 42)] })} {...actions({ onMerge })} />,
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Merge pull request 42 in app' }));
  expect(await screen.findByText('Required review missing')).toBeTruthy();
});

it('lists everything waiting for the person, most urgent first, with its own action', async () => {
  const released = pull('app', 41, {
    phase: 'merged',
    pipeline: 'failure',
    checks: { ...checks, failed: 1, successful: 2 },
  });
  const conflict = pull('api', 7, { pipeline: 'unknown', mergeable: false, mergeState: 'dirty' });
  const handlers = actions();
  await render(
    <SessionProgress
      view={view({
        pullRequests: [conflict, released],
        mockups: {
          state: 'pending',
          revision: 1,
          screens: [
            {
              name: 'A',
              attachment: 'a',
              mediaType: 'image/png',
              width: 1,
              height: 1,
              verdict: 'open',
            },
          ],
        },
      })}
      {...handlers}
    />,
  );

  // The failed release leads the line; the rest waits behind "+2".
  expect(screen.getByText('#41 · Release failed')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: /2 more for you/ }));
  const sheet = screen.getByText('For you');
  expect(sheet).toBeTruthy();
  await fireEvent.press(screen.getAllByRole('button', { name: 'Review' }).at(-1)!);
  expect(handlers.onReviewMockups).toHaveBeenCalled();

  await fireEvent.press(screen.getByRole('button', { name: /2 more for you/ }));
  await fireEvent.press(
    screen.getAllByRole('button', { name: 'Ask the agent to fix api #7' }).at(-1)!,
  );
  expect(handlers.onFix).toHaveBeenCalledWith(expect.stringContaining('api #7'));
});

it('groups pull requests by who has to act and hides finished ones on request', async () => {
  const done = pull('docs', 5, {
    phase: 'merged',
    pipeline: 'unknown',
    checks: { ...checks, total: 0, completed: 0, successful: 0 },
  });
  const running = pull('app', 43, { pipeline: 'running', mergeable: null });
  const handlers = actions();
  await render(<SessionProgress {...progress({ pullRequests: [done, running] })} {...handlers} />);

  await fireEvent.press(screen.getByRole('button', { name: /Show progress/ }));
  await fireEvent.press(screen.getByRole('button', { name: 'Show pull requests, 2' }));
  // The unfolded CI step says "Running" too; the groups live in the sheet.
  const list = within(screen.getByTestId('pull-request-list'));
  expect(list.getByText('Running')).toBeTruthy();
  expect(list.getByText('Done')).toBeTruthy();
  const links = list.getAllByRole('link').map((link) => link.props.accessibilityLabel);
  expect(links).toEqual(['Open #43 on GitHub: CI running', 'Open docs #5 on GitHub: Merged']);
  // Only finished pull requests can be hidden.
  expect(screen.queryByRole('button', { name: 'Hide pull request #43' })).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Hide pull request docs #5' }));
  expect(handlers.onDismiss).toHaveBeenCalledWith(done);
});

it('shows a refused merge in the line and in the list alike', async () => {
  const onMerge = jest.fn().mockResolvedValue({ ok: false, message: 'Required review missing' });
  const conflict = pull('api', 7, { pipeline: 'unknown', mergeable: false, mergeState: 'dirty' });
  await render(
    <SessionProgress
      view={view({ pullRequests: [pull('app', 42), conflict] })}
      {...actions({ onMerge })}
    />,
  );
  // The merge leads the line and is listed again in the sheet.
  await fireEvent.press(screen.getByRole('button', { name: /1 more for you/ }));
  const merges = screen.getAllByRole('button', { name: 'Merge pull request 42 in app' });
  expect(merges).toHaveLength(2);
  await fireEvent.press(merges.at(-1)!);
  // One state per pull request: the list's refusal shows in the line as well,
  // and the line no longer offers a second attempt at the same state.
  expect(await screen.findAllByText('Required review missing')).toHaveLength(2);
  expect(onMerge).toHaveBeenCalledTimes(1);
});

it('offers no Fix to someone who may only read the session', async () => {
  const conflict = pull('api', 7, { pipeline: 'unknown', mergeable: false, mergeState: 'dirty' });
  await render(
    <SessionProgress
      view={view({ pullRequests: [conflict] })}
      {...actions({ onFix: undefined })}
    />,
  );
  expect(screen.queryByRole('button', { name: /Ask the agent to fix/ })).toBeNull();
});

it('lets a failed release be hidden like any finished pull request', async () => {
  const released = pull('app', 41, {
    phase: 'merged',
    pipeline: 'failure',
    checks: { ...checks, failed: 1, successful: 2 },
  });
  const handlers = actions();
  await render(<SessionProgress {...progress({ pullRequests: [released] })} {...handlers} />);
  await fireEvent.press(screen.getByRole('button', { name: /Show progress/ }));
  await fireEvent.press(screen.getByRole('button', { name: 'Show pull requests, 1' }));
  await fireEvent.press(screen.getByRole('button', { name: 'Hide pull request #41' }));
  await screen.findByText('Pull requests');
  expect(handlers.onDismiss).toHaveBeenCalledWith(released);
});

it('asks the agent once per pull request state', async () => {
  const conflict = pull('api', 7, {
    pipeline: 'unknown',
    mergeable: false,
    mergeState: 'dirty',
    headSha: 'abc',
  });
  const handlers = actions();
  await render(<SessionProgress view={view({ pullRequests: [conflict] })} {...handlers} />);
  await fireEvent.press(screen.getByRole('button', { name: 'Ask the agent to fix api #7' }));
  await screen.findByRole('button', { name: 'The agent was asked to fix api #7', disabled: true });
  await fireEvent.press(screen.getByRole('button', { name: 'The agent was asked to fix api #7' }));
  expect(handlers.onFix).toHaveBeenCalledTimes(1);
  expect(handlers.onFix).toHaveBeenCalledWith(expect.stringContaining('conflicts with'));
});

it('asks the agent to review a head Verity has no review for, once, instead of offering Merge', async () => {
  const held = pull('app', 42, { headSha: 'd6e900ca392dc170', reviewHead: 'missing' });
  const handlers = actions();
  await render(<SessionProgress view={view({ pullRequests: [held] })} {...handlers} />);
  expect(screen.getByText('#42 · Review missing')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Merge pull request 42 in app' })).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Ask the agent to review #42' }));
  await screen.findByRole('button', { name: 'The agent was asked to review #42', disabled: true });
  await fireEvent.press(screen.getByRole('button', { name: 'The agent was asked to review #42' }));
  expect(handlers.onFix).toHaveBeenCalledTimes(1);
  expect(handlers.onFix).toHaveBeenCalledWith(expect.stringContaining('verity review run'));
});

it('shows a merge the review lock refused as Review missing, not as an error beside the title', async () => {
  const onMerge = jest.fn().mockResolvedValue({
    ok: false,
    reviewMissing: true,
    message: 'The pull request head has no passed Verity review.',
  });
  await render(
    <SessionProgress
      view={view({ pullRequests: [pull('app', 42, { headSha: 'd6e900c' })] })}
      {...actions({ onMerge })}
    />,
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Merge pull request 42 in app' }));
  expect(
    await screen.findByRole('button', {
      name: 'Merge held because pull request 42 in app has no Verity review',
    }),
  ).toBeTruthy();
  expect(screen.queryByText('The pull request head has no passed Verity review.')).toBeNull();
});

it('unfolds to a tapped step and switches between steps like tabs', async () => {
  const pr = pull('app', 42, { pipeline: 'failure', mergeable: false, headSha: 'a1c9e04b7d' });
  await render(
    <SessionProgress
      {...progress({ pullRequests: [pr], branchPullRequest: 42, planning: 'implemented' })}
      {...actions()}
    />,
  );
  expect(screen.queryByTestId('progress-details')).toBeNull();

  await fireEvent.press(screen.getByRole('tab', { name: /^CI,/ }));
  const details = within(screen.getByTestId('progress-details'));
  expect(details.getByText('Failed')).toBeTruthy();
  expect(details.getByText('a1c9e04')).toBeTruthy();
  expect(screen.getByRole('tab', { name: /^CI,/ })).toHaveProp('accessibilityState', {
    selected: true,
  });

  // Another step replaces the details; only one is ever unfolded.
  await fireEvent.press(screen.getByRole('tab', { name: /^Plan,/ }));
  expect(within(screen.getByTestId('progress-details')).getByText('Approved')).toBeTruthy();
  expect(screen.getAllByTestId('progress-details')).toHaveLength(1);
  expect(screen.getByRole('tab', { name: /^CI,/ })).toHaveProp('accessibilityState', {
    selected: false,
  });

  await fireEvent.press(screen.getByRole('button', { name: /Hide progress/ }));
  expect(screen.queryByTestId('progress-details')).toBeNull();
});

it('opens on the current step from the header, also without a pull request', async () => {
  const todo = {
    entries: [
      { content: 'Read the route', status: 'completed' as const },
      { content: 'Add the filter', status: 'in_progress' as const },
    ],
    completed: 1,
    current: 'Add the filter',
  };
  await render(<SessionProgress {...progress({ todo, working: true })} {...actions()} />);

  await fireEvent.press(screen.getByRole('button', { name: /Show progress/ }));
  const details = within(screen.getByTestId('progress-details'));
  expect(details.getByText('Code')).toBeTruthy();
  expect(details.getByText('Add the filter')).toBeTruthy();
  expect(details.getByText('None yet')).toBeTruthy();
  // No pull request, so no row leads to the pull request list.
  expect(screen.queryByRole('button', { name: /Show pull requests/ })).toBeNull();
});

it('asks before following a step link to the code host', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  const confirmHint = jest.fn().mockResolvedValue(false);
  const pr = pull('app', 42, { pipeline: 'failure', mergeable: false });
  await render(
    <SessionProgress
      {...progress({ pullRequests: [pr], branchPullRequest: 42 })}
      {...actions({ confirmHint })}
    />,
  );
  await fireEvent.press(screen.getByRole('tab', { name: /^CI,/ }));
  await fireEvent.press(screen.getByRole('link', { name: 'Open #42' }));
  expect(confirmHint).toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();

  confirmHint.mockResolvedValue(true);
  await fireEvent.press(screen.getByRole('link', { name: 'Open #42' }));
  await Promise.resolve();
  expect(open).toHaveBeenCalledWith(pr.url);
  open.mockRestore();
});

it('stays folded without step details', async () => {
  await render(<SessionProgress view={view({ pullRequests: [pull('app', 42)] })} {...actions()} />);
  expect(screen.queryByRole('tab')).toBeNull();
  expect(screen.queryByRole('button', { name: /Show progress/ })).toBeNull();
});
