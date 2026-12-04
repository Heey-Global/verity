import { expect, it } from 'vitest';
import type { GitOutput } from './branches.js';
import { createGitHubPrService, type HttpFetch, type HttpResponse } from './github.js';

const githubRemote: GitOutput = () =>
  Promise.resolve('git@github.com:Example-Org/Example-Repo.git\n');

const ok = (body: unknown): HttpResponse => ({ ok: true, status: 200, json: async () => body });
const forbidden: HttpResponse = { ok: false, status: 403, json: async () => ({}) };

/** A GitHub that answers by endpoint and records which ones were asked. */
function github(checkRuns: HttpResponse, statuses: unknown[]) {
  const asked: string[] = [];
  const fetch: HttpFetch = async (url) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/check-runs')) {
      asked.push('check-runs');
      return checkRuns;
    }
    if (path.endsWith('/status')) {
      asked.push('status');
      return ok({ statuses });
    }
    if (path.endsWith('/pulls'))
      return ok([{ number: 5, state: 'open', title: 'Change', head: { sha: 'abc' } }]);
    return ok({ mergeable: null });
  };
  const service = createGitHubPrService({ repoDir: '/r', token: 'tok', git: githubRemote, fetch });
  return { read: () => service.prStatusForBranch('feat/x'), asked };
}

const runs = (...rows: { status: string; conclusion: string | null }[]) => ok({ check_runs: rows });

// Legacy commit statuses come from outside services; most repositories have
// none, and reading them on every poll of running CI spent a charged request
// each time. While a check run is still running they cannot change the result.
it.each([
  ['running', runs({ status: 'in_progress', conclusion: null }), 'running'],
  [
    'running beside a failed one',
    runs({ status: 'completed', conclusion: 'failure' }, { status: 'queued', conclusion: null }),
    'failure',
  ],
])('does not read commit statuses while a check run is %s', async (_state, checkRuns, pipeline) => {
  const { read, asked } = github(checkRuns, [{ state: 'failure' }]);
  expect(await read()).toMatchObject({ pipeline });
  expect(asked).toEqual(['check-runs']);
});

// A failed pull request is what the QA case page and repairs name; an external
// failure beside it must still be listed once the check runs have finished.
it('reads commit statuses once every check run has finished red', async () => {
  const { read, asked } = github(runs({ status: 'completed', conclusion: 'failure' }), [
    { context: 'ci/external', state: 'error' },
  ]);
  expect(await read()).toMatchObject({ pipeline: 'failure', checks: { total: 2, failed: 2 } });
  expect(asked).toEqual(['check-runs', 'status']);
});

// Here the statuses are what stands between green check runs and a merge.
it('reads commit statuses once every check run passed', async () => {
  const { read, asked } = github(runs({ status: 'completed', conclusion: 'success' }), [
    { state: 'pending' },
  ]);
  expect(await read()).toMatchObject({ pipeline: 'running', checks: { total: 2, pending: 1 } });
  expect(asked).toEqual(['check-runs', 'status']);
});

// A repository whose CI reports only through statuses has no check runs, and
// one whose token cannot read check runs has no other signal.
it.each([
  ['has no check runs', runs()],
  ['cannot read check runs', forbidden],
])('reads commit statuses when the repository %s', async (_case, checkRuns) => {
  const { read, asked } = github(checkRuns, [{ state: 'failure' }]);
  expect(await read()).toMatchObject({ pipeline: 'failure' });
  expect(asked).toEqual(['check-runs', 'status']);
});
