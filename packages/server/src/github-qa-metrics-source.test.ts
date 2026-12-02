import { describe, expect, it, vi } from 'vitest';
import { ForgeObservationError } from './forge-observation-error.js';
import { createGitHubQAMetricsSource } from './github-qa-metrics-source.js';

const ref = { owner: 'team', repo: 'app' };
const now = Date.parse('2026-12-02T12:00:00Z');

function apiRun(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    run_attempt: 1,
    workflow_id: 10,
    event: 'pull_request',
    head_branch: 'feature',
    head_sha: `sha${String(id)}`,
    status: 'completed',
    conclusion: 'success',
    created_at: '2026-12-01T10:00:00Z',
    run_started_at: '2026-12-01T10:01:00Z',
    updated_at: '2026-12-01T10:09:00Z',
    pull_requests: [{ number: 4 }],
    ...overrides,
  };
}

/** A fake GitHub answering by path; every call is recorded without the host. */
function github(answer: (path: string) => unknown) {
  const calls: string[] = [];
  const fetcher = vi.fn((url: string | URL) => {
    const path = String(url).replace(/^https:\/\/api\.github\.com\/repos\/team\/app\/?/u, '');
    calls.push(decodeURIComponent(path));
    const body = answer(decodeURIComponent(path));
    return Promise.resolve(
      body instanceof Response ? body : new Response(JSON.stringify(body), { status: 200 }),
    );
  });
  const source = createGitHubQAMetricsSource(
    () => Promise.resolve('token'),
    fetcher as unknown as typeof fetch,
  )(ref, () => now);
  return { source, calls };
}

describe('GitHub QA metrics source', () => {
  it('splits a run window GitHub would cut off at 1,000 results', async () => {
    const { source, calls } = github((path) => {
      const [from, to] = /created=([^&]+)/u.exec(path)![1]!.split('..').map(Date.parse);
      const wide = to! - from! > 86_400_000;
      return {
        total_count: wide ? 1500 : 1,
        workflow_runs: wide ? [] : [apiRun(Math.round(from! / 1000))],
      };
    });
    const { runs, complete } = await source.runs('2026-11-30T12:00:00Z');
    expect(complete).toBe(true);
    expect(
      calls.every((call) => call.startsWith('actions/runs?per_page=100&page=1&created=')),
    ).toBe(true);
    // Two days are too many runs for one search: each half is read on its own.
    expect(calls).toHaveLength(3);
    expect(runs).toHaveLength(2);
    // GitHub's search compares whole seconds.
    expect(calls.every((call) => /created=[^&]*\d{2}Z\.\.[^&]*:\d{2}Z$/u.test(call))).toBe(true);
    expect(runs[0]).toMatchObject({
      workflowId: '10',
      pullRequests: [4],
      status: 'completed',
      firstConclusion: 'success',
      startedAt: '2026-12-01T10:01:00Z',
      completedAt: '2026-12-01T10:09:00Z',
    });
  });

  it('says when an hour holds more runs than one search returns', async () => {
    const { source } = github(() => ({ total_count: 1500, workflow_runs: [apiRun(1)] }));
    const { runs, complete } = await source.runs('2026-12-02T11:30:00Z');
    expect(runs).toHaveLength(1);
    expect(complete).toBe(false);
  });

  it('lists a rerun without guessing its first result', async () => {
    const { source } = github(() => ({
      total_count: 2,
      workflow_runs: [
        apiRun(1, { run_attempt: 2 }),
        apiRun(2, { status: 'in_progress', conclusion: null }),
      ],
    }));
    const { runs } = await source.runs('2026-12-01T00:00:00Z');
    expect(
      runs.map((run) => [run.attempt, run.firstConclusion, run.status, run.completedAt]),
    ).toEqual([
      [2, null, 'completed', '2026-12-01T10:09:00Z'],
      [1, null, 'pending', null],
    ]);
  });

  it('reads a rerun’s first attempt and names the jobs that failed there', async () => {
    const { source, calls } = github((path) =>
      path === 'actions/runs/1/attempts/1'
        ? apiRun(1, { conclusion: 'failure' })
        : {
            total_count: 3,
            jobs: [
              { name: 'Lint', conclusion: 'failure' },
              { name: 'Lint', conclusion: 'failure' },
              { name: 'Test', conclusion: 'success' },
            ],
          },
    );
    const [run] = await github(() => ({
      total_count: 1,
      workflow_runs: [apiRun(1, { run_attempt: 2 })],
    }))
      .source.runs('2026-12-01T00:00:00Z')
      .then((listed) => listed.runs);
    expect(await source.details(run!)).toEqual({
      firstConclusion: 'failure',
      failedJobs: ['Lint'],
    });
    expect(calls).toEqual([
      'actions/runs/1/attempts/1',
      'actions/runs/1/attempts/1/jobs?per_page=100',
    ]);
  });

  it('reads no jobs for a rerun that passed the first time', async () => {
    const { source, calls } = github(() => apiRun(1, { conclusion: 'success' }));
    const details = await source.details({
      runId: '1',
      workflowId: '10',
      event: 'pull_request',
      branch: 'feature',
      sha: 'sha1',
      pullRequests: [],
      attempt: 3,
      status: 'completed',
      conclusion: 'success',
      firstConclusion: null,
      createdAt: '2026-12-01T10:00:00Z',
      startedAt: null,
      completedAt: null,
    });
    expect(details).toEqual({ firstConclusion: 'success', failedJobs: [] });
    expect(calls).toEqual(['actions/runs/1/attempts/1']);
  });

  it('lists merges until updates reach back before the cursor', async () => {
    const pull = (number: number, updated: string, merged: string | null) => ({
      number,
      updated_at: updated,
      merged_at: merged,
      merge_commit_sha: merged ? `m${String(number)}` : null,
      base: { ref: number === 4 ? 'feature' : 'main' },
    });
    const { source, calls } = github((path) =>
      path.endsWith('page=1')
        ? [
            pull(3, '2026-12-02T09:00:00Z', '2026-12-02T08:00:00Z'),
            // Merged into a feature branch: not waiting for a release.
            pull(4, '2026-12-02T09:00:00Z', '2026-12-02T08:30:00Z'),
            pull(2, '2026-12-01T09:00:00Z', null),
            ...Array.from({ length: 96 }, () =>
              pull(1, '2026-12-01T08:00:00Z', '2026-11-20T00:00:00Z'),
            ),
            pull(9, '2026-11-01T00:00:00Z', '2026-11-01T00:00:00Z'),
          ]
        : [],
    );
    expect(await source.merges('2026-11-30T00:00:00Z', 'main')).toEqual({
      merges: [{ number: 3, mergedAt: '2026-12-02T08:00:00Z', sha: 'm3' }],
      complete: true,
    });
    expect(calls).toHaveLength(1);
  });

  it('says when merges reach back further than ten pages', async () => {
    const recent = { updated_at: '2026-12-02T09:00:00Z', merged_at: null };
    const { source, calls } = github(() =>
      Array.from({ length: 100 }, (_, i) => ({ number: i + 1, ...recent })),
    );
    expect((await source.merges('2026-11-30T00:00:00Z', null)).complete).toBe(false);
    expect(calls).toHaveLength(10);
  });

  it('leaves failed jobs unknown when a run has more than one page of them', async () => {
    const { source } = github(() => ({
      total_count: 150,
      jobs: [{ name: 'Lint', conclusion: 'failure' }],
    }));
    const run = (
      await github(() => ({
        total_count: 1,
        workflow_runs: [apiRun(1, { conclusion: 'failure' })],
      })).source.runs('2026-12-01T00:00:00Z')
    ).runs[0]!;
    expect(await source.details(run)).toEqual({ firstConclusion: 'failure', failedJobs: null });
  });

  it('reports a run deleted since it was listed as having no details', async () => {
    const { source } = github(() => new Response('{}', { status: 404 }));
    const run = (
      await github(() => ({
        total_count: 1,
        workflow_runs: [apiRun(1, { run_attempt: 2 })],
      })).source.runs('2026-12-01T00:00:00Z')
    ).runs[0]!;
    expect(await source.details(run)).toEqual({ firstConclusion: null, failedJobs: null });
  });

  it('reads triggers from workflow files and skips dynamic workflows', async () => {
    const file = (text: string) => ({
      content: Buffer.from(text).toString('base64'),
      encoding: 'base64',
    });
    const { source, calls } = github((path) =>
      path.startsWith('actions/workflows')
        ? {
            workflows: [
              { id: 1, name: 'CI', path: '.github/workflows/ci.yml' },
              { id: 2, name: 'Ship', path: '.github/workflows/ship.yaml' },
              { id: 3, name: 'CodeQL', path: 'dynamic/github-code-scanning/codeql' },
            ],
          }
        : path.endsWith('ship.yaml')
          ? file('on:\n  push:\n    tags: ["v*"]\n')
          : file('on: [push, pull_request]\n'),
    );
    expect(await source.workflows()).toEqual([
      { workflowId: '1', name: 'CI', path: '.github/workflows/ci.yml', releaseTrigger: false },
      { workflowId: '2', name: 'Ship', path: '.github/workflows/ship.yaml', releaseTrigger: true },
      {
        workflowId: '3',
        name: 'CodeQL',
        path: 'dynamic/github-code-scanning/codeql',
        releaseTrigger: false,
      },
    ]);
    expect(calls.filter((call) => call.startsWith('contents/'))).toHaveLength(2);
  });

  it('does not count deleted, missing or oversized workflow files as releases', async () => {
    const { source, calls } = github((path) =>
      path.startsWith('actions/workflows')
        ? {
            workflows: [
              { id: 1, name: 'Old', path: '.github/workflows/old.yml', state: 'deleted' },
              { id: 2, name: 'Branch only', path: '.github/workflows/branch.yml', state: 'active' },
              { id: 3, name: 'Huge', path: '.github/workflows/huge.yml', state: 'active' },
            ],
          }
        : path.endsWith('branch.yml')
          ? new Response('{}', { status: 404 })
          : { content: '', encoding: 'none' },
    );
    expect((await source.workflows()).map((w) => [w.workflowId, w.releaseTrigger])).toEqual([
      ['2', false],
      ['3', false],
    ]);
    expect(calls.some((call) => call.includes('old.yml'))).toBe(false);
  });

  it('fails a refused or rate-limited read instead of storing it incomplete', async () => {
    const limited = github(
      () => new Response('{}', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }),
    ).source;
    await expect(limited.defaultBranch()).rejects.toMatchObject({ category: 'rate-limit' });
    const tokenless = createGitHubQAMetricsSource(() => Promise.resolve(undefined), vi.fn())(ref);
    await expect(tokenless.defaultBranch()).rejects.toBeInstanceOf(ForgeObservationError);
  });
});
