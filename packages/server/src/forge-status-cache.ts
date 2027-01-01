import type { PullRequestStatus } from './forge-provider.js';

export interface ForgeStatusIdentity {
  /** Includes credential generation; never put a raw credential in this key. */
  authority: string;
  owner: string;
  repo: string;
}
interface Entry {
  value: PullRequestStatus | null;
  checkedAt: number;
  failures: number;
}

/** Whether a read serves someone looking (a session, a project page) or only
 * the server's own sweep for repairs and notifications. */
export interface ForgeStatusReadOptions {
  background?: boolean;
  /** The head commit the caller has just seen listed for this pull request. A
   * background read whose observation has another head reads again; one whose
   * observation has this head, passing CI and known mergeability keeps it for
   * {@link SETTLED_HEAD_MS}. A failure is left at the usual cadence, since a
   * re-run on the same head is the common next step there. A conflict caused
   * by a moving base branch is therefore seen up to that long later. */
  headSha?: string;
}

/** How seldom background reads (the session sweep, which reads every pull
 * request a session has recorded) read a merged pull request once every run on
 * its merge commit has finished, green or not. It no longer changes on its own: new
 * commits or a new pull request on the branch come from the session's activity,
 * which forgets the observation and reads it again at once. A failed run counts
 * as finished too: on a default branch release and deployment workflows fail
 * regularly, and the merged session cannot act on them, so about half of all
 * merged sessions were re-read every five minutes for as long as they existed.
 * Re-reading cost two GitHub requests each (the head lookup and the merge
 * commit's workflow runs). A closed pull request can be reopened on the forge
 * without any session activity, so it keeps the shorter cadence, as does a merge
 * with runs still pending or with no run registered yet: a failure is reported
 * as soon as one run fails, while others may still run. Workflows that register
 * only after every listed run has finished, a re-run on the merge commit, and a
 * new pull request someone opens on the forge for the branch without any
 * session activity, are seen up to this long late in the overview. The session
 * cache reads through this one without the background mark, so the two do not
 * add up there; the rows of a session quiet for days, which the sweep reads only
 * every half hour itself, can be seen up to an hour late. */
export const SETTLED_MERGED_READ_MS = 30 * 60_000;

/** A merged pull request whose merge commit's runs have all finished. */
export function settledMerge(status: PullRequestStatus): boolean {
  const { checks, pipeline } = status;
  if (status.phase !== 'merged') return false;
  if (pipeline === 'success') return true;
  // A failure is reported as soon as one run fails; only once none is pending
  // is it the merge commit's final result.
  return (
    pipeline === 'failure' &&
    checks.total > 0 &&
    checks.pending === 0 &&
    checks.completed === checks.total
  );
}

/** How long a failed read waits before a viewer's read asks the forge again. */
export const VIEWED_RETRY_MS = 15_000;

/** How long a background read keeps finished CI on a head that has not moved. */
const SETTLED_HEAD_MS = 600_000;

/**
 * How long an observation answers reads before the forge is asked again.
 *
 * The sweep re-reads every branch of every session every 30 s, whether or not
 * anyone looks; with the cadence a viewer gets, a branch without a pull request
 * (5 s) and a quiet open one (30 s) were re-read on every pass, which made the
 * sweep the largest consumer of the forge's API quota. Background reads accept
 * an older answer, except where a repair or notification waits on CI. A viewer's
 * read still decides by the short cadence, so opening a session sees fresh state.
 * Nothing acts on a background answer alone: a repair re-reads its pull request
 * without the mark right before it dispatches, ready notifications follow the
 * session status cache, and a merge names the head commit it was shown.
 */
function freshFor(entry: Entry, background: boolean, headSha?: string): number {
  const { value, failures } = entry;
  // Someone waits for this pull request's Merge: a growing pause would keep it from
  // them for minutes after the forge recovered. The forge's own cooldowns still apply.
  // A finished one has no Merge to wait for and keeps the growing pause.
  if (failures && !background && (value === null || value.phase === 'open')) return VIEWED_RETRY_MS;
  if (failures) return Math.min(300_000, 30_000 * 2 ** Math.min(failures - 1, 4));
  if (!value) return background ? 120_000 : 5_000;
  if (value.phase !== 'open')
    return background && settledMerge(value) ? SETTLED_MERGED_READ_MS : 300_000;
  // QA monitoring lists every open pull request with its head every two minutes
  // and used to re-read the status of each one, which at about four GitHub
  // calls per read made it the largest consumer of the quota.
  if (background && headSha !== undefined) {
    if (value.headSha !== undefined && value.headSha !== headSha) return 0;
    if (
      value.headSha === headSha &&
      value.pipeline === 'success' &&
      value.checks.total > 0 &&
      value.checks.pending === 0 &&
      typeof value.mergeable === 'boolean'
    )
      return SETTLED_HEAD_MS;
  }
  if (value.pipeline === 'running' || value.pipeline === 'pending' || value.checks.total === 0)
    return background ? 30_000 : 15_000;
  return background ? 120_000 : 30_000;
}

/** One repository read serves UI and supervision; stale failures cannot authorize repairs. */
export function createForgeStatusCache(now: () => number = Date.now) {
  const entries = new Map<string, Entry>();
  const pending = new Map<string, Promise<Pick<Entry, 'value' | 'failures'>>>();
  // Branch-scoped invalidations advance an epoch so a read already in flight when
  // its branch was invalidated cannot store its (possibly pre-activity) result.
  const branchEpochs = new Map<string, number>();
  interface ObservationScope {
    generation: object;
    valid: boolean;
    readers: number;
  }
  const scopes = new Map<string, ObservationScope>();
  // Idle scopes can be forgotten; active/queued readers must retain their shared identity.
  const pruneScopes = () => {
    if (scopes.size <= 4096) return;
    for (const [key, scope] of scopes) {
      if (scope.readers > 0) continue;
      scope.valid = false;
      scopes.delete(key);
      const prefix = `${key}:`;
      for (const entry of entries.keys()) if (entry.startsWith(prefix)) entries.delete(entry);
      if (scopes.size <= 4096) break;
    }
  };
  const waiting: (() => void)[] = [];
  let active = 0;
  const acquire = async () => {
    if (active >= 2) await new Promise<void>((resolve) => waiting.push(resolve));
    else active++;
  };
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else active--;
  };
  const scope = (id: ForgeStatusIdentity) =>
    JSON.stringify([id.authority, id.owner.toLowerCase(), id.repo.toLowerCase()]);
  const unknown = (value: PullRequestStatus | null): PullRequestStatus | null => {
    if (!value) return null;
    const result = {
      ...value,
      pipeline: 'unknown' as const,
      observationFailed: true,
      mergeable: null,
      checks: { completed: 0, total: 0, successful: 0, failed: 0, pending: 0 },
    };
    delete result.mergeState;
    return result;
  };
  return {
    async read(
      id: ForgeStatusIdentity,
      branch: string,
      load: (observationScope: object) => Promise<PullRequestStatus | null>,
      reportUnavailable = false,
      { background = false, headSha }: ForgeStatusReadOptions = {},
    ): Promise<PullRequestStatus | null> {
      const scopeKey = scope(id);
      let observation = scopes.get(scopeKey);
      if (!observation) {
        observation = { generation: {}, valid: true, readers: 0 };
        scopes.set(scopeKey, observation);
      }
      const generation = observation;
      // One entry for every reader: kept apart by `reportUnavailable`, the session's
      // status already named a branch's next pull request while its list still
      // had the merged one before it.
      const key = `${scope(id)}:branch:${branch}`;
      const headKey = key.split('\0')[0]!;
      const epoch = branchEpochs.get(headKey) ?? 0;
      const check = ({ value, failures }: Pick<Entry, 'value' | 'failures'>) => {
        if (reportUnavailable && value === null && failures > 0)
          throw new Error('Forge pull request status unavailable');
        return structuredClone(value);
      };
      const running = pending.get(key);
      if (running) return check(await running);
      const previous = entries.get(key);
      if (previous && now() < previous.checkedAt + freshFor(previous, background, headSha))
        return check(previous);
      generation.readers++;
      pruneScopes();
      const read = (async () => {
        let value: PullRequestStatus | null;
        let failures = 0;
        try {
          await acquire();
          try {
            // A mutation may have invalidated this read while it waited for a slot.
            if (!generation.valid) return { value: unknown(previous?.value ?? null), failures: 0 };
            value = await load(generation.generation);
          } finally {
            release();
          }
          if (value?.observationFailed === true) {
            value = unknown(value);
            failures = (previous?.failures ?? 0) + 1;
          }
        } catch {
          value = unknown(previous?.value ?? null);
          failures = (previous?.failures ?? 0) + 1;
        }
        const entry = { value, failures, checkedAt: now() };
        if (!generation.valid) return { value: unknown(value), failures: 0 };
        if ((branchEpochs.get(headKey) ?? 0) !== epoch) return { value, failures: 0 };
        entries.set(key, entry);
        // Bound retained data even when projects or branches disappear.
        while (entries.size > 4096) entries.delete(entries.keys().next().value!);
        return entry;
      })();
      pending.set(key, read);
      try {
        return check(await read);
      } finally {
        if (pending.get(key) === read) pending.delete(key);
        generation.readers--;
        pruneScopes();
      }
    },
    invalidate(id: ForgeStatusIdentity): void {
      const scopeKey = scope(id);
      const observation = scopes.get(scopeKey);
      if (observation) observation.valid = false;
      scopes.delete(scopeKey);
      const prefix = `${scopeKey}:`;
      for (const key of pending.keys()) if (key.startsWith(prefix)) pending.delete(key);
      for (const key of entries.keys()) if (key.startsWith(prefix)) entries.delete(key);
    },
    /**
     * Forget only the given branches of one repository. Activity in one session
     * must not discard every other branch's observation in the same project: that
     * turned each agent tool call into a full re-read of the whole repository.
     */
    invalidateBranches(id: ForgeStatusIdentity, branches: readonly string[]): void {
      const scopeKey = scope(id);
      for (const branch of branches) {
        const branchKey = `${scopeKey}:branch:${branch}`;
        const numbered = new Set(
          [...pending.keys(), ...entries.keys()].filter((key) => key.startsWith(`${branchKey}\0`)),
        );
        const keys = [branchKey, ...numbered];
        const nextEpoch = (branchEpochs.get(branchKey) ?? 0) + 1;
        // Re-insert so the bound below evicts the least recently invalidated branch.
        branchEpochs.delete(branchKey);
        branchEpochs.set(branchKey, nextEpoch);
        for (const key of keys) {
          pending.delete(key);
          entries.delete(key);
        }
      }
      while (branchEpochs.size > 4096) branchEpochs.delete(branchEpochs.keys().next().value!);
    },
  };
}

export function selectBranchStatus(
  values: readonly (PullRequestStatus | null)[],
  forge: 'github' | 'forgejo',
): PullRequestStatus | null {
  const open = values
    .filter((value): value is PullRequestStatus => value?.phase === 'open')
    .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))[0];
  return open ?? (forge === 'forgejo' ? values.find((value) => value !== null) : values[0]) ?? null;
}
