import { expect, it, vi } from 'vitest';
import { createGitHubPrService } from './github.js';

const pull = (number: number) => ({
  number,
  state: 'open',
  title: 'Export reviews',
  html_url: `https://github.com/o/r/pull/${String(number)}`,
  head: { sha: `sha${String(number)}` },
});

/** GitHub with pull request 1 on branch `a` and 2 on `b`; `broken` heads answer 503. */
function service(now: () => number, broken: Set<string>) {
  const fetch = vi.fn(async (url: string) => {
    const reply = (status: number, body: unknown) => ({
      ok: status === 200,
      status,
      json: async () => body,
    });
    const sha = /commits\/(sha\d)\//.exec(url)?.[1];
    if (sha !== undefined && broken.has(sha)) return reply(503, null);
    if (url.includes('/check-runs'))
      return reply(200, { check_runs: [{ status: 'completed', conclusion: 'success' }] });
    if (url.includes('/status')) return reply(200, { statuses: [] });
    if (url.includes('head=')) return reply(200, [pull(url.includes('o%3Aa') ? 1 : 2)]);
    return reply(200, { mergeable: true, mergeable_state: 'clean' });
  });
  const prs = createGitHubPrService({
    repoDir: '/r',
    token: 'tok',
    identity: () => Promise.resolve({ owner: 'o', repo: 'r' }),
    fetch,
    now,
  });
  return { fetch, prs };
}

it('names a new pull request whose checks cannot be read', async () => {
  // No answer would read as a branch without a pull request: the session would
  // keep showing an earlier one.
  const { prs } = service(() => 1000, new Set(['sha1']));
  expect(await prs.prStatusForBranch('a')).toMatchObject({
    number: 1,
    phase: 'open',
    pipeline: 'unknown',
    mergeable: null,
    observationFailed: true,
  });
});

it('pauses only that pull request, and reads it again soon', async () => {
  let now = 1000;
  const broken = new Set(['sha1']);
  const { fetch, prs } = service(() => now, broken);
  await prs.prStatusForBranch('a');
  // A repository-wide pause kept healthy pull requests without their Merge button.
  expect(await prs.prStatusForBranch('b')).toMatchObject({ number: 2, mergeable: true });
  const calls = fetch.mock.calls.length;
  expect(await prs.prStatusForBranch('a')).toMatchObject({ number: 1, observationFailed: true });
  expect(fetch).toHaveBeenCalledTimes(calls);
  broken.clear();
  now += 15_000;
  const recovered = await prs.prStatusForBranch('a');
  expect(recovered).toMatchObject({ number: 1, pipeline: 'success', mergeable: true });
  expect(recovered).not.toHaveProperty('observationFailed');
});
