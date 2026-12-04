import { expect, it } from 'vitest';
import type { GitOutput } from './branches.js';
import { createGitHubPrService, type HttpFetch, type HttpResponse } from './github.js';

const ok = (body: unknown): HttpResponse => ({
  ok: true,
  status: 200,
  json: () => Promise.resolve(body),
});
/** Answers the pull request list, its check-runs and its commit statuses in turn. */
function fakeFetch(...responses: HttpResponse[]): { fetch: HttpFetch } {
  let i = 0;
  return {
    fetch: () => Promise.resolve(responses[Math.min(i++, responses.length - 1)]!),
  };
}
const githubRemote: GitOutput = () =>
  Promise.resolve('git@github.com:Example-Org/Example-Repo.git\n');

it('names the failed checks from check-runs and commit statuses, once each', async () => {
  const { fetch } = fakeFetch(
    ok([
      {
        number: 123,
        state: 'open',
        title: 'Names',
        html_url: 'https://github.com/Example-Org/Example-Repo/pull/123',
        head: { sha: 'abc123' },
      },
    ]),
    ok({
      check_runs: [
        { name: 'typecheck', status: 'completed', conclusion: 'failure' },
        { name: 'typecheck', status: 'completed', conclusion: 'timed_out' },
        { name: 'lint', status: 'completed', conclusion: 'success' },
        { name: 'e2e', status: 'completed', conclusion: 'cancelled' },
        { name: 'x'.repeat(300), status: 'completed', conclusion: 'action_required' },
      ],
    }),
    ok({
      statuses: [
        { context: 'ci/external', state: 'error' },
        { context: 'ok', state: 'success' },
      ],
    }),
  );
  const svc = createGitHubPrService({ repoDir: '/r', token: 'tok', git: githubRemote, fetch });
  // The QA case page lists these; a passing or cancelled check named there
  // would send the user to the wrong job.
  expect((await svc.prStatusForBranch('feat/names'))?.failedChecks).toEqual([
    'typecheck',
    'x'.repeat(100),
    'ci/external',
  ]);
});

// Commit statuses are read once every check run has finished, so this one only
// guards that a running check is never named.
it('does not name a check that is still running', async () => {
  const { fetch } = fakeFetch(
    ok([{ number: 124, state: 'open', title: 'Running', head: { sha: 'def456' } }]),
    ok({
      check_runs: [
        { name: 'typecheck', status: 'completed', conclusion: 'failure' },
        { name: 'build', status: 'in_progress', conclusion: null },
      ],
    }),
  );
  const svc = createGitHubPrService({ repoDir: '/r', token: 'tok', git: githubRemote, fetch });
  expect((await svc.prStatusForBranch('feat/running'))?.failedChecks).toEqual(['typecheck']);
});
