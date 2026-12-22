/**
 * Pull requests that only dependency automation ever touched merge without a
 * Verity review (docs/code-review-receipts.md, "Dependency automation").
 *
 * Commit authors prove nothing here: any app that may write contents can
 * create a commit through the code host's API that names another author, and
 * the host signs it alike. Who moved the branch can: the code host records the
 * account that authenticated each ref update. So the proof is the branch's ref
 * history, not its commits.
 */

/** One update of a branch as the code host recorded it. */
export interface BranchMove {
  /** `branch_creation`, `push`, `force_push`, `branch_deletion`, … */
  type: string;
  /** The code host's stable id of the account that moved the branch. */
  actorId: number | null;
  before: string;
  after: string;
}

/**
 * Hosted dependency services whose signing keys no repository holds, so no
 * agent and no workflow can act as them. Deliberately fixed: an account whose
 * key sits in a repository secret (a release app, `github-actions[bot]`) could
 * be driven by a workflow an agent pushes, and would open the lock to it.
 * Ids, not logins, are compared; the logins are for people reading this.
 */
const MERGE_AUTOMATION_ACCOUNTS: readonly { login: string; id: number }[] = [
  { login: 'renovate[bot]', id: 29139614 },
  { login: 'dependabot[bot]', id: 49699333 },
];

const ACCOUNT_IDS = new Set(MERGE_AUTOMATION_ACCOUNTS.map(({ id }) => id));
/** Updates that move a branch; any other kind, known or new, keeps the lock. */
const MOVES = new Set(['branch_creation', 'push', 'force_push']);
const FULL_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

/**
 * Whether only listed automation accounts moved the branch to `head`.
 * `moves` runs newest first and ends with the branch's latest creation; every
 * move must continue the one before it, so a gap in the record counts as an
 * unknown move, never as an innocent one.
 */
export function onlyAutomationMoved(moves: readonly BranchMove[], head: string): boolean {
  const tip = head.toLowerCase();
  if (!FULL_ID.test(tip) || moves.length === 0) return false;
  if (moves[0]!.after.toLowerCase() !== tip) return false;
  if (moves.at(-1)!.type !== 'branch_creation') return false;
  return moves.every(
    (move, index) =>
      move.actorId !== null &&
      ACCOUNT_IDS.has(move.actorId) &&
      MOVES.has(move.type) &&
      (index === 0 || moves[index - 1]!.before.toLowerCase() === move.after.toLowerCase()),
  );
}
