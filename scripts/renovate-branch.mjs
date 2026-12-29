// Commits generated files onto a Renovate branch; shared by renovate-notices.mjs and
// renovate-gvisor-pins.mjs. The hosted Renovate app cannot run postUpgradeTasks, so files a
// bump has to regenerate are committed here instead, the way the OTA promotion PR is written:
// through GraphQL, so GitHub signs the commit as the branch ruleset requires, with the head the
// workflow saw as the expected parent so a concurrent Renovate push makes the commit fail
// instead of landing on the wrong base.
//
// The commit is made with the release GitHub App's token, passed as RENOVATE_COMMIT_TOKEN, and
// not with GITHUB_TOKEN. GitHub records a GITHUB_TOKEN commit as a push by github-actions[bot]
// and holds the pull_request runs it starts for manual approval; those held runs carry the
// required check names, so the pull request stayed blocked until a maintainer approved them.
// An app commit starts every pull_request workflow normally, so nothing is dispatched by hand.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** The environment variable that carries the app token the commit is made with. */
const commitTokenVariable = 'RENOVATE_COMMIT_TOKEN';

/** @param {string[]} args @param {{input?: string, token?: string}} [options] */
function gh(args, options = {}) {
  return execFileSync('gh', args, {
    encoding: 'utf8',
    stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'inherit'],
    ...(options.input === undefined ? {} : { input: options.input }),
    ...(options.token === undefined ? {} : { env: { ...process.env, GH_TOKEN: options.token } }),
  });
}

/** @param {string[]} argv @param {string} script */
export function branchArguments(argv, script) {
  const repository = process.env.GITHUB_REPOSITORY;
  if (!repository) throw new Error('GITHUB_REPOSITORY is required');
  const [branch, headSha] = argv;
  if (!branch || !/^[\w./-]+$/.test(branch) || !/^[a-f0-9]{40}$/.test(headSha ?? ''))
    throw new Error(`usage: ${script} <branch> <head-sha>`);
  return { repository, branch, headSha: /** @type {string} */ (headSha) };
}

const mutation =
  'mutation($repository: String!, $branch: String!, $expected: GitObjectID!, $message: String!, $additions: [FileAddition!]!) { createCommitOnBranch(input: { branch: { repositoryNameWithOwner: $repository, branchName: $branch }, expectedHeadOid: $expected, message: { headline: $message }, fileChanges: { additions: $additions } }) { commit { oid signature { isValid } } } }';
/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isRecord = (value) => typeof value === 'object' && value !== null;

/**
 * @template T
 * @param {string} json
 * @param {(value: unknown) => value is T} valid
 * @param {string} what
 * @returns {T}
 */
function parsed(json, valid, what) {
  const value = /** @type {unknown} */ (JSON.parse(json));
  if (!valid(value)) throw new Error(`Unexpected ${what} response: ${json.slice(0, 200)}`);
  return value;
}

/**
 * Commit `paths` as they are in the working tree onto `branch`, whose head must still be
 * `headSha`, then stop the CI runs of the head it replaced. The commit uses the app token in
 * RENOVATE_COMMIT_TOKEN; everything else uses the workflow's own GH_TOKEN.
 * @param {{ repository: string, branch: string, headSha: string, message: string, paths: string[] }} commit
 */
export function commitToBranch({ repository, branch, headSha, message, paths }) {
  // Falling back to GH_TOKEN would bring back the held runs this token exists to avoid.
  const token = process.env[commitTokenVariable];
  if (!token) throw new Error(`${commitTokenVariable} is required`);
  // The body goes through stdin: encoded files can run past 128 KiB, which is more than Linux
  // allows in one argv element, so `-f contents=...` would fail with E2BIG.
  const result = parsed(
    gh(['api', 'graphql', '--input', '-'], {
      token,
      input: JSON.stringify({
        query: mutation,
        variables: {
          repository,
          branch,
          expected: headSha,
          message,
          additions: paths.map((path) => ({
            path,
            contents: readFileSync(path).toString('base64'),
          })),
        },
      }),
    }),
    /** @returns {value is {data: {createCommitOnBranch: {commit: {oid: string, signature: {isValid: boolean}}}}}} */
    (value) => {
      if (!isRecord(value) || !isRecord(value.data) || !isRecord(value.data.createCommitOnBranch))
        return false;
      const commit = value.data.createCommitOnBranch.commit;
      return (
        isRecord(commit) &&
        typeof commit.oid === 'string' &&
        isRecord(commit.signature) &&
        typeof commit.signature.isValid === 'boolean'
      );
    },
    'createCommitOnBranch',
  );
  const commit = result.data.createCommitOnBranch.commit;
  if (!commit.signature.isValid) throw new Error(`Commit ${commit.oid} is not verified`);
  console.log(`Committed ${commit.oid} to ${branch}.`);

  // The pull_request run for the superseded head is still spending a full matrix on a tree
  // that fails the very check just repaired. Stop it; its verdict belongs to a commit the PR
  // no longer points at.
  const runs = parsed(
    gh([
      'api',
      `repos/${repository}/actions/workflows/ci.yml/runs?head_sha=${headSha}&event=pull_request&per_page=100`,
    ]),
    /** @returns {value is {workflow_runs: {id: number, status: string}[]}} */
    (value) =>
      isRecord(value) &&
      Array.isArray(value.workflow_runs) &&
      value.workflow_runs.every(
        (/** @type {unknown} */ run) =>
          isRecord(run) && typeof run.id === 'number' && typeof run.status === 'string',
      ),
    'workflow runs',
  );
  for (const run of runs.workflow_runs) {
    if (run.status === 'completed') continue;
    try {
      gh(['api', '-X', 'POST', `repos/${repository}/actions/runs/${run.id}/cancel`]);
      console.log(`Cancelled superseded CI run ${run.id} for ${headSha}.`);
    } catch {
      // The run can finish between listing and cancellation. The new head has already
      // received its checks, so cancellation cannot affect correctness.
      console.warn(`Could not cancel superseded CI run ${run.id} for ${headSha}.`);
    }
  }
}
