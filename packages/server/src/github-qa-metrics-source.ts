import { z } from 'zod';
import type { QAMetricsMerge, QAMetricsWorkflow } from '@verity/store';
import type { ForgeRepoRef } from './forge-provider.js';
import { ForgeObservationError } from './forge-observation-error.js';
import {
  FAILED_CONCLUSIONS,
  scanWorkflow,
  type QAMetricsListedRun,
  type QAMetricsSource,
} from './qa-metrics-source.js';

const runSchema = z.object({
  id: z.number(),
  run_attempt: z.number().int().positive(),
  workflow_id: z.number(),
  event: z.string().max(200),
  head_branch: z.string().max(2048).nullable(),
  head_sha: z.string().max(200),
  status: z.string().max(200).nullable(),
  conclusion: z.string().max(200).nullable(),
  created_at: z.iso.datetime({ offset: true }),
  run_started_at: z.iso.datetime({ offset: true }).nullish(),
  updated_at: z.iso.datetime({ offset: true }),
  pull_requests: z.array(z.object({ number: z.number().int().positive() })).nullish(),
});
const jobSchema = z.object({ name: z.string().max(2048), conclusion: z.string().nullable() });
const pullSchema = z.object({
  number: z.number().int().positive(),
  updated_at: z.iso.datetime({ offset: true }),
  merged_at: z.iso.datetime({ offset: true }).nullable(),
  merge_commit_sha: z.string().max(200).nullish(),
  base: z.object({ ref: z.string().max(2048) }).nullish(),
});

/** Pages GitHub's run search returns at most for one `created` window. */
const SEARCH_LIMIT = 1000;
const DAY = 86_400_000;
/** A search date to the second, as GitHub's `created` qualifier takes it. */
const seconds = (time: number) => new Date(time).toISOString().replace(/\.\d{3}Z$/u, 'Z');

function toListedRun(run: z.infer<typeof runSchema>): QAMetricsListedRun {
  const completed = run.status === 'completed';
  return {
    runId: String(run.id),
    workflowId: String(run.workflow_id),
    event: run.event,
    branch: run.head_branch,
    sha: run.head_sha,
    pullRequests: (run.pull_requests ?? []).map((pull) => pull.number),
    attempt: run.run_attempt,
    status: completed ? 'completed' : 'pending',
    conclusion: completed ? run.conclusion : null,
    // Only the first attempt's own listing tells its result without another read.
    firstConclusion: completed && run.run_attempt === 1 ? run.conclusion : null,
    createdAt: run.created_at,
    startedAt: run.run_started_at ?? run.created_at,
    completedAt: completed ? run.updated_at : null,
  };
}

/**
 * QA's metrics source for a GitHub repository. Every read uses a token minted
 * for that read; responses over 5 MB are refused, every response is validated, and a refused or
 * rate-limited read fails the whole collection so it is retried later rather
 * than stored incomplete.
 */
export function createGitHubQAMetricsSource(
  mint: (ref: ForgeRepoRef) => Promise<string | undefined>,
  fetcher: typeof fetch = fetch,
) {
  return (ref: ForgeRepoRef, now: () => number = Date.now): QAMetricsSource => {
    const repository = `https://api.github.com/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;
    const read = async (path: string, optional = false): Promise<unknown> => {
      // The cached mint renews a token that expires during a long collection.
      const credential = await mint(ref);
      if (!credential) throw new ForgeObservationError('credentials', 'token');
      const response = await fetcher(path ? `${repository}/${path}` : repository, {
        headers: {
          Authorization: `Bearer ${credential}`,
          Accept: 'application/vnd.github+json',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        await response.body?.cancel();
        if (optional && response.status === 404) return null;
        const limited =
          response.status === 429 ||
          (response.status === 403 &&
            (response.headers.get('x-ratelimit-remaining') === '0' ||
              response.headers.has('retry-after')));
        throw new ForgeObservationError(
          limited
            ? 'rate-limit'
            : response.status === 401
              ? 'credentials'
              : response.status === 403
                ? 'forbidden'
                : 'unavailable',
          path.split('?')[0]!,
        );
      }
      const body = await response.text();
      if (body.length > 5_000_000) throw new ForgeObservationError('invalid-response', 'size');
      return JSON.parse(body);
    };
    const runPage = async (from: number, to: number, page: number) =>
      z
        .object({ total_count: z.number(), workflow_runs: z.array(runSchema) })
        .parse(
          await read(
            `actions/runs?per_page=100&page=${page}&created=${encodeURIComponent(
              `${seconds(from)}..${seconds(to)}`,
            )}`,
          ),
        );
    let complete = true;
    /** GitHub's run search stops at 1,000 results; a fuller window is split. */
    const window = async (from: number, to: number): Promise<QAMetricsListedRun[]> => {
      const first = await runPage(from, to, 1);
      // An hour with more runs than one search returns stays incomplete.
      if (first.total_count > SEARCH_LIMIT && to - from <= 3_600_000) complete = false;
      if (first.total_count > SEARCH_LIMIT && to - from > 3_600_000) {
        // GitHub's search compares whole seconds: split on a second boundary.
        const middle = from + Math.floor((to - from) / 2000) * 1000;
        return [...(await window(from, middle)), ...(await window(middle + 1000, to))];
      }
      const runs = [...first.workflow_runs];
      for (
        let page = 2;
        page <= SEARCH_LIMIT / 100 && runs.length < Math.min(first.total_count, SEARCH_LIMIT);
        page++
      ) {
        const next = await runPage(from, to, page);
        if (!next.workflow_runs.length) break;
        runs.push(...next.workflow_runs);
      }
      return runs.map(toListedRun);
    };
    return {
      attemptsKnown: true,
      async defaultBranch() {
        return z.object({ default_branch: z.string().max(2048) }).parse(await read(''))
          .default_branch;
      },
      async runs(since) {
        complete = true;
        const runs = new Map<string, QAMetricsListedRun>();
        const end = now();
        for (let from = Math.floor(Date.parse(since) / 1000) * 1000; from <= end; from += 7 * DAY)
          for (const run of await window(from, Math.min(end, from + 7 * DAY - 1000)))
            runs.set(run.runId, run);
        return { runs: [...runs.values()], complete };
      },
      async details(run) {
        const gone = { firstConclusion: null, failedJobs: null };
        // A run deleted since it was listed has nothing more to tell.
        const firstAttempt =
          run.attempt === 1 ? null : await read(`actions/runs/${run.runId}/attempts/1`, true);
        if (run.attempt > 1 && firstAttempt === null) return gone;
        const firstConclusion =
          run.attempt === 1 ? run.conclusion : runSchema.parse(firstAttempt).conclusion;
        // The jobs of the attempt that failed first: what a pull request tripped on.
        const attempt = FAILED_CONCLUSIONS.includes(firstConclusion ?? '')
          ? 1
          : FAILED_CONCLUSIONS.includes(run.conclusion ?? '')
            ? run.attempt
            : undefined;
        if (attempt === undefined) return { firstConclusion, failedJobs: [] };
        const listing = await read(
          `actions/runs/${run.runId}/attempts/${attempt}/jobs?per_page=100`,
          true,
        );
        if (listing === null) return { firstConclusion, failedJobs: null };
        const body = z.object({ total_count: z.number(), jobs: z.array(jobSchema) }).parse(listing);
        // A matrix of more than 100 jobs: one page cannot say which ones failed.
        if (body.total_count > body.jobs.length) return { firstConclusion, failedJobs: null };
        const jobs = body.jobs;
        return {
          firstConclusion,
          failedJobs: [
            ...new Set(
              jobs
                .filter((job) => FAILED_CONCLUSIONS.includes(job.conclusion ?? ''))
                .map((job) => job.name),
            ),
          ],
        };
      },
      async merges(since, base) {
        const merges: QAMetricsMerge[] = [];
        let complete = false;
        for (let page = 1; page <= 10; page++) {
          const pulls = z
            .array(pullSchema)
            .parse(
              await read(
                `pulls?state=closed&sort=updated&direction=desc&per_page=100&page=${page}`,
              ),
            );
          for (const pull of pulls)
            if (
              pull.merged_at &&
              Date.parse(pull.merged_at) >= Date.parse(since) &&
              (base === null || pull.base?.ref === base)
            )
              merges.push({
                number: pull.number,
                mergedAt: pull.merged_at,
                sha: pull.merge_commit_sha ?? null,
              });
          // Sorted by update: nothing merged since `since` can follow an older update.
          if (pulls.length < 100 || Date.parse(pulls.at(-1)!.updated_at) < Date.parse(since)) {
            complete = true;
            break;
          }
        }
        return { merges, complete };
      },
      async workflows() {
        const listed = z
          .object({
            workflows: z.array(
              z.object({
                id: z.number(),
                name: z.string().max(2048),
                path: z.string().max(2048),
                state: z.string().max(200).nullish(),
              }),
            ),
          })
          .parse(await read('actions/workflows?per_page=100')).workflows;
        const workflows: QAMetricsWorkflow[] = [];
        // A deleted workflow no longer runs; it neither counts nor has a file to read.
        for (const workflow of listed.filter((w) => w.state !== 'deleted').slice(0, 50)) {
          // Dynamic workflows (code scanning, Dependabot) have no file to read.
          let releaseTrigger = false;
          if (/^\.github\/workflows\/[^/]+\.ya?ml$/u.test(workflow.path)) {
            const file = z
              .object({ content: z.string().nullish(), encoding: z.string().nullish() })
              .nullable()
              .parse(
                await read(
                  `contents/${workflow.path.split('/').map(encodeURIComponent).join('/')}`,
                  true,
                ),
              );
            // A file missing from the default branch, or too large to be sent
            // inline, does not count as a release workflow by its trigger.
            releaseTrigger =
              file?.encoding === 'base64' && file.content
                ? scanWorkflow(Buffer.from(file.content, 'base64').toString('utf8')).releaseTrigger
                : false;
          }
          workflows.push({
            workflowId: String(workflow.id),
            name: workflow.name,
            path: workflow.path,
            releaseTrigger,
          });
        }
        return workflows;
      },
    };
  };
}
