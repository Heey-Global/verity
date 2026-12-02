import type { QAMetricsMerge, QAMetricsRun, QAMetricsWorkflow } from '@verity/store';

/** A run as listed: what the list shows, before any detail read. */
export type QAMetricsListedRun = Omit<QAMetricsRun, 'failedJobs'>;

/**
 * What QA's daily metrics collection reads from a project's forge. GitHub and
 * Forgejo each provide one; both report times as ISO strings and a run's times
 * as the forge's own start and end of the run, so queueing counts as waiting.
 */
export interface QAMetricsSource {
  /** False when the forge overwrites a run that is run again (Forgejo). */
  readonly attemptsKnown: boolean;
  defaultBranch(): Promise<string | null>;
  /**
   * Runs created at or after `since`, in any order. `complete` is false when
   * the forge would not list them all; the missing runs are not read later.
   */
  runs(since: string): Promise<{ runs: QAMetricsListedRun[]; complete: boolean }>;
  /**
   * The first attempt's result and the jobs that failed; `null` fields when the
   * forge does not say, or when the run is gone. Read only for finished runs
   * that were run again or failed.
   */
  details(
    run: QAMetricsListedRun,
  ): Promise<{ firstConclusion: string | null; failedJobs: string[] | null }>;
  /**
   * Pull requests merged into `base` at or after `since`; into any branch when
   * `base` is unknown. `complete` as for {@link runs}.
   */
  merges(
    since: string,
    base: string | null,
  ): Promise<{ merges: QAMetricsMerge[]; complete: boolean }>;
  /** The repository's workflows with what starts them. */
  workflows(): Promise<QAMetricsWorkflow[]>;
}

/** Results that end a run without a pass; a failed run's jobs are worth naming. */
export const FAILED_CONCLUSIONS = ['failure', 'timed_out', 'action_required', 'startup_failure'];

/** Pull request events: their runs are what a pull request waits for. */
export const PULL_REQUEST_EVENTS = ['pull_request', 'pull_request_target', 'merge_group'];

const unquote = (value: string) => value.trim().replace(/^(["'])(.*)\1$/u, '$2');
const uncomment = (line: string) => line.replace(/(^|\s)#.*$/u, '').trimEnd();
const indentOf = (line: string) => line.length - line.trimStart().length;

/**
 * Reads a workflow file's name and whether a tag push or a release event starts
 * it. This is a line scan of the `on:` block, not a YAML parser: it understands
 * the scalar, list and mapping forms workflows use, and a file it cannot read
 * simply does not count as a release workflow by its trigger.
 */
export function scanWorkflow(text: string): { name: string | null; releaseTrigger: boolean } {
  const lines = text.split(/\r?\n/u).map(uncomment);
  let name: string | null = null;
  let releaseTrigger = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line || indentOf(line) > 0) continue;
    const nameMatch = /^name\s*:\s*(.+)$/u.exec(line);
    if (nameMatch && name === null) name = unquote(nameMatch[1]!).slice(0, 200) || null;
    const on = /^(?:on|"on"|'on')\s*:\s*(.*)$/u.exec(line);
    if (!on) continue;
    const inline = on[1]!.trim();
    if (inline) {
      // `release` as an event name, not as part of a branch pattern like `release/*`.
      releaseTrigger ||=
        /(?:^|[[{,\s])["']?release["']?\s*(?:[:,\]}]|$)/u.test(inline) ||
        /\btags\s*:/u.test(inline);
      continue;
    }
    let child: number | undefined;
    let inPush = false;
    for (let j = i + 1; j < lines.length; j++) {
      const inner = lines[j]!;
      if (!inner.trim()) continue;
      const indent = indentOf(inner);
      if (indent === 0) break;
      child ??= indent;
      const content = inner.trim();
      if (indent <= child) {
        const key = /^-?\s*([\w"'-]+)\s*(?::\s*(.*))?$/u.exec(content);
        const event = key ? unquote(key[1]!) : '';
        if (event === 'release') releaseTrigger = true;
        inPush = event === 'push';
        if (inPush && key?.[2] && /\btags\s*:/u.test(key[2])) releaseTrigger = true;
      } else if (inPush && /^["']?tags["']?\s*:/u.test(content)) releaseTrigger = true;
    }
  }
  return { name, releaseTrigger };
}
