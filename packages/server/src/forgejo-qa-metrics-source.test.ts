import { describe, expect, it } from 'vitest';
import { createForgejoQAMetricsSource } from './forgejo-qa-metrics-source.js';
import { ForgejoRequestError, type ForgejoTransport } from './forgejo-transport.js';

/** A fake Forgejo API answering by path; a thrown status stands for a missing endpoint. */
function forgejo(answer: (path: string) => unknown) {
  const calls: string[] = [];
  const transport = {
    json: (path: string) => {
      calls.push(path);
      const body = answer(path.replace('/repos/team/app', ''));
      return typeof body === 'number'
        ? Promise.reject(new ForgejoRequestError(body))
        : Promise.resolve(body);
    },
  } as unknown as ForgejoTransport;
  return { source: createForgejoQAMetricsSource(transport, { owner: 'team', repo: 'app' }), calls };
}

function apiRun(id: number, created: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    workflow_id: 'ci.yml',
    event: 'push',
    status: 'success',
    commit_sha: `sha${String(id)}`,
    prettyref: 'main',
    created,
    started: created,
    stopped: '2026-12-01T11:00:00Z',
    ...overrides,
  };
}

describe('Forgejo QA metrics source', () => {
  it('pages runs newest first and stops once a page reaches before the cursor', async () => {
    const page = (n: number) =>
      Array.from({ length: 50 }, (_, i) =>
        apiRun(n * 100 + i, n === 1 ? '2026-12-01T10:00:00Z' : '2026-11-01T10:00:00Z'),
      );
    const { source, calls } = forgejo((path) => ({
      workflow_runs: page(Number(/page=(\d+)/u.exec(path)![1])),
    }));
    const { runs, complete } = await source.runs('2026-11-30T00:00:00Z');
    expect(runs).toHaveLength(50);
    expect(complete).toBe(true);
    expect(calls).toHaveLength(2);
    expect(source.attemptsKnown).toBe(false);
  });

  it('keeps paging past short pages from an instance with a lower page cap', async () => {
    const { source, calls } = forgejo((path) => {
      const page = Number(/page=(\d+)/u.exec(path)![1]);
      return { workflow_runs: page <= 3 ? [apiRun(page, '2026-12-01T10:00:00Z')] : [] };
    });
    const { runs, complete } = await source.runs('2026-11-30T00:00:00Z');
    expect([runs.length, complete, calls.length]).toEqual([3, true, 4]);
  });

  it('reports no runs, as a gap, where Forgejo has no runs API', async () => {
    expect(await forgejo(() => 404).source.runs('2026-11-30T00:00:00Z')).toEqual({
      runs: [],
      complete: false,
    });
  });

  it('says when more runs remain than it pages through', async () => {
    const { source } = forgejo(() => ({
      workflow_runs: Array.from({ length: 50 }, (_, i) => apiRun(i, '2026-12-01T10:00:00Z')),
    }));
    expect((await source.runs('2026-11-30T00:00:00Z')).complete).toBe(false);
  });

  it('maps statuses, pull requests and the zero time Forgejo writes for unstarted runs', async () => {
    const { source } = forgejo(() => ({
      workflow_runs: [
        apiRun(1, '2026-12-01T10:00:00Z', {
          event: 'pull_request_sync',
          prettyref: 'refs/pull/12/head',
          status: 'failure',
          event_payload: JSON.stringify({ number: 12, pull_request: { head: { ref: 'fix' } } }),
        }),
        apiRun(2, '2026-12-01T10:00:00Z', {
          status: 'waiting',
          started: '0001-01-01T00:00:00Z',
          stopped: '0001-01-01T00:00:00Z',
        }),
      ],
    }));
    const [failed, waiting] = (await source.runs('2026-12-01T00:00:00Z')).runs;
    expect(failed).toMatchObject({
      event: 'pull_request',
      pullRequests: [12],
      branch: 'fix',
      status: 'completed',
      conclusion: 'failure',
      firstConclusion: 'failure',
      completedAt: '2026-12-01T11:00:00.000Z',
    });
    expect(waiting).toMatchObject({
      status: 'pending',
      conclusion: null,
      startedAt: '2026-12-01T10:00:00.000Z',
      completedAt: null,
    });
  });

  it('names failed jobs where Forgejo lists them and leaves them unknown where it does not', async () => {
    const run = (
      await forgejo(() => ({
        workflow_runs: [apiRun(7, '2026-12-01T10:00:00Z', { status: 'failure' })],
      })).source.runs('2026-12-01T00:00:00Z')
    ).runs[0]!;
    const listing = forgejo(() => ({
      jobs: [
        { name: 'lint', status: 'failure' },
        { name: 'test', status: 'success' },
      ],
    }));
    expect(await listing.source.details(run)).toEqual({
      firstConclusion: 'failure',
      failedJobs: ['lint'],
    });
    expect(await forgejo(() => 404).source.details(run)).toEqual({
      firstConclusion: 'failure',
      failedJobs: null,
    });
    await expect(forgejo(() => 500).source.details(run)).rejects.toBeInstanceOf(
      ForgejoRequestError,
    );
  });

  it('reads workflows from its own directory before the GitHub one', async () => {
    const file = (text: string) => ({
      content: Buffer.from(text).toString('base64'),
      encoding: 'base64',
    });
    const entries = (directory: string) => [
      { name: 'release.yml', path: `${directory}/release.yml`, type: 'file' },
      { name: 'README.md', path: `${directory}/README.md`, type: 'file' },
    ];
    const both = forgejo((path) =>
      path === '/contents/.forgejo/workflows'
        ? entries('.forgejo/workflows')
        : path === '/contents/.github/workflows'
          ? entries('.github/workflows')
          : file('name: Release\non:\n  release:\n'),
    );
    expect(await both.source.workflows()).toEqual([
      {
        workflowId: 'release.yml',
        name: 'Release',
        path: '.forgejo/workflows/release.yml',
        releaseTrigger: true,
      },
    ]);
    expect(both.calls.some((call) => call.includes('.github'))).toBe(false);

    const githubOnly = forgejo((path) =>
      path === '/contents/.forgejo/workflows'
        ? 404
        : path === '/contents/.github/workflows'
          ? entries('.github/workflows')
          : file('on: push\n'),
    );
    expect(await githubOnly.source.workflows()).toEqual([
      {
        workflowId: 'release.yml',
        name: 'release.yml',
        path: '.github/workflows/release.yml',
        releaseTrigger: false,
      },
    ]);
  });

  it('lists only pull requests merged since the cursor', async () => {
    const { source } = forgejo(() => [
      {
        number: 3,
        merged: true,
        merged_at: '2026-12-01T10:00:00Z',
        updated_at: '2026-12-01T10:00:00Z',
        merge_commit_sha: 'm3',
      },
      { number: 2, merged: false, merged_at: null, updated_at: '2026-12-01T09:00:00Z' },
      {
        number: 1,
        merged: true,
        merged_at: '2026-11-01T10:00:00Z',
        updated_at: '2026-11-01T10:00:00Z',
      },
    ]);
    expect(await source.merges('2026-11-30T00:00:00Z', null)).toEqual({
      merges: [{ number: 3, mergedAt: '2026-12-01T10:00:00.000Z', sha: 'm3' }],
      complete: true,
    });
  });
});
