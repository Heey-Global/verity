import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

import { render, type PackageLock } from './third-party-notices.js';

const script = resolve('scripts/renovate-notices.mjs');
const generator = resolve('scripts/third-party-notices.ts');
const branch = 'renovate/vitest';
const headSha = 'b'.repeat(40);

type Fixture = {
  stale?: boolean;
  lock?: PackageLock;
  verified?: boolean;
  runs?: { id: number; status: string }[];
  cancelFailure?: boolean;
  args?: string[];
  /** The app token the workflow passes; `null` leaves it unset. */
  commitToken?: string | null;
};

const lockWith = (...names: string[]): PackageLock => ({
  packages: Object.fromEntries(
    names.map((name) => [`node_modules/${name}`, { version: '1.0.0', license: 'MIT' }]),
  ),
});

function regenerate(fixture: Fixture) {
  const cwd = mkdtempSync(join(tmpdir(), 'renovate-notices-'));
  mkdirSync(join(cwd, 'scripts'));
  // The real generator, so the test proves the script drives it rather than a
  // stand-in that happens to agree with it.
  copyFileSync(generator, join(cwd, 'scripts/third-party-notices.ts'));
  const lock = fixture.lock ?? lockWith('example', 'other');
  writeFileSync(join(cwd, 'package-lock.json'), JSON.stringify(lock));
  writeFileSync(
    join(cwd, 'THIRD_PARTY_NOTICES.md'),
    fixture.stale === false ? render(lock) : render(lockWith('example')),
  );
  mkdirSync(join(cwd, 'bin'));
  const log = join(cwd, 'gh.log');
  const tokens = join(cwd, 'gh-tokens.log');
  writeFileSync(
    join(cwd, 'bin/gh'),
    `#!/usr/bin/env node
const { appendFileSync, readFileSync } = require('node:fs');
const args = process.argv.slice(2);
const fixture = JSON.parse(process.env.NOTICES_FIXTURE);
const joined = args.join(' ');
// Log the body a request carried on stdin beside its arguments.
const body = joined.includes('--input -') ? readFileSync(0, 'utf8') : '';
appendFileSync(process.env.NOTICES_LOG, JSON.stringify(body === '' ? args : [...args, body]) + '\\n');
appendFileSync(process.env.NOTICES_TOKENS, (process.env.GH_TOKEN ?? '') + '\\n');
if (joined === 'api graphql --input -') {
  process.stdout.write(JSON.stringify({ data: { createCommitOnBranch: { commit: { oid: 'c'.repeat(40), signature: { isValid: fixture.verified !== false } } } } }));
} else if (joined.includes('/actions/workflows/ci.yml/runs?')) {
  process.stdout.write(JSON.stringify({ workflow_runs: fixture.runs ?? [] }));
} else if (/^api -X POST repos\\/[^ ]+\\/actions\\/runs\\/\\d+\\/cancel$/.test(joined)) {
  process.exit(fixture.cancelFailure ? 1 : 0);
} else throw new Error('unexpected gh invocation: ' + joined);
`,
    { mode: 0o755 },
  );
  const result = spawnSync(process.execPath, [script, ...(fixture.args ?? [branch, headSha])], {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${join(cwd, 'bin')}:${process.env.PATH}`,
      GITHUB_REPOSITORY: 'acme/verity',
      GH_TOKEN: 'workflow-token',
      ...(fixture.commitToken === null
        ? {}
        : { RENOVATE_COMMIT_TOKEN: fixture.commitToken ?? 'app-token' }),
      // Only what the fake gh answers with; the lock itself would push the
      // environment over the same argv limit the large-file test is about.
      NOTICES_FIXTURE: JSON.stringify({
        verified: fixture.verified,
        runs: fixture.runs,
        cancelFailure: fixture.cancelFailure,
      }),
      NOTICES_LOG: log,
      NOTICES_TOKENS: tokens,
    },
  });
  const calls = readFileSync(log, { encoding: 'utf8', flag: 'a+' })
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as string[]);
  const tokensUsed = readFileSync(tokens, { encoding: 'utf8', flag: 'a+' })
    .split('\n')
    .filter(Boolean);
  return {
    ...result,
    calls,
    tokens: tokensUsed,
    notices: readFileSync(join(cwd, 'THIRD_PARTY_NOTICES.md'), 'utf8'),
  };
}

/** The GraphQL request a logged `gh api graphql --input -` call carried on stdin. */
function graphqlBody(call: string[] | undefined) {
  expect(call?.slice(0, 4)).toEqual(['api', 'graphql', '--input', '-']);
  const body = JSON.parse(call?.[4] ?? '{}') as {
    query: string;
    variables: Record<string, string> & { additions?: { path: string; contents: string }[] };
  };
  // One generated file per commit.
  expect(body.variables.additions).toHaveLength(1);
  const [addition] = body.variables.additions ?? [];
  return {
    query: body.query,
    variables: { ...body.variables, path: addition?.path, contents: addition?.contents },
  };
}

describe('renovate notices regeneration', () => {
  it('leaves a branch whose notices already match its lock alone', () => {
    const result = regenerate({ stale: false });
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls).toEqual([]);
  });

  it('commits regenerated notices onto the head it was given as the app, then stops the old run', () => {
    const lock = lockWith('example', 'other');
    const result = regenerate({ lock, runs: [{ id: 7, status: 'in_progress' }] });
    expect(result.status, result.stderr).toBe(0);
    expect(result.notices).toBe(render(lock));

    const [commit, list, cancel, ...rest] = result.calls;
    expect(rest).toEqual([]);
    const { query, variables } = graphqlBody(commit);
    // The commit is rejected, not misplaced, if Renovate pushed meanwhile.
    expect(query).toContain('expectedHeadOid: $expected');
    expect(variables['expected']).toBe(headSha);
    expect(variables['branch']).toBe(branch);
    expect(variables['repository']).toBe('acme/verity');
    expect(variables['path']).toBe('THIRD_PARTY_NOTICES.md');
    expect(Buffer.from(variables['contents'] ?? '', 'base64').toString()).toBe(render(lock));
    expect(variables['message']).toMatch(/^chore\(deps\): /);
    expect(query).toContain('signature { isValid }');

    // Only the commit uses the app token: its pull_request event starts the
    // checks normally, where a GITHUB_TOKEN commit's runs wait for approval.
    // Nothing is dispatched by hand; listing and cancelling use the workflow's token.
    expect(result.tokens).toEqual(['app-token', 'workflow-token', 'workflow-token']);
    expect(result.calls.some((call) => call[0] === 'workflow')).toBe(false);
    expect(list?.[1]).toContain(`head_sha=${headSha}`);
    expect(list?.[1]).toContain('event=pull_request');
    expect(cancel).toEqual(['api', '-X', 'POST', 'repos/acme/verity/actions/runs/7/cancel']);
  });

  it('carries a notices file larger than one argv element allows', () => {
    // The real file encodes to about 150 KB; Linux caps a single argument at
    // 128 KiB, so `-f contents=...` fails with E2BIG on precisely the branches
    // this script exists to repair. The body has to travel on stdin.
    const lock = lockWith(...Array.from({ length: 4000 }, (_, index) => `package-${index}`));
    const result = regenerate({ lock });
    expect(result.status, result.stderr || String(result.error)).toBe(0);
    const { variables } = graphqlBody(result.calls[0]);
    expect((variables['contents'] ?? '').length).toBeGreaterThan(128 * 1024);
    expect(Buffer.from(variables['contents'] ?? '', 'base64').toString()).toBe(render(lock));
  });

  it('does not cancel a run that already finished', () => {
    const result = regenerate({ runs: [{ id: 8, status: 'completed' }] });
    expect(result.status, result.stderr).toBe(0);
    expect(result.calls.some((call) => call.includes('-X'))).toBe(false);
  });

  it('keeps the repaired branch successful when a superseded run finishes before cancellation', () => {
    const result = regenerate({
      runs: [{ id: 8, status: 'in_progress' }],
      cancelFailure: true,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain('Could not cancel superseded CI run 8');
    expect(result.calls).toHaveLength(3);
    expect(result.calls[2]).toEqual([
      'api',
      '-X',
      'POST',
      'repos/acme/verity/actions/runs/8/cancel',
    ]);
  });

  it('stops before touching any CI run when GitHub did not sign the commit', () => {
    const result = regenerate({ verified: false });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('not verified');
    expect(result.calls.map((call) => call.slice(0, 2))).toEqual([['api', 'graphql']]);
  });

  it('refuses to commit without the app token instead of falling back to GITHUB_TOKEN', () => {
    // A GITHUB_TOKEN commit would leave its pull_request runs waiting for approval.
    const result = regenerate({ commitToken: null });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('RENOVATE_COMMIT_TOKEN is required');
    expect(result.calls).toEqual([]);
  });

  it('refuses to paper over a lock entry the generator rejects', () => {
    // No license metadata is a finding for the PR, not a file to regenerate.
    const result = regenerate({
      lock: { packages: { 'node_modules/unlicensed': { version: '1.0.0' } } },
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('no license metadata');
    expect(result.calls).toEqual([]);
  });

  it.each([[[]], [[branch]], [[branch, 'not-a-sha']], [['bad branch', headSha]]])(
    'rejects malformed arguments %j',
    (args) => {
      const result = regenerate({ args });
      expect(result.status).not.toBe(0);
      expect(result.calls).toEqual([]);
    },
  );
});

describe('renovate notices workflow', () => {
  type Step = {
    uses?: string;
    run?: string;
    env?: Record<string, string>;
    with?: Record<string, unknown>;
  };
  const workflow = parse(readFileSync('.github/workflows/renovate-notices.yml', 'utf8')) as {
    on: { pull_request?: { types?: string[]; paths?: string[] } };
    jobs: Record<string, { if?: string; permissions?: Record<string, string>; steps: Step[] }>;
  };
  const job = workflow.jobs['notices'];
  const run = job?.steps.find((step) => step.run?.includes('renovate-notices.mjs'));

  it('runs only for lock changes Renovate itself pushed to its own branches', () => {
    // The job carries a write token and executes the generator from the PR
    // head. `user.login` is who opened the PR; `sender.login` is who pushed
    // this head, so a collaborator's commit onto a renovate/* branch, or a
    // fork, must never reach it.
    expect(workflow.on.pull_request?.types).toEqual(['opened', 'synchronize']);
    expect(workflow.on.pull_request?.paths).toEqual(['package-lock.json']);
    expect(job?.if).toContain("github.event.pull_request.user.login == 'renovate[bot]'");
    expect(job?.if).toContain("github.event.sender.login == 'renovate[bot]'");
    expect(job?.if).toContain('github.event.pull_request.head.repo.full_name == github.repository');
    expect(job?.if?.match(/&&/g)).toHaveLength(2);
    expect(job?.if).not.toContain('||');
  });

  it('regenerates from the exact head it will name as the expected parent', () => {
    const checkout = job?.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with?.['ref']).toBe('${{ github.event.pull_request.head.sha }}');
    expect(checkout?.with?.['persist-credentials']).toBe(false);
    expect(run?.env?.['HEAD_SHA']).toBe('${{ github.event.pull_request.head.sha }}');
    expect(run?.env?.['HEAD_REF']).toBe('${{ github.event.pull_request.head.ref }}');
    expect(run?.run).toBe('node scripts/renovate-notices.mjs "$HEAD_REF" "$HEAD_SHA"');
  });

  it('dispatches nothing by hand, because the app commit starts the checks itself', () => {
    const source = readFileSync('scripts/renovate-branch.mjs', 'utf8');
    expect(source).not.toMatch(/'workflow',\s*'run'/);
    // ci.yml publishes the required verdict from the commit's synchronize event.
    const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
      on: { pull_request?: { types?: string[] } };
    };
    expect(ci.on.pull_request?.types).toContain('synchronize');
  });

  it('is the check the notices guard runs', () => {
    // The script matches the generator's own stale message; if the generator
    // rewords it, the script would treat every stale branch as a hard failure.
    const source = readFileSync('scripts/renovate-notices.mjs', 'utf8');
    const generatorSource = readFileSync('scripts/third-party-notices.ts', 'utf8');
    expect(generatorSource).toContain('THIRD_PARTY_NOTICES.md is stale');
    expect(source).toContain('`${noticesPath} is stale`');
    expect(execFileSync('git', ['ls-files', 'THIRD_PARTY_NOTICES.md'], { encoding: 'utf8' })).toBe(
      'THIRD_PARTY_NOTICES.md\n',
    );
  });
});

describe.each([
  ['.github/workflows/renovate-notices.yml', 'notices', 'renovate-notices.mjs'],
  ['.github/workflows/renovate-gvisor.yml', 'derive', 'renovate-gvisor-pins.mjs'],
])('%s commit token', (file, jobName, script) => {
  type Step = {
    id?: string;
    uses?: string;
    run?: string;
    env?: Record<string, string>;
    with?: Record<string, unknown>;
  };
  const workflow = parse(readFileSync(file, 'utf8')) as {
    concurrency?: { group?: string; 'cancel-in-progress'?: unknown };
    jobs: Record<string, { permissions?: Record<string, string>; steps: Step[] }>;
  };
  const job = workflow.jobs[jobName];
  const steps = job?.steps ?? [];
  const runIndex = steps.findIndex((step) => step.run?.includes(script));
  const mintIndex = steps.findIndex((step) => step.id === 'app-token');

  it('commits with a release app token that can write contents and nothing else', () => {
    // GitHub holds the pull_request runs a GITHUB_TOKEN commit starts for
    // approval; those runs carry the required check names and block the PR.
    const mint = steps[mintIndex];
    expect(mintIndex).toBeGreaterThanOrEqual(0);
    expect(mintIndex).toBeLessThan(runIndex);
    expect(mint?.uses).toMatch(/^actions\/create-github-app-token@[0-9a-f]{40}$/);
    expect(mint?.with).toEqual({
      'app-id': '${{ secrets.RELEASE_APP_ID }}',
      'private-key': '${{ secrets.RELEASE_APP_PRIVATE_KEY }}',
      'permission-contents': 'write',
    });
    expect(steps[runIndex]?.env?.['RENOVATE_COMMIT_TOKEN']).toBe(
      '${{ steps.app-token.outputs.token }}',
    );
    // The workflow's own token only cancels the superseded CI run.
    expect(steps[runIndex]?.env?.['GH_TOKEN']).toBe('${{ secrets.GITHUB_TOKEN }}');
    expect(job?.permissions).toEqual({ actions: 'write', contents: 'read' });
  });

  it('lets the run that committed finish instead of cancelling it with its own commit', () => {
    // The app commit starts a synchronize run of this workflow in the same group.
    // Only a Renovate push supersedes a running fix-up.
    expect(workflow.concurrency?.group).toContain('${{ github.head_ref }}');
    expect(workflow.concurrency?.['cancel-in-progress']).toBe(
      "${{ github.event.sender.login == 'renovate[bot]' }}",
    );
  });

  it('commits as an author Renovate is told to ignore', () => {
    // Renovate treats a branch another author touched as modified and stops
    // updating it. The app token makes the release app the commit author, so
    // that author has to be exempt or every fixed-up branch quietly freezes.
    const renovate = JSON.parse(readFileSync('renovate.json', 'utf8')) as {
      gitIgnoredAuthors?: string[];
      postUpgradeTasks?: unknown;
    };
    expect(renovate.gitIgnoredAuthors).toContainEqual(
      expect.stringMatching(/^\d+\+verity-release-bot-2\[bot\]@users\.noreply\.github\.com$/),
    );
    // Blocked on the hosted Mend app: it would be ignored, not run.
    expect(renovate.postUpgradeTasks).toBeUndefined();
  });
});
