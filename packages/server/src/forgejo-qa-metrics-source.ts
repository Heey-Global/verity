import { z } from 'zod';
import type { QAMetricsMerge, QAMetricsWorkflow } from '@verity/store';
import type { ForgeRepoRef } from './forge-provider.js';
import { ForgejoRequestError, type ForgejoTransport } from './forgejo-transport.js';
import {
  FAILED_CONCLUSIONS,
  PULL_REQUEST_EVENTS,
  scanWorkflow,
  type QAMetricsListedRun,
  type QAMetricsSource,
} from './qa-metrics-source.js';

const time = z.string().max(100).nullish();
const runSchema = z.object({
  id: z.number(),
  workflow_id: z.string().max(500),
  event: z.string().max(200),
  status: z.string().max(200),
  commit_sha: z.string().max(200),
  prettyref: z.string().max(2048).nullish(),
  event_payload: z.string().max(1_000_000).nullish(),
  created: time,
  started: time,
  stopped: time,
});
const pullSchema = z.object({
  number: z.number().int().positive(),
  merged: z.boolean().nullish(),
  merged_at: time,
  updated_at: time,
  merge_commit_sha: z.string().max(200).nullish(),
  base: z.object({ ref: z.string().max(2048) }).nullish(),
});
const FINISHED = ['success', 'failure', 'cancelled', 'skipped'];

/** Forgejo writes the zero time for a step that has not happened. */
const when = (value: string | null | undefined): string | null => {
  const parsed = value ? Date.parse(value) : NaN;
  return Number.isFinite(parsed) && parsed > Date.UTC(2000, 0, 1)
    ? new Date(parsed).toISOString()
    : null;
};

function pullRequestOf(payload: string | null | undefined): { number?: number; branch?: string } {
  try {
    const body = JSON.parse(payload ?? '') as {
      number?: unknown;
      pull_request?: { number?: unknown; head?: { ref?: unknown } };
    };
    const number = body.pull_request?.number ?? body.number;
    const branch = body.pull_request?.head?.ref;
    return {
      ...(typeof number === 'number' && Number.isInteger(number) && number > 0 ? { number } : {}),
      ...(typeof branch === 'string' ? { branch: branch.slice(0, 2048) } : {}),
    };
  } catch {
    return {};
  }
}

function toListedRun(run: z.infer<typeof runSchema>): QAMetricsListedRun | undefined {
  const createdAt = when(run.created);
  if (!createdAt) return undefined;
  const completed = FINISHED.includes(run.status);
  // Forgejo records a push to a pull request's branch as `pull_request_sync`.
  const event = run.event === 'pull_request_sync' ? 'pull_request' : run.event;
  const pull = PULL_REQUEST_EVENTS.includes(event) ? pullRequestOf(run.event_payload) : {};
  return {
    runId: String(run.id),
    workflowId: run.workflow_id,
    event,
    branch: pull.branch ?? run.prettyref ?? null,
    sha: run.commit_sha,
    pullRequests: pull.number ? [pull.number] : [],
    // Forgejo runs a run again in place: there is only ever the latest attempt.
    attempt: 1,
    status: completed ? 'completed' : 'pending',
    conclusion: completed ? run.status : null,
    firstConclusion: completed ? run.status : null,
    createdAt,
    startedAt: when(run.started) ?? createdAt,
    completedAt: completed ? (when(run.stopped) ?? null) : null,
  };
}

/**
 * QA's metrics source for a Forgejo repository. Forgejo keeps no attempt
 * history, so a run's first result is its result when QA first saw it finished,
 * and it lists runs newest first without a time filter, so listing stops at the
 * first page that reaches back before `since`.
 */
export function createForgejoQAMetricsSource(
  transport: ForgejoTransport,
  ref: ForgeRepoRef,
): QAMetricsSource {
  const repo = `/repos/${encodeURIComponent(ref.owner)}/${encodeURIComponent(ref.repo)}`;
  const absent = (error: unknown) =>
    error instanceof ForgejoRequestError && [404, 501].includes(error.status);
  return {
    attemptsKnown: false,
    async defaultBranch() {
      return (
        z
          .object({ default_branch: z.string().max(2048).nullish() })
          .parse(await transport.json(repo)).default_branch ?? null
      );
    },
    async runs(since) {
      const runs = new Map<string, QAMetricsListedRun>();
      let complete = false;
      for (let page = 1; page <= 100; page++) {
        let listing: unknown;
        try {
          listing = await transport.json(`${repo}/actions/runs?limit=50&page=${page}`);
        } catch (error) {
          // Older Forgejo versions list no runs: nothing to count, and the gap is recorded.
          if (absent(error)) return { runs: [], complete: false };
          throw error;
        }
        const body = z.object({ workflow_runs: z.array(runSchema).nullish() }).parse(listing);
        const listed = body.workflow_runs ?? [];
        for (const raw of listed) {
          const run = toListedRun(raw);
          if (run && Date.parse(run.createdAt) >= Date.parse(since)) runs.set(run.runId, run);
        }
        const oldest = listed.at(-1);
        // An instance may cap pages below 50: only an empty page ends the list.
        if (
          !listed.length ||
          (oldest && Date.parse(when(oldest.created) ?? '') < Date.parse(since))
        ) {
          complete = true;
          break;
        }
      }
      return { runs: [...runs.values()], complete };
    },
    async details(run) {
      if (!FAILED_CONCLUSIONS.includes(run.conclusion ?? ''))
        return { firstConclusion: run.firstConclusion, failedJobs: [] };
      try {
        const body = z
          .object({
            jobs: z
              .array(
                z.object({
                  name: z.string().max(2048),
                  status: z.string().nullish(),
                  conclusion: z.string().nullish(),
                }),
              )
              .nullish(),
          })
          .parse(
            await transport.json(`${repo}/actions/runs/${encodeURIComponent(run.runId)}/jobs`),
          );
        return {
          firstConclusion: run.firstConclusion,
          failedJobs: [
            ...new Set(
              (body.jobs ?? [])
                .filter((job) => FAILED_CONCLUSIONS.includes(job.conclusion ?? job.status ?? ''))
                .map((job) => job.name),
            ),
          ],
        };
      } catch (error) {
        // Older Forgejo versions do not list a run's jobs.
        if (absent(error)) return { firstConclusion: run.firstConclusion, failedJobs: null };
        throw error;
      }
    },
    async merges(since, base) {
      const merges: QAMetricsMerge[] = [];
      let complete = false;
      for (let page = 1; page <= 20; page++) {
        const pulls = z
          .array(pullSchema)
          .parse(
            await transport.json(
              `${repo}/pulls?state=closed&sort=recentupdate&limit=50&page=${page}`,
            ),
          );
        for (const pull of pulls) {
          const mergedAt = when(pull.merged_at);
          if (
            pull.merged !== false &&
            mergedAt &&
            Date.parse(mergedAt) >= Date.parse(since) &&
            (base === null || pull.base?.ref === base)
          )
            merges.push({ number: pull.number, mergedAt, sha: pull.merge_commit_sha ?? null });
        }
        const oldest = pulls.at(-1);
        if (
          !pulls.length ||
          (oldest && Date.parse(when(oldest.updated_at) ?? '') < Date.parse(since))
        ) {
          complete = true;
          break;
        }
      }
      return { merges, complete };
    },
    async workflows() {
      const workflows = new Map<string, QAMetricsWorkflow>();
      // Forgejo prefers its own directory when both hold workflows.
      for (const directory of ['.forgejo/workflows', '.github/workflows']) {
        if (workflows.size) break;
        let entries: { name: string; path: string; type: string }[];
        try {
          entries = z
            .array(
              z.object({ name: z.string().max(500), path: z.string().max(2048), type: z.string() }),
            )
            .parse(await transport.json(`${repo}/contents/${directory}`));
        } catch (error) {
          if (absent(error)) continue;
          throw error;
        }
        const files = entries.filter(
          (entry) => entry.type === 'file' && /^[\w.-]+\.ya?ml$/u.test(entry.name),
        );
        for (const entry of files.slice(0, 50)) {
          // A file deleted since the directory was listed is not a release workflow.
          let content: unknown = null;
          try {
            content = await transport.json(
              `${repo}/contents/${directory}/${encodeURIComponent(entry.name)}`,
            );
          } catch (error) {
            if (!absent(error)) throw error;
          }
          const file = z
            .object({ content: z.string().nullish(), encoding: z.string().nullish() })
            .nullable()
            .parse(content);
          const scanned =
            file?.encoding === 'base64' && file.content
              ? scanWorkflow(Buffer.from(file.content, 'base64').toString('utf8'))
              : { name: null, releaseTrigger: false };
          workflows.set(entry.name, {
            workflowId: entry.name,
            name: scanned.name ?? entry.name,
            path: `${directory}/${entry.name}`,
            releaseTrigger: scanned.releaseTrigger,
          });
        }
      }
      return [...workflows.values()];
    },
  };
}
