// Imported by source path, not as `@verity/events`, the way every other test in
// this directory reaches across packages. `scripts/` is outside the workspace
// packages, so the bare specifier resolves through `node_modules` to the
// package's `dist/` — which the lint job never builds, leaving the type
// unresolved — and in a session worktree that symlink points at the main
// checkout rather than at the tree under test.
import { CODE_REVIEW_SYSTEM_PROMPT } from '../packages/events/src/code-review.js';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const seedHookPath = 'agent-seed/hooks/pre-push';
const shippedHookPath = 'features/verity-sandbox-toolkit/agent-seed/hooks/pre-push';
const seedLocalChecksPath = 'agent-seed/bin/verity-local-checks';
const shippedLocalChecksPath = 'features/verity-sandbox-toolkit/agent-seed/bin/verity-local-checks';
const hook = fileURLToPath(new URL(`../${seedHookPath}`, import.meta.url));
const shippedHook = fileURLToPath(new URL(`../${shippedHookPath}`, import.meta.url));
const localChecks = fileURLToPath(new URL(`../${seedLocalChecksPath}`, import.meta.url));
const tempRoots: string[] = [];

/**
 * Git in these fixtures must not inherit the sandbox's own configuration. A
 * global `core.hooksPath` (the installed seed hooks), `commit.gpgsign` (the
 * Verity signing broker) or `init.templateDir` would make the outcome depend on
 * the container rather than on the hook under test — and the seed `pre-commit`
 * in particular would drag gitleaks into a test about a pre-push message.
 */
const hermeticGit = {
  GIT_AUTHOR_NAME: undefined,
  GIT_COMMITTER_NAME: undefined,
  VERITY_TURN_CAPABILITY: undefined,
  GIT_AUTHOR_EMAIL: undefined,
  GIT_COMMITTER_EMAIL: undefined,
  GIT_CONFIG_COUNT: undefined,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
};

function git(args: string[]): string {
  return execFileSync('git', args, {
    encoding: 'utf8',
    env: { ...process.env, ...hermeticGit },
  });
}

function emptyRepo(): string {
  const repo = mkdtempSync(join(tmpdir(), 'verity-pre-push-'));
  tempRoots.push(repo);
  git(['init', '-q', repo]);
  git(['-C', repo, 'checkout', '-q', '-b', 'test/pre-push']);
  return repo;
}

function repoWith(packageJson: string): string {
  const repo = emptyRepo();
  writeFileSync(join(repo, 'package.json'), packageJson);
  return repo;
}

/** An empty commit on the current branch. An identity is required and there is no
 *  global config to take one from, so it is pinned here; signing and hook path are
 *  pinned as well, redundantly with {@link hermeticGit}, because a commit that
 *  reaches the signing broker or the seed hooks is the failure worth being loud
 *  about. */
function commit(repo: string, subject: string): string {
  git([
    '-C',
    repo,
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'user.name=Test',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'core.hooksPath=/dev/null',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    subject,
  ]);
  return git(['-C', repo, 'rev-parse', 'HEAD']).trim();
}

/** A stand-in for `verity-secret-scan` that passes everything, so a test about the
 *  review gate does not also need gitleaks on PATH. The hook takes this path from
 *  `VERITY_SECRET_SCAN_BIN` before any other resolution.
 *
 *  Kept in its own directory rather than inside the repository under test: the
 *  repository is the system under test, and an untracked file in its working tree
 *  is exactly the kind of state a future hook check could branch on. */
function passingSecretScan(): string {
  const dir = mkdtempSync(join(tmpdir(), 'verity-secret-scan-'));
  tempRoots.push(dir);
  const stub = join(dir, 'secret-scan-stub');
  writeFileSync(stub, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  return stub;
}

function runHook(
  cwd: string,
  opts: {
    path?: string;
    env?: Record<string, string>;
    input?: string;
    dependencyHelper?: boolean;
  } = {},
): ReturnType<typeof spawnSync> {
  // Isolate dependency preparation from the registry while exercising the real hook.
  const fixtureSeed = mkdtempSync(join(tmpdir(), 'verity-hook-seed-'));
  tempRoots.push(fixtureSeed);
  mkdirSync(join(fixtureSeed, 'hooks'));
  mkdirSync(join(fixtureSeed, 'bin'));
  const fixtureHook = join(fixtureSeed, 'hooks/pre-push');
  writeFileSync(
    fixtureHook,
    readFileSync(hook, 'utf8').replace('/opt/agent-seed/bin/$name', `${fixtureSeed}/missing/$name`),
    { mode: 0o755 },
  );
  for (const name of ['verity-review-base.sh', 'verity-local-checks']) {
    symlinkSync(
      fileURLToPath(new URL(`../agent-seed/bin/${name}`, import.meta.url)),
      join(fixtureSeed, 'bin', name),
    );
  }
  if (opts.dependencyHelper !== false)
    writeFileSync(
      join(fixtureSeed, 'bin/verity-dependencies'),
      `#!/bin/sh
if [ -n "$VERITY_TEST_TIMEOUT" ]; then
  echo "$1" >> .attempts
  echo "broker unavailable" >&2
  if [ "$VERITY_TEST_TIMEOUT" = legacy ]; then
    echo "Reused dependency age verification failed or was interrupted; checks remain blocked." >&2
    exit 1
  fi
  exit 2
fi
if [ "$1" = install ]; then
  echo install >> .install-log
  if [ "$VERITY_TEST_INSTALL_FAIL" = 1 ]; then
    echo "Retry after storage capacity is restored." >&2
    exit 1
  fi
  [ "$VERITY_TEST_INSTALL_NOT_READY" != 1 ] || exit 0
  mkdir -p node_modules
  touch node_modules/.fixture-ready
fi
[ -f node_modules/.fixture-ready ] || [ -f node_modules/.package-lock.json ]
`,
      { mode: 0o755 },
    );
  return spawnSync(fixtureHook, [], {
    cwd,
    encoding: 'utf8',
    input: opts.input,
    env: {
      ...process.env,
      ...hermeticGit,
      // A copied hook cannot rely on a globally installed seed scanner in CI.
      VERITY_SECRET_SCAN_BIN: passingSecretScan(),
      PATH: opts.path ?? process.env.PATH,
      ...opts.env,
    },
  });
}

/** A PATH holding only the named commands, so a test can take one away. */
function restrictedPath(repo: string, commands: string[]): string {
  const bin = join(repo, 'bin');
  mkdirSync(bin);
  for (const command of commands) {
    const source = execFileSync('/usr/bin/env', ['sh', '-c', `command -v ${command}`], {
      encoding: 'utf8',
    }).trim();
    symlinkSync(source, join(bin, command));
  }
  return bin;
}

/** The operator's "skip lint/format for this session" answer, recorded the way the
 *  hook's banner tells the agent to record it. */
function skipLocalChecks(repo: string): void {
  execFileSync(localChecks, ['skip'], {
    cwd: repo,
    env: { ...process.env, ...hermeticGit },
    stdio: 'ignore',
  });
}

/** A repository where the review gate is reachable and has un-reviewed work, so a
 *  test about an earlier gate can prove the hook got PAST it rather than merely
 *  that it did not print one particular message. */
function repoWithPendingReview(packageJson?: string): string {
  const repo = emptyRepo();
  if (packageJson !== undefined) writeFileSync(join(repo, 'package.json'), packageJson);
  commit(repo, 'base');
  git(['-C', repo, 'branch', 'review-base']);
  commit(repo, 'un-reviewed work');
  return repo;
}

const reviewEnv = () => ({
  VERITY_SECRET_SCAN_BIN: passingSecretScan(),
  VERITY_CODE_REVIEW_BASE_REF: 'review-base',
});

afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('pre-push lint gate', () => {
  it('blocks a package repository when node is unavailable', () => {
    const repo = repoWith('{"scripts":{"lint":"eslint ."}}');
    const bin = restrictedPath(repo, ['env', 'bash', 'git']);

    const result = runHook(repo, { path: bin });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('package.json exists but node is unavailable');
  });

  it('blocks an invalid package.json', () => {
    const result = runHook(repoWith('{invalid'));

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('package.json is unreadable or invalid');
  });

  /**
   * Missing npm and missing node_modules used to share one banner. They are
   * different situations: nobody chose to leave npm out of the image, so that
   * stays a provisioning block, while node_modules is absent in every fresh
   * worktree by design and must be prepared automatically before running checks.
   */
  it('still blocks as a provisioning bug when npm is unavailable', () => {
    const repo = repoWith('{"scripts":{"lint":"eslint ."}}');
    const bin = restrictedPath(repo, ['env', 'bash', 'git', 'node', 'cat', 'head', 'tr', 'grep']);

    const result = runHook(repo, {
      path: bin,
      env: { VERITY_SECRET_SCAN_BIN: passingSecretScan() },
    });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('PUSH BLOCKED - npm unavailable');
    expect(result.stderr).not.toContain('dependencies are not installed');
  });

  it('starts its helpers without the GIT_DIR git exports to hooks in a session worktree', () => {
    // In a linked worktree that GIT_DIR points into the repository every session shares.
    // A helper that inherits it and runs `git init` with a work tree of its own writes
    // core.worktree into the shared config, re-pointing the main checkout for everyone.
    const repo = repoWithPendingReview();
    const session = join(repo, '.verity-sessions', 'agent-hook');
    git(['-C', repo, 'worktree', 'add', '-q', '-b', 'hook-session', session]);
    writeFileSync(
      join(session, 'package.json'),
      '{"scripts":{"lint":"echo \\"helper GIT_DIR=${GIT_DIR:-unset} index=${GIT_INDEX_FILE:-unset}\\" >&2"}}',
    );
    const adminDir = git(['-C', session, 'rev-parse', '--absolute-git-dir']).trim();
    const result = runHook(session, {
      env: { ...reviewEnv(), GIT_DIR: adminDir, GIT_INDEX_FILE: join(adminDir, 'index') },
    });
    expect(result.stderr).toContain('helper GIT_DIR=unset index=unset');
    // Still the session's own repository: the review gate saw the session branch.
    expect(result.stderr).toContain('pre-push code review required');
  });

  it('automatically installs once and runs checks before the review gate', () => {
    const repo = repoWithPendingReview('{"scripts":{"lint":"echo checked >&2"}}');
    const result = runHook(repo, { env: reviewEnv() });
    expect(result.stderr).toContain('checked');
    expect(result.stderr).toContain('pre-push code review required');
    expect(readFileSync(join(repo, '.install-log'), 'utf8')).toBe('install\n');
    runHook(repo, { env: reviewEnv() });
    expect(readFileSync(join(repo, '.install-log'), 'utf8')).toBe('install\n');
  });

  it.each([false, true])(
    'blocks when the managed helper is missing, with existing modules: %s',
    (withModules) => {
      const repo = repoWithPendingReview('{"scripts":{"lint":"echo SHOULD_NOT_RUN >&2"}}');
      if (withModules) {
        mkdirSync(join(repo, 'node_modules'));
        writeFileSync(join(repo, 'node_modules/.package-lock.json'), '{"packages":{}}');
      }
      const bin = restrictedPath(repo, [
        'env',
        'bash',
        'git',
        'node',
        'npm',
        'cat',
        'head',
        'tr',
        'grep',
      ]);
      rmSync(join(bin, 'npm'));
      writeFileSync(
        join(bin, 'npm'),
        `#!/bin/sh\nprintf '%s\\n' "$*" >> "$VERITY_TEST_NPM_LOG"\nexit 1\n`,
        { mode: 0o755 },
      );
      const result = runHook(repo, {
        path: bin,
        env: { ...reviewEnv(), VERITY_TEST_NPM_LOG: join(repo, '.npm-log') },
        dependencyHelper: false,
      });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain('dependency helper missing');
      expect(result.stderr).not.toContain('SHOULD_NOT_RUN');
      expect(result.stderr).not.toContain('pre-push code review required');
      expect(() => readFileSync(join(repo, '.install-log'))).toThrow();
      expect(() => readFileSync(join(repo, '.npm-log'))).toThrow();
    },
  );

  it.each(['current', 'legacy'])(
    'does not repeat a timed-out dependency verification through install (%s)',
    (version) => {
      const repo = repoWithPendingReview('{"scripts":{"lint":"echo SHOULD_NOT_RUN >&2"}}');
      const result = runHook(repo, { env: { ...reviewEnv(), VERITY_TEST_TIMEOUT: version } });
      expect(result.status).toBe(2);
      expect(readFileSync(join(repo, '.attempts'), 'utf8')).toBe('status\n');
      expect(result.stderr).toContain('broker unavailable');
      expect(result.stderr).not.toContain('SHOULD_NOT_RUN');
    },
  );

  it('blocks on installation failure before running checks', () => {
    const repo = repoWithPendingReview('{"scripts":{"lint":"echo SHOULD_NOT_RUN >&2"}}');
    const result = runHook(repo, { env: { ...reviewEnv(), VERITY_TEST_INSTALL_FAIL: '1' } });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('Retry after storage capacity is restored.');
    expect(result.stderr).toContain('follow the dependency helper message above');
    expect(result.stderr).not.toContain('SHOULD_NOT_RUN');
    expect(result.stderr).not.toContain('pre-push code review required');
  });

  it('blocks lint and format when installation succeeds but readiness still fails', () => {
    const repo = repoWithPendingReview('{"scripts":{"lint":"echo SHOULD_NOT_RUN >&2"}}');
    const result = runHook(repo, { env: { ...reviewEnv(), VERITY_TEST_INSTALL_NOT_READY: '1' } });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('this checkout is not ready for lint and format');
    expect(result.stderr).not.toContain('SHOULD_NOT_RUN');
  });

  it('stays inert in a repository that declares neither check', () => {
    const result = runHook(repoWithPendingReview('{"name":"fixture"}'), { env: reviewEnv() });

    // No dependency question for a repository with nothing to run; straight on to
    // the review gate.
    expect(result.stderr).not.toContain('dependencies are not installed');
    expect(result.stderr).toContain('pre-push code review required');
  });

  it('honours the recorded skip and goes on to the review gate', () => {
    const repo = repoWithPendingReview('{"scripts":{"lint":"eslint ."}}');
    skipLocalChecks(repo);

    const result = runHook(repo, { env: reviewEnv() });

    expect(result.stderr).toContain(
      'Lint and format skipped (your choice for this session). Secret scan and code review still run.',
    );
    // The skip covers lint/format only: the review gate must still be the one
    // that stops this push.
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('pre-push code review required');
  });

  it('automatically prepares when dependency inputs invalidate the skip', () => {
    const repo = repoWithPendingReview('{"scripts":{"lint":"eslint ."}}');
    skipLocalChecks(repo);
    writeFileSync(join(repo, 'package-lock.json'), '{"lockfileVersion":3}');

    const result = runHook(repo, { env: reviewEnv() });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('preparing dependencies automatically');
    expect(readFileSync(join(repo, '.install-log'), 'utf8')).toBe('install\n');
  });

  it('forgets the skip on reset', () => {
    const repo = repoWithPendingReview('{"scripts":{"lint":"eslint ."}}');
    skipLocalChecks(repo);
    execFileSync(localChecks, ['reset'], {
      cwd: repo,
      env: { ...process.env, ...hermeticGit },
      stdio: 'ignore',
    });

    const result = runHook(repo, { env: reviewEnv() });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('preparing dependencies automatically');
  });

  it('ignores the skip once dependencies are installed and runs the checks', () => {
    // A lint script that fails on purpose: the only way to tell "the check ran"
    // from "the check was skipped" is a failure that reaches the banner.
    const repo = repoWithPendingReview('{"scripts":{"lint":"exit 7"}}');
    skipLocalChecks(repo);
    mkdirSync(join(repo, 'node_modules'));
    writeFileSync(join(repo, 'node_modules', '.package-lock.json'), '{"packages":{}}');

    const result = runHook(repo, { env: reviewEnv() });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('PUSH BLOCKED - lint failed');
    expect(result.stderr).not.toContain('Lint and format skipped');
    expect(result.stderr).not.toMatch(/--no-verify/);
  });
});

/**
 * Protected branches used to leave the hook after the secret scan. A direct push
 * to main is exactly where an un-reviewed or un-linted commit lands with no PR
 * check in front of it, so review and lint now run there like anywhere else.
 */
describe('pre-push gate on protected branches', () => {
  it.each(['main', 'master', 'staging', 'release/1.0'])(
    'reaches the review gate on %s',
    (branch) => {
      const repo = emptyRepo();
      git(['-C', repo, 'checkout', '-q', '-b', branch]);
      commit(repo, 'base');
      git(['-C', repo, 'branch', 'review-base']);
      commit(repo, 'un-reviewed work');

      const result = runHook(repo, { env: reviewEnv() });

      expect(result.status).toBe(2);
      expect(result.stderr).toContain('pre-push code review required');
    },
  );

  it('reviews a ref pushed to main from another checkout', () => {
    const repo = repoWithPendingReview();
    const pushed = git(['-C', repo, 'rev-parse', 'HEAD']).trim();

    const result = runHook(repo, {
      input: `refs/heads/test/pre-push ${pushed} refs/heads/main ${'0'.repeat(40)}\n`,
      env: reviewEnv(),
    });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('pre-push code review required');
    expect(result.stderr).toContain(pushed);
  });

  it('lets a marked tip through to main', () => {
    const repo = emptyRepo();
    git(['-C', repo, 'checkout', '-q', '-b', 'main']);
    commit(repo, 'base');
    git(['-C', repo, 'branch', 'review-base']);
    const head = commit(repo, 'reviewed work');
    mkdirSync(join(repo, '.agents'));
    writeFileSync(join(repo, '.agents/.last-code-review-sha'), `${head}\n`);

    const result = runHook(repo, { env: reviewEnv() });

    expect(result.status).toBe(0);
  });

  it('still passes a push that only deletes a remote branch', () => {
    const repo = repoWithPendingReview();

    const result = runHook(repo, {
      input: `(delete) ${'0'.repeat(40)} refs/heads/main ${'a'.repeat(40)}\n`,
      env: reviewEnv(),
    });

    expect(result.status).toBe(0);
  });
});

/**
 * Both blocking messages have to name `verity-code-review run`, not only `mark`.
 *
 * This is the regression these tests exist for: the hook used to say "review the
 * branch diff with your active agent runtime" and then hand over `mark` — the one
 * command that satisfies the gate without reviewing anything. An agent that only
 * ever sees the block message reaches for what the block message names, so naming
 * `mark` alone is an instruction to turn the gate green on an unreviewed diff.
 */
describe('pre-push review gate message', () => {
  it('names run before mark when the review boundary is unusable', () => {
    const repo = emptyRepo();
    commit(repo, 'initial');

    const result = runHook(repo, {
      env: {
        VERITY_SECRET_SCAN_BIN: passingSecretScan(),
        // No such ref, and no marker file: the hook can resolve neither end of
        // the range and takes the "no usable code review boundary" branch.
        VERITY_CODE_REVIEW_BASE_REF: 'refs/heads/no-such-base',
      },
    });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('no usable code review boundary');
    // A fresh repo has no default base either, so reaching this branch proves
    // nothing on its own — the message has to name the ref we set, or the test
    // would stay green if the hook stopped reading the variable at all.
    expect(result.stderr).toContain('refs/heads/no-such-base');
    // `refs` is the leading component of that base but is not a remote. Printing
    // `git fetch --no-tags refs` here would hand the agent a command that fails,
    // on the one path where the message is all it has.
    expect(result.stderr).not.toMatch(/git fetch/);
    expect(result.stderr).toContain('is not a remote-tracking ref of any configured');
    // A bare `verity-code-review run` resolves this same base, so the only route
    // out of this branch is naming another one.
    expect(result.stderr).toContain('verity-code-review run <other-base-ref>');
    expect(result.stderr).toMatch(/Fix findings or decline them with a reason/i);
    expect(result.stderr).toMatch(/re-run after a fix changes HEAD/i);
    expect(result.stderr.indexOf('verity-code-review run')).toBeLessThan(
      result.stderr.indexOf('verity-code-review mark'),
    );
  });

  it.each([
    // All three spellings rev-parse to the same ref. Splitting the qualified
    // ones on their leading component yields `refs` or `remotes`, neither of
    // which is a remote — so without normalization a perfectly fetchable base
    // falls through to the no-remote dead end.
    ['a short remote-tracking base', 'upstream/main'],
    ['a fully qualified one', 'refs/remotes/upstream/main'],
    ['the refs-less middle spelling', 'remotes/upstream/main'],
  ])('names the actual remote to fetch from, given %s', (_label, baseRef) => {
    const repo = emptyRepo();
    commit(repo, 'initial');
    git(['-C', repo, 'remote', 'add', 'upstream', 'https://example.invalid/repo.git']);

    const result = runHook(repo, {
      env: {
        VERITY_SECRET_SCAN_BIN: passingSecretScan(),
        // A configured remote, but no such branch on it: same dead end, and the
        // one case where a concrete fetch command is worth printing.
        VERITY_CODE_REVIEW_BASE_REF: baseRef,
      },
    });

    expect(result.status).toBe(2);
    // Explicit destination refspec: a bare fetch would only populate FETCH_HEAD
    // on a remote configured without one, leaving the base still unresolvable
    // and the agent running the same command again. Forced, so a stale tracking
    // ref cannot turn the hint into a non-fast-forward failure.
    expect(result.stderr).toContain(
      'git fetch --no-tags upstream +refs/heads/main:refs/remotes/upstream/main',
    );
    // A configured remote is no promise that the branch exists on it, so this
    // hint can still fail with "couldn't find remote ref". Without the
    // other-base route printed here too, that failure has no exit.
    expect(result.stderr).toContain('verity-code-review run <other-base-ref>');
  });

  it('names run, rules out the improvised alternatives, and limits what mark accepts', () => {
    const repo = emptyRepo();
    commit(repo, 'base');
    git(['-C', repo, 'branch', 'review-base']);
    const pending = commit(repo, 'un-reviewed work');

    const result = runHook(repo, {
      env: {
        VERITY_SECRET_SCAN_BIN: passingSecretScan(),
        VERITY_CODE_REVIEW_BASE_REF: 'review-base',
      },
    });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('pre-push code review required');
    // Pin the branch. If VERITY_CODE_REVIEW_BASE_REF were ever ignored the hook
    // would fall through to the no-boundary message, which also prints HEAD — so
    // the SHA assertion below would still pass while this test quietly stopped
    // covering the un-reviewed-commits path it exists for.
    expect(result.stderr).not.toContain('no usable code review boundary');
    expect(result.stderr).toContain('Un-reviewed:');
    expect(result.stderr).toContain(pending);
    expect(result.stderr).toContain('verity-code-review run');
    expect(result.stderr.indexOf('verity-code-review run')).toBeLessThan(
      result.stderr.indexOf('verity-code-review mark'),
    );
    // The two ways an agent improvises around the gate, and the reason marking
    // early is not a shortcut but a defeat of the gate.
    expect(result.stderr).toContain('code_review');
    expect(result.stderr).toMatch(/not inline in the chat/i);
    expect(result.stderr).toMatch(/accepts only the HEAD the last completed 'run' reviewed/i);
    expect(result.stderr).toMatch(/cannot\s+check the triage/i);
    expect(result.stderr).toMatch(/fixed or declined with a brief reason/i);
    expect(result.stderr).toMatch(/Re-run the review first if a fix changed HEAD/i);
  });

  it('lets a marked HEAD through', () => {
    const repo = emptyRepo();
    commit(repo, 'base');
    git(['-C', repo, 'branch', 'review-base']);
    const head = commit(repo, 'reviewed work');
    mkdirSync(join(repo, '.agents'));
    writeFileSync(join(repo, '.agents/.last-code-review-sha'), `${head}\n`);

    const result = runHook(repo, {
      env: {
        VERITY_SECRET_SCAN_BIN: passingSecretScan(),
        VERITY_CODE_REVIEW_BASE_REF: 'review-base',
      },
    });

    expect(result.status).toBe(0);
    // Not just "exit 0": an early exit added anywhere before the marker check
    // would keep this green without the marker ever being consulted.
    expect(result.stderr).not.toContain('code review required');
  });

  it('reviews the local SHA being pushed rather than the checked-out HEAD', () => {
    const repo = emptyRepo();
    const base = commit(repo, 'base');
    git(['-C', repo, 'branch', 'review-base', base]);
    const pushed = commit(repo, 'work on other ref');
    git(['-C', repo, 'branch', 'other', pushed]);
    git(['-C', repo, 'reset', '--hard', base]);
    mkdirSync(join(repo, '.agents'));
    writeFileSync(join(repo, '.agents/.last-code-review-sha'), `${base}\n`);

    const result = runHook(repo, {
      input: `refs/heads/other ${pushed} refs/heads/other ${'0'.repeat(40)}\n`,
      env: {
        VERITY_SECRET_SCAN_BIN: passingSecretScan(),
        VERITY_CODE_REVIEW_BASE_REF: 'review-base',
      },
    });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain('pre-push code review required');
    expect(result.stderr).toContain(pushed);
  });
});

/**
 * The tests above execute `agent-seed/hooks/pre-push`, but the copy that reaches
 * a sandbox is the one inside the toolkit Feature, and what reaches it is what
 * git records — not what this checkout happens to look like.
 */
describe('agent-seed hook packaging', () => {
  it('ships the same hook, executable, in the toolkit Feature', () => {
    // Compared as text, not as Buffers: this is a check people will trip, and a
    // Buffer mismatch prints two hex dumps instead of the diverging line. CI's
    // `agent-seed-drift` job enforces the same thing, but only when those paths
    // change; here it fails in `npm test`, before the push.
    expect(readFileSync(shippedHook, 'utf8')).toBe(readFileSync(hook, 'utf8'));
    // Content is not the whole contract — a copy that arrives without the exec
    // bit passes the comparison above and then does nothing in a sandbox. Read
    // the mode git records rather than the mode on disk: the latter carries the
    // clone's umask, so a checkout under 0027 is 0750 and comparing all three
    // exec bits would fail on a hook that is perfectly executable.
    // Deliberately NOT through `git()`: this reads the real checkout, not a
    // fixture, and hermeticGit would discard the `safe.directory` exception a
    // container needs when the checkout belongs to another uid — git would abort
    // on dubious ownership rather than answer.
    const repoRoot = fileURLToPath(new URL('..', import.meta.url));
    // The hook resolves `verity-local-checks` as a sibling and prints it as the
    // command to run, so the helper has the same shipping contract as the hook.
    expect(readFileSync(join(repoRoot, shippedLocalChecksPath), 'utf8')).toBe(
      readFileSync(localChecks, 'utf8'),
    );
    for (const path of [
      seedHookPath,
      shippedHookPath,
      seedLocalChecksPath,
      shippedLocalChecksPath,
    ]) {
      const entry = execFileSync('git', ['-C', repoRoot, 'ls-files', '-s', '--', path], {
        encoding: 'utf8',
      });
      // An untracked path prints nothing, and slicing that would report an empty
      // string as a mode mismatch — "not 100755" rather than "not in the index".
      expect(entry, `${path} is not tracked`).not.toBe('');
      expect(entry.slice(0, 6)).toBe('100755');
    }
  });

  /**
   * AGENTS.md names five places that state the review contract. The two hook
   * copies are pinned to each other above, and each of the remaining artifacts
   * has its own test — but each only checks itself, so all of them could drift
   * together and stay green. This is the one assertion that compares two of them
   * directly: the hook a session reads when its push is blocked, and the prompt
   * fragment carried to sessions that never see the hook's text. `agent-seed/README.md`
   * is deliberately not in this loop — it addresses a human and names the
   * subcommands bare (`run`, `mark`), so holding it to the literal command
   * strings an agent needs would mean bending its prose to fit a check written
   * for a different audience.
   */
  it('says the same things as the shipped prompt fragment', () => {
    const text = readFileSync(hook, 'utf8');

    for (const artifact of [text, CODE_REVIEW_SYSTEM_PROMPT]) {
      expect(artifact).toContain('verity-code-review run');
      expect(artifact).toContain('verity-code-review mark');
      expect(artifact.indexOf('verity-code-review run')).toBeLessThan(
        artifact.indexOf('verity-code-review mark'),
      );
      expect(artifact).toContain('code_review');
      expect(artifact).toContain('verity-dependencies');
      expect(artifact).not.toContain('Ask which one to do');
    }
  });

  /**
   * The block message offers `verity-code-review run <other-base-ref>` as the way
   * out when the default base is unreachable. That is the one branch where the
   * message is all the agent has, so an argument form the CLI does not accept
   * would be worse than saying nothing — the same reasoning the adjacent
   * `FETCH_HINT` guard is built on. Pinned against the CLI's own usage text,
   * which is the contract both halves are written to.
   */
  it('offers an argument form the review CLI actually accepts', () => {
    const cli = fileURLToPath(new URL('../agent-seed/bin/verity-code-review', import.meta.url));

    expect(readFileSync(hook, 'utf8')).toContain('verity-code-review run <other-base-ref>');
    expect(readFileSync(cli, 'utf8')).toContain('verity-code-review run [base-ref]');
  });
});

describe('pre-push unsigned commits', () => {
  // A member's unsigned commit may only leave the sandbox re-signed by the person
  // pushing it. The git wrapper re-signs the checked-out branch; any other ref
  // the push names reaches this hook still unsigned and must be refused here.
  it("refuses a signing person's push of an unsigned commit, and only theirs", () => {
    const repo = repoWithPendingReview();
    git(['-C', repo, 'config', 'commit.gpgsign', 'true']);
    const tip = git(['-C', repo, 'rev-parse', 'HEAD']).trim();
    const input = `refs/heads/other ${tip} refs/heads/other ${'0'.repeat(40)}\n`;
    const turn = { VERITY_TURN_CAPABILITY: 'a'.repeat(43), GIT_COMMITTER_EMAIL: 'dev@example.com' };

    const refused = runHook(repo, { input, env: { ...reviewEnv(), ...turn } });
    expect(refused.status).toBe(2);
    expect(refused.stderr).toContain('PUSH BLOCKED - unsigned commits');
    expect(refused.stderr).toContain('(Test)');

    // Without a person, or with signing off, the gate does not apply; the push
    // then stops at a later gate (the pending review), not at this one.
    for (const env of [
      reviewEnv(),
      {
        ...reviewEnv(),
        ...turn,
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'commit.gpgsign',
        GIT_CONFIG_VALUE_0: 'false',
      },
    ]) {
      const passed = runHook(repo, { input, env });
      expect(passed.stderr).not.toContain('unsigned commits');
      expect(passed.stderr).toContain('code review required');
    }
  });
});
