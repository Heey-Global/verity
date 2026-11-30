#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL, URL } from 'node:url';
import { isReleaseBotLogin } from './release-bot-logins.mjs';

const trains = [
  { train: 'backend', component: 'server', path: '.', prefix: 'v' },
  { train: 'mobile', component: 'mobile', path: 'apps/mobile', prefix: 'mobile-v' },
  { train: 'website', component: 'website', path: 'docs/website', prefix: 'website-v' },
];
const shaPattern = /^[a-f0-9]{40}$/;
/** @param {string} command @param {string[]} args */
function execute(command, args) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/** @param {typeof execute} run @param {string[]} args */
function readPullRequests(run, args) {
  try {
    return run('gh', args);
  } catch (error) {
    const stderr = /** @type {{ stderr?: string } | null} */ (error)?.stderr;
    if (!stderr?.includes("invalid character 'u' looking for beginning of value")) throw error;
    // Pagination may have emitted earlier pages before jq failed. Read the
    // entire listing again so no release decision uses partial metadata.
    console.warn('GitHub CLI could not decode a pull request page. Retrying the listing once.');
    return run('gh', args);
  }
}

/**
 * Tags reserve release identities; they do not constitute published releases.
 * @param {'register' | 'check'} mode
 * @param {string} head
 * @param {{repository?: string, run?: typeof execute, train?: string}} [options]
 */
export function registerReleaseTags(mode, head, options = {}) {
  if (!['register', 'check'].includes(mode) || !shaPattern.test(head))
    throw new Error('Invalid release tag registration input');
  const repository = options.repository ?? process.env.GITHUB_REPOSITORY;
  if (!repository || !/^[\w.-]+\/[\w.-]+$/.test(repository))
    throw new Error('Invalid GITHUB_REPOSITORY');
  const run = options.run ?? execute;
  /** @param {string[]} args */
  const git = (args) => run('git', args);
  /** @param {string} sha @param {(typeof trains)[number]} spec */
  const versionAt = (sha, spec) => {
    /** @type {unknown} */
    const raw = JSON.parse(git(['show', `${sha}:.release-please-manifest.${spec.train}.json`]));
    const manifest = /** @type {Record<string, unknown>} */ (raw);
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest))
      throw new Error('Invalid release manifest');
    if (
      spec.train === 'backend' &&
      manifest['.'] !== undefined &&
      manifest['.release/backend'] !== undefined &&
      manifest['.'] !== manifest['.release/backend']
    )
      throw new Error('Conflicting backend release versions');
    const version =
      manifest[spec.path] ?? (spec.train === 'backend' ? manifest['.release/backend'] : undefined);
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version))
      throw new Error(`Invalid ${spec.train} release version at ${sha}`);
    return version;
  };
  const records = readPullRequests(run, [
    'api',
    '--paginate',
    `repos/${repository}/pulls?state=closed&base=main&per_page=100`,
    '--jq',
    '.[] | {merged_at, merge_commit_sha, user: {login: .user.login}, head: {ref: .head.ref}}',
  ])
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      /** @type {unknown} */
      const raw = JSON.parse(line);
      return /** @type {{merged_at: string | null, merge_commit_sha: string, user: {login: string}, head: {ref: string}}} */ (
        raw
      );
    });
  if (options.train && !trains.some((spec) => spec.train === options.train))
    throw new Error('Invalid release train');
  if (mode === 'check' && options.train) throw new Error('Barrier must check all trains');
  /** Only exit 1 means non-ancestry; missing objects and Git failures are errors. */
  const ancestor = (/** @type {string} */ base, /** @type {string} */ tip) => {
    try {
      git(['merge-base', '--is-ancestor', base, tip]);
      return true;
    } catch (error) {
      if (/** @type {{status?: number}} */ (error).status === 1) return false;
      throw error;
    }
  };
  // Fresh PR metadata may reference objects created after checkout.
  let current;
  if (mode === 'register' && options.train) {
    current = run('gh', ['api', `repos/${repository}/git/ref/heads/main`, '--jq', '.object.sha']);
    if (!shaPattern.test(current)) throw new Error('Invalid current main');
    git(['fetch', '--no-tags', 'origin', current]);
    if (!ancestor(head, current)) throw new Error('Invalid current main ancestry');
  }
  const results = [];
  for (const spec of trains.filter((spec) => !options.train || spec.train === options.train)) {
    const version = versionAt(head, spec);
    const tag = `${spec.prefix}${version}`;
    let matches = [];
    const later = [];
    for (const pr of records) {
      if (
        !pr.merged_at ||
        pr.head?.ref !== `release-please--branches--main--components--${spec.component}`
      )
        continue;
      const sha = pr.merge_commit_sha;
      if (!shaPattern.test(sha)) throw new Error('Invalid merged release commit');
      const contained = ancestor(sha, head);
      // The merge barrier retains its immutable-base semantics. Only scoped
      // registration may hand a provably later identity to current Main.
      if (!contained && !(mode === 'register' && options.train)) continue;
      const manifestPath = `.release-please-manifest.${spec.train}.json`;
      // Old release PRs can predate the manifest; absence is not an API failure.
      if (!git(['ls-tree', '--name-only', sha, '--', manifestPath])) continue;
      if (versionAt(sha, spec) !== version) continue;
      if (!isReleaseBotLogin(pr.user?.login)) throw new Error(`Unexpected author for ${tag}`);
      if (contained) matches.push(sha);
      else later.push(sha);
    }
    /** Read remote refs so retries cannot trust stale checkout tags. */
    const remoteTarget = () => {
      const refs = run('git', [
        'ls-remote',
        '--tags',
        'origin',
        `refs/tags/${tag}`,
        `refs/tags/${tag}^{}`,
      ]);
      const parsed = refs
        .split('\n')
        .filter(Boolean)
        .map((line) => line.split(/\s+/));
      return (
        parsed.find((entry) => entry[1] === `refs/tags/${tag}^{}`)?.[0] ??
        parsed.find((entry) => entry[1] === `refs/tags/${tag}`)?.[0]
      );
    };
    let target = remoteTarget();
    if (
      matches.length > 1 &&
      !later.length &&
      target &&
      shaPattern.test(target) &&
      matches.includes(target) &&
      new Set(matches).size === matches.length
    ) {
      // An already registered identity remains authoritative when a release bot
      // later merges an empty duplicate PR. Never infer equivalence from equal
      // version strings or move the tag to the newer merge.
      const registered = target;
      const emptyDuplicates = matches.every((sha) => {
        if (sha === registered) return true;
        if (!ancestor(registered, sha)) return false;
        const parents = git(['rev-list', '--parents', '-n', '1', sha]).split(/\s+/);
        if (parents.length !== 2 || parents[0] !== sha || !shaPattern.test(parents[1]))
          return false;
        return !git(['diff-tree', '--no-commit-id', '--name-only', '-r', parents[1], sha]);
      });
      if (emptyDuplicates) matches = [registered];
    }
    if (matches.length > 1) throw new Error(`Ambiguous merged release identity for ${tag}`);
    if (mode === 'register' && options.train && matches.length + later.length > 1)
      throw new Error(`Ambiguous merged release identity for ${tag}`);
    if (mode === 'register' && options.train && !matches.length && later.length) {
      if (later.length !== 1) throw new Error(`Ambiguous merged release identity for ${tag}`);
      if (
        !current ||
        !ancestor(head, current) ||
        !ancestor(head, later[0]) ||
        !ancestor(later[0], current)
      )
        throw new Error('Invalid superseded release ancestry');
      if (target && target !== later[0])
        throw new Error(`${tag} differs from its merged release commit`);
      // A fresh PR listing and immutable manifest at its merge commit establish
      // the identity. Equal version strings alone never authorize a handoff.
      results.push({ tag, status: 'superseded', head: current });
      continue;
    }
    if (!target) {
      if (mode === 'check')
        throw new Error(
          `Release tag ${tag} is not registered; retry after tag registration completes`,
        );
      if (!matches[0]) throw new Error(`Missing trusted merged release PR for ${tag}`);
      try {
        run('gh', [
          'api',
          '--method',
          'POST',
          `repos/${repository}/git/refs`,
          '-f',
          `ref=refs/tags/${tag}`,
          '-f',
          `sha=${matches[0]}`,
        ]);
      } catch (error) {
        // A concurrent registrar may win; only an identical remote ref is success.
        if (remoteTarget() !== matches[0]) throw error;
      }
      target = remoteTarget();
    }
    if (!target || !shaPattern.test(target)) throw new Error(`Invalid remote release tag ${tag}`);
    if (matches[0] && target !== matches[0]) {
      // Recovery bindings are reviewed repository data, never inferred from a
      // mutable draft. Keep the binding after publication so later CI continues
      // to verify the corrected immutable identity.
      /** @type {unknown} */
      const rawRecoveries = JSON.parse(
        readFileSync(new URL('../.release-source-recoveries.json', import.meta.url), 'utf8'),
      );
      if (!rawRecoveries || typeof rawRecoveries !== 'object' || Array.isArray(rawRecoveries))
        throw new Error('Invalid release source recoveries');
      const recoveries =
        /** @type {Record<string, {original?: unknown, source?: unknown} | undefined>} */ (
          rawRecoveries
        );
      const recovery = recoveries[tag];
      if (
        recovery?.original !== matches[0] ||
        recovery?.source !== target ||
        !ancestor(matches[0], target)
      )
        throw new Error(`${tag} differs from its merged release commit`);
    }
    git(['merge-base', '--is-ancestor', target, head]);
    if (versionAt(target, spec) !== version)
      throw new Error(`${tag} declares a different release version`);
    results.push({ tag, sha: target });
  }
  return results;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2];
  if (mode !== 'register' && mode !== 'check') throw new Error('Expected register or check');
  const results = registerReleaseTags(mode, process.argv[3], { train: process.argv[4] });
  const superseded = results.find((result) => result.status === 'superseded');
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `status=${superseded ? 'superseded' : 'registered'}\nhead=${superseded?.head ?? ''}\n`,
    );
  console.log(JSON.stringify(results));
}
