#!/usr/bin/env node
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { captureJson } from './capture-json.mjs';
import { isReleaseBotLogin } from './release-bot-logins.mjs';

export const otaVersionPath = 'apps/mobile/ota/version.txt';
export const otaManifestPath = '.release-please-manifest.mobile-ota.json';
export const otaConfigPath = 'release-please-config.mobile-ota.json';
const versionPattern = /^\d+\.\d+\.\d+$/u;
const shaPattern = /^[a-f0-9]{40}$/u;

/** @param {string} path */
export function otaSourcePath(path) {
  return (
    (/^(?:apps\/mobile|packages\/(?:mobile|events))\//u.test(path) &&
      !/^apps\/mobile\/(?:ota\/|ota-promotion\.json$|version\.txt$|CHANGELOG\.md$)/u.test(path)) ||
    ['package.json', 'package-lock.json'].includes(path)
  );
}

/** @param {string} runtime @param {Array<{tag_name: string, draft: boolean}>} releases */
export function otaReleasePlan(runtime, releases) {
  if (!versionPattern.test(runtime) || !runtime.endsWith('.0'))
    throw new Error('OTA runtime must be a native X.Y.0 version');
  const line = runtime.slice(0, -1);
  const versions = releases
    .filter(
      (release) =>
        (!release.draft || release.tag_name === `mobile-v${runtime}`) &&
        release.tag_name.startsWith(`mobile-v${line}`),
    )
    .map((release) => release.tag_name.slice('mobile-v'.length))
    .filter((version) => versionPattern.test(version))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  if (!versions.includes(runtime))
    throw new Error('The native Staging runtime has no release candidate');
  const baseline = versions.at(-1);
  if (!baseline) throw new Error('No staged native baseline');
  return {
    baseline: `mobile-v${baseline}`,
    version: `${line}${Number(baseline.split('.')[2]) + 1}`,
  };
}

/** Paginated pull request listings with whole pull request objects outgrew
 * execFileSync's default 1 MiB, which failed the job with ENOBUFS. */
const MAX_OUTPUT_BYTES = 256 * 1024 * 1024;
/** @param {string} command @param {string[]} args */
const run = (command, args) =>
  execFileSync(command, args, { encoding: 'utf8', maxBuffer: MAX_OUTPUT_BYTES }).trim();
const repository = () => {
  const value = process.env.GITHUB_REPOSITORY ?? '';
  if (!/^[\w.-]+\/[\w.-]+$/u.test(value)) throw new Error('Invalid GITHUB_REPOSITORY');
  return value;
};
/** @template T @param {string[]} args @returns {T} */
const api = (...args) => /** @type {T} */ (captureJson('gh', ['api', ...args]));
/** @typedef {{tag_name: string, draft: boolean, prerelease: boolean, target_commitish?: string}} Release */
/** @typedef {{number: number, state?: string, merged_at: string | null, merge_commit_sha?: string, base: {ref: string}, head: {ref: string, sha: string}, user?: {login: string}, labels?: Array<{name: string}>}} Pull */

/**
 * The fields the PR checks read, one compact JSON object per line. Release PRs
 * are listed with `state=all`, so the full objects grow with every release and
 * outgrew the 1 MiB output buffer of `execFileSync` (spawnSync ENOBUFS), which
 * failed planning before any PR was checked. `--slurp` cannot be combined with
 * `--jq`, so each page is projected and flattened here instead.
 */
export const pullListingFilter =
  '.[] | {number, state, merged_at, base: {ref: .base.ref}, ' +
  'head: {ref: .head.ref, sha: .head.sha}, user: {login: .user.login}, ' +
  'labels: [(.labels // [])[] | {name}]} | tojson';

/**
 * @param {(command: string, args: string[]) => string} execute
 * @param {string} endpoint
 * @param {string} invalid
 * @returns {Pull[]}
 */
function listPulls(execute, endpoint, invalid) {
  const output = execute('gh', ['api', '--paginate', '--jq', pullListingFilter, endpoint]);
  /** @type {unknown[]} */
  const pulls = output
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => /** @type {unknown} */ (JSON.parse(line)));
  if (pulls.some((pull) => typeof pull !== 'object' || pull === null || Array.isArray(pull)))
    throw new Error(invalid);
  return /** @type {Pull[]} */ (pulls);
}

/**
 * @param {string} runtime
 * @param {string} baseline
 * @param {Release[]} releases
 * @param {(command: string, args: string[]) => string} execute
 */
export function otaPlanningBaseline(runtime, baseline, releases, execute = run) {
  const draft = releases.find((release) => release.tag_name === baseline && release.draft);
  const source = draft
    ? (draft.target_commitish ?? '')
    : execute('git', ['rev-list', '-n', '1', baseline]);
  if (!shaPattern.test(source)) throw new Error('Invalid OTA release baseline');
  execute('git', ['merge-base', '--is-ancestor', source, 'HEAD']);
  if (draft) {
    if (execute('git', ['show', `${source}:apps/mobile/version.txt`]).trim() !== runtime)
      throw new Error('Native draft source does not match the planned runtime');
  }
  if (execute('node', ['scripts/mobile-native-compatibility.mjs', source, 'HEAD'])) return null;
  return source;
}

export const otaReleaseBranch = 'release-please--branches--main--components--mobile-ota';

/**
 * Planning skips a native change, so it never refreshes an open OTA release PR
 * either. That PR stays green and mergeable, and merging it pulls the native
 * change from main into an OTA version that publication can only refuse: the
 * version is consumed on main and stays unpublished until the next native line.
 * Close it instead; the native release PR delivers its changes, and planning
 * opens a fresh OTA PR once that runtime exists. A PR not authored by the
 * release bot is left alone, since closing it is not this workflow's call.
 * @param {(command: string, args: string[]) => string} [execute]
 * @returns {number[]}
 */
export function closeUndeliverableOtaReleasePrs(execute = run) {
  const owner = repository().split('/')[0] ?? '';
  const pulls = listPulls(
    execute,
    `repos/${repository()}/pulls?state=all&base=main&head=${encodeURIComponent(`${owner}:${otaReleaseBranch}`)}&per_page=100`,
    'Invalid OTA release PR listing',
  );
  /** @type {number[]} */
  const closed = [];
  for (const pull of pulls) {
    if (
      !Number.isSafeInteger(pull.number) ||
      pull.number < 1 ||
      pull.base?.ref !== 'main' ||
      pull.head?.ref !== otaReleaseBranch ||
      !isReleaseBotLogin(pull.user?.login)
    ) {
      console.log(
        `Leaving OTA release PR #${String(pull.number)} open: not a release-bot PR from ${otaReleaseBranch} into main.`,
      );
      continue;
    }
    const number = String(pull.number);
    if (
      pull.merged_at ||
      (pull.state === 'closed' &&
        !pull.labels?.some((label) => label.name === 'autorelease: pending-mobile-ota'))
    )
      continue;
    if (pull.state !== 'closed')
      execute('gh', [
        'pr',
        'close',
        number,
        '--repo',
        repository(),
        '--comment',
        'Closed automatically: main gained native mobile changes after this OTA release PR ' +
          'was planned, so merging it would produce an OTA version that cannot be published. ' +
          'The native mobile release PR delivers these changes; OTA planning opens a new ' +
          'release PR once that native runtime reaches Staging.',
      ]);
    // A merge can win the race with close. Its pending label still owns publication.
    /** @type {unknown} */
    const confirmation = JSON.parse(
      execute('gh', ['api', `repos/${repository()}/pulls/${number}`]),
    );
    const confirmed = /** @type {Pull} */ (confirmation);
    if (confirmed.state !== 'closed' || confirmed.merged_at !== null) continue;
    // Include closed pending PRs in the listing so a failed cleanup is retried.
    execute('gh', [
      'pr',
      'edit',
      number,
      '--repo',
      repository(),
      '--remove-label',
      'autorelease: pending-mobile-ota',
    ]);
    closed.push(pull.number);
  }
  return closed;
}

/** @param {string} runtime */
async function plan(runtime) {
  const repo = repository();
  const main = /** @type {{object: {sha: string}}} */ (api(`repos/${repo}/git/ref/heads/main`))
    .object.sha;
  if (main !== run('git', ['rev-parse', 'HEAD'])) {
    console.log('A newer main push owns OTA release planning.');
    return;
  }
  const releases = /** @type {Release[][]} */ (
    api('--paginate', '--slurp', `repos/${repo}/releases?per_page=100`)
  ).flat();
  const next = otaReleasePlan(runtime, releases);
  const baselineSha = otaPlanningBaseline(runtime, next.baseline, releases);
  if (!baselineSha) {
    for (const number of closeUndeliverableOtaReleasePrs())
      console.log(`Closed undeliverable Staging OTA release PR #${number}.`);
    console.log('OTA planning waits for a native candidate containing the pending native changes.');
    return;
  }
  const marker = readFileSync(otaVersionPath, 'utf8').trim();
  if (
    marker.startsWith(runtime.slice(0, -1)) &&
    marker !== next.baseline.slice(8) &&
    marker.localeCompare(next.baseline.slice(8), 'en', { numeric: true }) > 0
  )
    throw new Error('A merged OTA release is not staged yet; recover its publication first');
  const paths = run('git', ['diff', '--name-only', `${baselineSha}..HEAD`]).split('\n');
  if (!paths.some(otaSourcePath)) {
    console.log('No OTA source changes since the last Staging release.');
    return;
  }
  const { GitHub } = await import('release-please');
  const [owner, name] = repo.split('/');
  if (!owner || !name) throw new Error('Invalid repository coordinates');
  const token = process.env.GH_TOKEN;
  if (!token) throw new Error('GH_TOKEN is required for OTA release planning');
  const github = await GitHub.create({ owner, repo: name, token });
  const manifest = await createOtaManifest(github, baselineSha, next.version);
  // The app token behind GH_TOKEN authors the PR, so its pull_request events
  // run CI and Gitleaks on the generated branch without an explicit dispatch.
  const prs = await manifest.createPullRequests();
  for (const pr of prs) {
    if (!pr) continue;
    console.log(`Staging OTA ${next.version}: release PR #${pr.number}`);
  }
}

/**
 * @param {import('release-please').GitHub} github
 * @param {string} baselineSha
 * @param {string} version
 */
export async function createOtaManifest(github, baselineSha, version) {
  const { Manifest, registerPlugin } = await import('release-please');
  const { ManifestPlugin } = await import('release-please/build/src/plugin.js');
  const { TagName } = await import('release-please/build/src/util/tag-name.js');
  const { Version } = await import('release-please/build/src/version.js');
  const { PullRequestBody } = await import('release-please/build/src/util/pull-request-body.js');
  /** @type {import('release-please').GitHub['pullRequestIterator']} */
  const pullRequestIterator = async function* (...args) {
    for await (const pr of github.pullRequestIterator(...args)) {
      if (
        args[1] === 'MERGED' &&
        pr.headBranchName === 'release-please--branches--main--components--mobile-ota' &&
        pr.labels.includes('autorelease: pending-mobile-ota')
      ) {
        const releases = PullRequestBody.parse(pr.body)?.releaseData;
        // An unpublished patch on a retired runtime must not strand the new runtime.
        // Unknown bodies and current/future releases retain the SDK's publication guard.
        if (
          releases?.length &&
          releases.every((release) => {
            const prior = release.version?.toString();
            return (
              prior &&
              versionPattern.test(prior) &&
              `${prior.split('.').slice(0, 2).join('.')}.0`.localeCompare(
                `${version.split('.').slice(0, 2).join('.')}.0`,
                'en',
                { numeric: true },
              ) < 0
            );
          })
        )
          continue;
      }
      yield pr;
    }
  };
  const scopedGithub = new Proxy(github, {
    get(target, property, receiver) {
      if (property === 'pullRequestIterator') return pullRequestIterator;
      return /** @type {unknown} */ (Reflect.get(target, property, receiver));
    },
  });
  // Release Please's root component would otherwise include unrelated server
  // commits, and an apps/mobile component would silently omit shared mobile code.
  registerPlugin(
    'mobile-ota-sources',
    (options) =>
      new (class extends ManifestPlugin {
        /**
         * @override
         * @param {import('release-please/build/src/commit.js').ConventionalCommit[]} commits
         */
        processCommits(commits) {
          return commits.filter((commit) => commit.files?.some(otaSourcePath));
        }
        /**
         * @override
         * @param {Record<string, import('release-please/build/src/strategy.js').Strategy>} strategies
         * @param {Record<string, import('release-please/build/src/commit.js').Commit[]>} _commits
         * @param {Record<string, import('release-please/build/src/release.js').Release>} releases
         */
        preconfigure(strategies, _commits, releases) {
          const strategy = strategies['.'];
          if (!strategy) throw new Error('OTA root release strategy is missing');
          // Sharing mobile-v tags must not overwrite the native release PR branch.
          strategy.getBranchComponent = () => Promise.resolve('mobile-ota');
          const parts = version.split('.').map(Number);
          const prior = `${parts[0]}.${parts[1]}.${Number(parts[2]) - 1}`;
          releases['.'] = {
            tag: new TagName(Version.parse(prior), 'mobile', '-'),
            sha: baselineSha,
            notes: '',
          };
          return Promise.resolve(strategies);
        }
      })(options.github, options.targetBranch, options.repositoryConfig),
  );
  return Manifest.fromManifest(
    scopedGithub,
    'main',
    otaConfigPath,
    otaManifestPath,
    { lastReleaseSha: baselineSha, bootstrapSha: baselineSha },
    undefined,
    version,
  );
}

/** @param {string} patch @returns {string | null} */
export function releasePatchId(patch) {
  const result = execFileSync('git', ['patch-id', '--verbatim'], {
    input: patch,
    encoding: 'utf8',
  })
    .trim()
    .split(/\s+/u)[0];
  return result && shaPattern.test(result) ? result : null;
}

/** @param {string} runtime */
function mergedVersion(runtime) {
  const version = readFileSync(otaVersionPath, 'utf8').trim();
  if (
    !versionPattern.test(version) ||
    !version.startsWith(runtime.slice(0, -1)) ||
    version.endsWith('.0')
  )
    throw new Error('Merged OTA version does not match the published native runtime');
  /** @type {unknown} */
  const manifest = JSON.parse(readFileSync(otaManifestPath, 'utf8'));
  if (!manifest || typeof manifest !== 'object' || !('.' in manifest) || manifest['.'] !== version)
    throw new Error('OTA manifest and version marker differ');
  const commit = run('git', ['log', '-1', '--format=%H', '--', otaVersionPath]);
  const prs = /** @type {Pull[]} */ (api(`repos/${repository()}/commits/${commit}/pulls`));
  /** @param {Pull} pr */
  const trusted = (pr) =>
    Boolean(pr.merged_at) &&
    pr.base.ref === 'main' &&
    pr.head.ref === 'release-please--branches--main--components--mobile-ota' &&
    isReleaseBotLogin(pr.user?.login);
  let pr = prs.find(trusted);
  // Rewritten main history can retain a reviewed release patch under a new SHA.
  // Never infer approval from its version or commit message alone.
  if (!pr) {
    const owner = repository().split('/')[0];
    const pages = /** @type {Pull[][]} */ (
      api(
        '--paginate',
        '--slurp',
        `repos/${repository()}/pulls?state=closed&base=main&head=${owner}:release-please--branches--main--components--mobile-ota&per_page=100`,
      )
    );
    const candidates = pages.flat().filter(trusted);
    pr = candidates.find((candidate) => candidate.merge_commit_sha === commit);
    if (!pr) {
      const actualPatch = run('git', ['show', '--format=', '--no-ext-diff', '--binary', commit]);
      const actualId = releasePatchId(actualPatch);
      pr = candidates.find((candidate) => {
        const checked = /** @type {{content: string}} */ (
          api(`repos/${repository()}/contents/${otaVersionPath}?ref=${candidate.head.sha}`)
        );
        if (Buffer.from(checked.content, 'base64').toString().trim() !== version) return false;
        const reviewedPatch = run('gh', [
          'api',
          `repos/${repository()}/pulls/${candidate.number}`,
          '-H',
          'Accept: application/vnd.github.diff',
        ]);
        return actualId !== null && actualId === releasePatchId(reviewedPatch);
      });
    }
  }
  if (!pr) throw new Error('OTA publication requires a merged Release Please Staging PR');
  const checked = /** @type {{content: string}} */ (
    api(`repos/${repository()}/contents/${otaVersionPath}?ref=${pr.head.sha}`)
  );
  if (Buffer.from(checked.content, 'base64').toString().trim() !== version)
    throw new Error('OTA marker differs from the reviewed release PR');
  return {
    version,
    commit,
    pr: pr.number,
    deferred:
      pr.labels?.some((label) => label.name === 'autorelease: deferred-mobile-ota') ?? false,
    complete: pr.labels?.some((label) => label.name === 'autorelease: tagged-mobile-ota') ?? false,
  };
}

/**
 * A Staging tag proves publication, not that its Production approval survived.
 * Read the candidate at the exact bot-owned PR head instead of trusting a title.
 * @param {string} runtime
 * @param {string} tag
 * @param {string} source
 * @param {(command: string, args: string[]) => string} [execute]
 */
export function hasOtaProductionProposal(runtime, tag, source, execute = run) {
  const branch = `automation/promote-mobile-ota-${runtime}`;
  const pulls = listPulls(
    execute,
    `repos/${repository()}/pulls?state=open&base=main&head=${encodeURIComponent(`${repository().split('/')[0]}:${branch}`)}&per_page=100`,
    'Invalid OTA Production proposal listing',
  );
  if (pulls.length > 1) throw new Error('Ambiguous OTA Production proposals');
  const pull = pulls[0];
  if (!pull) return false;
  if (
    pull.base?.ref !== 'main' ||
    pull.head?.ref !== branch ||
    !shaPattern.test(pull.head.sha) ||
    !isReleaseBotLogin(pull.user?.login)
  )
    throw new Error('OTA Production proposal is not exclusively workflow-owned');
  /** @type {unknown} */
  const rawFile = JSON.parse(
    execute('gh', [
      'api',
      `repos/${repository()}/contents/apps/mobile/ota-promotion.json?ref=${pull.head.sha}`,
    ]),
  );
  const file = /** @type {{content: string}} */ (rawFile);
  /** @type {unknown} */
  const rawCandidate = JSON.parse(Buffer.from(file.content, 'base64').toString());
  const candidate = /** @type {Record<string, unknown>} */ (rawCandidate);
  const artifactTag = `ota-artifact/${tag}/${source}`;
  const record = execute('git', [
    'for-each-ref',
    '--format=%(contents)',
    `refs/tags/${artifactTag}`,
  ]);
  if (!record || execute('git', ['rev-list', '-n', '1', artifactTag]) !== source)
    throw new Error('Staging OTA has no matching immutable artifact reservation');
  /** @type {unknown} */
  const rawArtifact = JSON.parse(record);
  const artifact = /** @type {Record<string, unknown>} */ (rawArtifact);
  if (
    artifact.schema !== 1 ||
    artifact.runtime !== runtime ||
    artifact.tag !== tag ||
    artifact.version !== tag.slice('mobile-v'.length) ||
    artifact.commit !== source ||
    typeof artifact.group !== 'string' ||
    !/^[0-9a-f-]{36}$/u.test(artifact.group)
  )
    throw new Error('Invalid immutable Staging OTA artifact reservation');
  return [
    'schema',
    'runtime',
    'tag',
    'version',
    'commit',
    'group',
    'branch',
    'baseline',
    'channel',
  ].every((key) => candidate[key] === artifact[key]);
}

function detect() {
  const output = process.env.GITHUB_OUTPUT;
  if (!output) throw new Error('GITHUB_OUTPUT is required');
  const version = readFileSync(otaVersionPath, 'utf8').trim();
  if (!versionPattern.test(version)) throw new Error('Invalid OTA version marker');
  const runtime = `${version.split('.').slice(0, 2).join('.')}.0`;
  const nativeVersion = readFileSync('apps/mobile/version.txt', 'utf8').trim();
  if (!versionPattern.test(nativeVersion) || !nativeVersion.endsWith('.0'))
    throw new Error('Invalid native version marker');
  // Replaying an unfinished patch from a retired runtime strands planning on the new line.
  if (runtime !== nativeVersion || version.endsWith('.0')) {
    appendFileSync(output, 'mode=plan\n');
    return;
  }
  const release = /** @type {Release[][]} */ (
    api('--paginate', '--slurp', `repos/${repository()}/releases?per_page=100`)
  )
    .flat()
    .find((release) => release.tag_name === `mobile-v${version}` && !release.draft);
  const merged = mergedVersion(runtime);
  if (release) {
    if (run('git', ['rev-list', '-n', '1', `mobile-v${version}`]) !== merged.commit)
      throw new Error('Published OTA tag differs from its merged release source');
  }
  // New merges must keep planning Staging while delivery's dispatch resumes
  // the latest completed release whose Production proposal was deferred.
  const resume =
    process.env.GITHUB_EVENT_NAME === 'workflow_dispatch' &&
    (merged.deferred ||
      (release?.prerelease && !hasOtaProductionProposal(runtime, release.tag_name, merged.commit)));
  if (release && ((merged.complete && !resume) || !release.prerelease)) {
    if (!merged.complete) complete(String(merged.pr));
    appendFileSync(output, 'mode=plan\n');
  } else {
    appendFileSync(
      output,
      `mode=stage\nversion=${version}\ncommit=${merged.commit}\npr=${merged.pr}\n`,
    );
  }
}

/** @param {string} number @param {boolean} deferred */
function complete(number, deferred = false) {
  if (!/^[1-9]\d*$/u.test(number)) throw new Error('Invalid OTA release PR number');
  run('gh', ['label', 'create', 'autorelease: tagged-mobile-ota', '--color', '0E8A16', '--force']);
  run('gh', [
    'label',
    'create',
    'autorelease: deferred-mobile-ota',
    '--color',
    '0E8A16',
    '--force',
  ]);
  run('gh', [
    'pr',
    'edit',
    number,
    '--remove-label',
    'autorelease: pending-mobile-ota',
    '--add-label',
    'autorelease: tagged-mobile-ota',
    deferred ? '--add-label' : '--remove-label',
    'autorelease: deferred-mobile-ota',
  ]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'plan') await plan(process.argv[3] ?? '');
  else if (process.argv[2] === 'detect') detect();
  else if (process.argv[2] === 'complete')
    complete(process.argv[3] ?? '', process.argv[4] === 'true');
  else throw new Error('Usage: mobile-ota-proposal.mjs plan <runtime> | detect | complete <pr>');
}
