import { shouldShowPullRequest } from './pullRequestVisibility';

it('shows an open PR before dismissal preferences have finished loading', () => {
  // Open PRs cannot be dismissed; waiting for unrelated storage hides a known bar.
  expect(shouldShowPullRequest({ phase: 'open' }, false, false)).toBe(true);
});

it('waits for preferences before showing a terminal PR and respects its dismissal', () => {
  for (const phase of ['merged', 'closed'] as const) {
    expect(shouldShowPullRequest({ phase }, false, false)).toBe(false);
    expect(shouldShowPullRequest({ phase }, true, true)).toBe(false);
    expect(shouldShowPullRequest({ phase }, true, false)).toBe(true);
  }
});

it('does not render a bar when no PR is known', () => {
  expect(shouldShowPullRequest(undefined, true, false)).toBe(false);
});

it('expires completed PRs after seven days while keeping older open PRs visible', () => {
  const now = Date.parse('2026-11-29T12:00:00Z');
  const old = '2026-11-22T12:00:00Z';
  const recent = '2026-11-22T12:00:01Z';
  for (const phase of ['merged', 'closed'] as const) {
    expect(shouldShowPullRequest({ phase, updatedAt: old }, true, false, now)).toBe(false);
    expect(shouldShowPullRequest({ phase, updatedAt: recent }, true, false, now)).toBe(true);
  }
  expect(shouldShowPullRequest({ phase: 'open', updatedAt: old }, true, false, now)).toBe(true);
});

it('uses completion time even if the forge reports a more recent edit', () => {
  const completedAt = '2026-11-21T12:00:00Z';
  const updatedAt = '2026-11-29T11:00:00Z';
  const now = Date.parse('2026-11-29T12:00:00Z');
  expect(shouldShowPullRequest({ phase: 'merged', completedAt, updatedAt }, true, false, now)).toBe(
    false,
  );
});
