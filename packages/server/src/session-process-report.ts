import {
  PROCESS_REPORT_KEEP_DAYS,
  type EventStore,
  type ProcessFailureKind,
  type QAMetricsRun,
  type SessionProcessReport,
  type SessionTurnEvent,
} from '@verity/store';
import { TERMINAL_ERROR_KINDS } from '@verity/session';
import { FAILED_CONCLUSIONS } from './qa-metrics-source.js';

/** How a session ended, as far as its process report is concerned. */
export interface SessionEnd {
  outcome: SessionProcessReport['outcome'];
  prNumber: number | null;
  /** When it ended: the merge or close time, or now for a deletion. */
  at: string;
}

/** A failed job's kind by its name; a name that says nothing counts as other. */
export function failureKind(job: string): ProcessFailureKind {
  // Word starts only: "latest" is no test and "freestyle" no lint.
  const name = job.toLowerCase();
  if (/\b(?:lint|eslint|prettier|format|style)/u.test(name)) return 'lint';
  if (/\b(?:test|spec|jest|vitest|e2e)/u.test(name)) return 'test';
  if (/\b(?:build|compile|tsc|typecheck|bundle|docker|image)/u.test(name)) return 'build';
  return 'other';
}

/**
 * A session's numbers at its end (decision 9af64707). Only times and counts:
 * turns from the event log's prompt and turn-ending boundaries, CI from the pull
 * request's stored runs. Nothing from the conversation is read or kept.
 */
export function computeProcessReport(input: {
  sessionId: string;
  projectId: string;
  end: SessionEnd;
  startedAt: string;
  events: SessionTurnEvent[];
  /** The pull request's stored runs and how far they reach; `null` when never collected. */
  ci: { runs: QAMetricsRun[]; asOf: string } | null;
}): SessionProcessReport {
  const endedAt = Date.parse(input.end.at);
  // Turns: a prompt that is not steered into a running turn starts one; a result or error ends it.
  const turns: { start: number; end: number | null }[] = [];
  for (const event of input.events) {
    const at = Date.parse(event.at);
    // A report written late does not count work done after the end.
    if (at > endedAt) break;
    const open = turns.at(-1);
    if (event.type === 'prompt') {
      if (event.steered) continue;
      // A turn cancelled or lost in a crash leaves no result: the next prompt ends it.
      if (open && open.end === null) open.end = at;
      turns.push({ start: at, end: null });
    } else if (
      open &&
      open.end === null &&
      // Adapters also report errors mid-turn; only a turn-ending kind settles it.
      (event.type !== 'error' || TERMINAL_ERROR_KINDS.has(event.kind ?? ''))
    )
      open.end = at;
  }
  let idle = 0;
  for (let i = 1; i < turns.length; i++) {
    const gap = Math.min(turns[i]!.start, endedAt) - (turns[i - 1]!.end ?? turns[i]!.start);
    if (gap > 0) idle += gap;
  }
  // A merge or close after the last turn waited for someone's review; a deletion
  // may come weeks later and says nothing about waiting.
  const last = turns.at(-1)?.end;
  if (input.end.outcome !== 'deleted' && last !== null && last !== undefined && endedAt > last)
    idle += endedAt - last;

  const ci = ciNumbers(input.ci);
  return {
    sessionId: input.sessionId,
    projectId: input.projectId,
    outcome: input.end.outcome,
    prNumber: input.end.prNumber,
    sessionStartedAt: input.startedAt,
    prOpenedAt: ci.prOpenedAt,
    endedAt: new Date(endedAt).toISOString(),
    turns: turns.length,
    idleSeconds: idle / 1000,
    ciAsOf: ci.ciAsOf,
    ciRuns: ci.ciRuns,
    ciFailures: ci.ciFailures,
    failureKinds: ci.failureKinds,
    reworkRounds: ci.reworkRounds,
    ciWaitSeconds: ci.ciWaitSeconds,
  };
}

/** A report's CI part: what can be completed once runs from before the end are collected. */
export type ProcessCi = Pick<
  SessionProcessReport,
  | 'prOpenedAt'
  | 'ciAsOf'
  | 'ciRuns'
  | 'ciFailures'
  | 'failureKinds'
  | 'reworkRounds'
  | 'ciWaitSeconds'
>;

/** CI numbers from a pull request's stored runs; all zero and unknown without a collection. */
export function ciNumbers(input: { runs: QAMetricsRun[]; asOf: string } | null): ProcessCi {
  const runs = input?.runs ?? [];
  const failed = (run: QAMetricsRun) =>
    FAILED_CONCLUSIONS.includes(run.firstConclusion ?? '') ||
    FAILED_CONCLUSIONS.includes(run.conclusion ?? '');
  const failureKinds: Record<ProcessFailureKind, number> = { lint: 0, test: 0, build: 0, other: 0 };
  for (const run of runs.filter(failed)) {
    const kinds = new Set((run.failedJobs ?? []).map(failureKind));
    if (!kinds.size) kinds.add('other');
    for (const kind of kinds) failureKinds[kind] += 1;
  }
  const revisions = new Map<string, QAMetricsRun[]>();
  for (const run of runs) revisions.set(run.sha, [...(revisions.get(run.sha) ?? []), run]);
  let ciWait: number | null = null;
  for (const revision of revisions.values()) {
    // A revision with a run still going has no end to measure yet.
    if (revision.some((run) => run.status !== 'completed')) continue;
    const ran = revision.filter(
      (run) =>
        !['cancelled', 'skipped'].includes(run.conclusion ?? '') &&
        run.startedAt &&
        run.completedAt,
    );
    if (!ran.length) continue;
    const start = Math.min(...ran.map((run) => Date.parse(run.startedAt!)));
    const end = Math.max(...ran.map((run) => Date.parse(run.completedAt!)));
    if (end >= start) ciWait = (ciWait ?? 0) + (end - start) / 1000;
  }
  const opened = runs.length
    ? new Date(Math.min(...runs.map((run) => Date.parse(run.createdAt)))).toISOString()
    : null;
  return {
    prOpenedAt: opened,
    ciAsOf: input?.asOf ?? null,
    ciRuns: runs.length,
    ciFailures: runs.filter(failed).length,
    failureKinds,
    reworkRounds: Math.max(0, revisions.size - 1),
    ciWaitSeconds: ciWait,
  };
}

/**
 * Writes a session's process report once: the first merge or close seen wins,
 * later ones (a cache refilled after a restart, the deletion of a merged
 * session) do nothing; a report from a deletion that did not go through is
 * replaced by the real end. Only sessions of GitHub and Forgejo projects get one.
 */
export async function writeSessionProcessReport(
  store: Pick<EventStore, 'getProject' | 'processReports' | 'qaMetrics'>,
  session: { sessionId: string; projectId: string | null },
  end: SessionEnd,
): Promise<boolean> {
  // An end older than retention would be pruned as soon as it was written.
  if (Date.now() - Date.parse(end.at) > PROCESS_REPORT_KEEP_DAYS * 86_400_000) return false;
  if (session.projectId === null || (await store.processReports.settled(session.sessionId)))
    return false;
  const project = await store.getProject(session.projectId);
  if (!project || !['github', 'forgejo'].includes(project.kind ?? 'github')) return false;
  const timeline = await store.processReports.timeline(session.sessionId);
  // A pull request that ended before the session started is not its work.
  if (!timeline || Date.parse(end.at) < Date.parse(timeline.startedAt)) return false;
  const ci = await collectedCi(store, project.id, end.prNumber, end.at);
  return store.processReports.write(
    computeProcessReport({
      sessionId: session.sessionId,
      projectId: project.id,
      end,
      startedAt: timeline.startedAt,
      events: timeline.events,
      ci,
    }),
  );
}

/**
 * How a session ends when it is deleted before its pull request was seen
 * merged or closed: with the pull request its default repository recorded.
 */
export async function deletionEnd(
  store: Pick<EventStore, 'listSessionRepositoryWorkspaces'>,
  session: { sessionId: string; projectId: string | null },
  now = Date.now(),
): Promise<SessionEnd> {
  const workspaces =
    session.projectId === null
      ? []
      : await store.listSessionRepositoryWorkspaces(session.sessionId);
  const recorded = workspaces.find(
    (workspace) => workspace.repositoryId === `default:${session.projectId ?? ''}`,
  )?.pullRequest as { number?: unknown } | null | undefined;
  const number = recorded?.number;
  return {
    outcome: 'deleted',
    prNumber: typeof number === 'number' && Number.isInteger(number) ? number : null,
    at: new Date(now).toISOString(),
  };
}

/** The runs QA's metrics collected for a pull request; `null` when the project never was. */
async function collectedCi(
  store: Pick<EventStore, 'qaMetrics'>,
  projectId: string,
  prNumber: number | null,
  endedAt: string,
): Promise<{ runs: QAMetricsRun[]; asOf: string } | null> {
  const state = await store.qaMetrics.state(projectId);
  // A collection with gaps is no complete account of the runs until then; a run
  // still going has no result yet, and a failed run whose jobs are unread would
  // be filed under "other" for good.
  const pending =
    prNumber !== null &&
    (await store.qaMetrics.detailPending(projectId, prNumber, new Date(endedAt)));
  const asOf = pending || state?.error?.startsWith('limited:') ? null : state?.collectedAt;
  if (!asOf) return null;
  const runs = prNumber === null ? [] : await store.qaMetrics.pullRequestRuns(projectId, prNumber);
  // Like turns, CI counts until the end: a pull request left open after a deletion goes on.
  return { runs: runs.filter((run) => Date.parse(run.createdAt) <= Date.parse(endedAt)), asOf };
}

/**
 * Completes the CI numbers of reports written before the runs up to their end
 * were collected. Called after each collection of the project; the outcome and
 * times of a report stay as written.
 */
export async function refreshProcessReportCi(
  store: Pick<EventStore, 'qaMetrics' | 'processReports'>,
  projectId: string,
): Promise<void> {
  for (const report of await store.processReports.awaitingCi(projectId)) {
    const ci = await collectedCi(store, projectId, report.prNumber, report.endedAt);
    if (ci) await store.processReports.updateCi(report, ciNumbers(ci));
  }
}
