import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse } from 'yaml';
import { expect, it, vi } from 'vitest';
import type { GitHub } from 'release-please';
import type { Commit } from 'release-please/build/src/commit.js';
import type { PullRequest } from 'release-please/build/src/pull-request.js';
import type { Update } from 'release-please/build/src/update.js';
import {
  closeUndeliverableOtaReleasePrs,
  createOtaManifest,
  hasOtaProductionProposal,
  otaConfigPath,
  otaManifestPath,
  otaReleasePlan,
  otaPlanningBaseline,
  otaSourcePath,
  otaVersionPath,
  pullListingFilter,
  releasePatchId,
} from './mobile-ota-proposal.mjs';

/**
 * What `gh api --paginate --jq <filter>` prints for these pages. Real jq applies
 * the production filter, so a field the projection drops fails the checks that
 * read it instead of passing against a hand-written listing.
 */
function pullListing(pages: unknown[][]): string {
  return pages
    .map((page) => {
      const result = spawnSync('jq', ['-r', pullListingFilter], {
        input: JSON.stringify(page),
        encoding: 'utf8',
      });
      if (result.status !== 0) throw new Error(result.stderr || 'jq failed');
      return result.stdout;
    })
    .join('');
}

/** The tail of a fake `gh`: print `response` as gh would, honouring `--jq` per page. */
const fakeGhOutput = `const jq=args.indexOf('--jq');
if (jq < 0) process.stdout.write(JSON.stringify(response));
else for (const page of response) {
  const result=require('node:child_process').spawnSync('jq',['-r',args[jq+1]],{input:JSON.stringify(page),encoding:'utf8'});
  if (result.status !== 0) throw new Error(result.stderr);
  process.stdout.write(result.stdout);
}`;

it('allocates patches from the latest staged release even before production catches up', () => {
  expect(
    otaReleasePlan('1.52.0', [
      { tag_name: 'mobile-v1.52.0', draft: false },
      { tag_name: 'mobile-v1.52.3', draft: false },
      { tag_name: 'mobile-v1.52.4', draft: true },
      { tag_name: 'mobile-v1.51.99', draft: false },
    ]),
  ).toEqual({ baseline: 'mobile-v1.52.3', version: '1.52.4' });
});

it('starts a fresh runtime at patch one and refuses an unpublished native runtime', () => {
  expect(
    otaReleasePlan('1.53.0', [
      { tag_name: 'mobile-v1.52.99', draft: false },
      { tag_name: 'mobile-v1.53.0', draft: false },
    ]).version,
  ).toBe('1.53.1');
  expect(() => otaReleasePlan('1.53.0', [])).toThrow('no release candidate');
  expect(() => otaReleasePlan('1.53.1', [])).toThrow('native');
});

it('includes shared application sources while excluding promotion and version metadata', () => {
  for (const path of [
    'apps/mobile/app/example-screen.tsx',
    'packages/mobile/src/example.ts',
    'packages/events/src/index.ts',
    'package-lock.json',
  ])
    expect(otaSourcePath(path)).toBe(true);
  for (const path of [
    otaVersionPath,
    'apps/mobile/ota/CHANGELOG.md',
    'apps/mobile/ota-promotion.json',
    'apps/mobile/version.txt',
    'packages/server/src/index.ts',
  ])
    expect(otaSourcePath(path)).toBe(false);
});

async function* rows<T>(items: T[]) {
  yield* items;
}

it.each([
  { version: '1.52.4', pendingVersion: undefined, blocked: false },
  { version: '1.53.1', pendingVersion: '1.52.7', blocked: false },
  { version: '1.53.2', pendingVersion: '1.53.1', blocked: true },
  { version: '1.53.1', pendingVersion: '1.54.1', blocked: true },
])(
  'plans OTA $version with pending $pendingVersion through the real SDK (blocked: $blocked)',
  async ({ version, pendingVersion, blocked }) => {
    const baseline = 'b'.repeat(40);
    const commits: Commit[] = [
      {
        sha: 'c'.repeat(40),
        message: 'fix(mobile): render staged messages',
        files: ['packages/mobile/src/example-messages.ts'],
      },
      {
        sha: 'd'.repeat(40),
        message: 'feat(server): unrelated deployment',
        files: ['packages/server/src/server.ts'],
      },
      {
        sha: baseline,
        message: 'fix(mobile): already staged change',
        files: ['apps/mobile/app/example-screen.tsx'],
      },
      {
        sha: 'e'.repeat(40),
        message: 'fix(mobile): historical change',
        files: ['apps/mobile/app/example-screen.tsx'],
      },
    ];
    const updates: Update[] = [];
    const createPullRequest = vi.fn(
      (pr: PullRequest, _target: string, _message: string, changes: Update[]) => {
        updates.push(...changes);
        return Promise.resolve({ ...pr, number: 123 });
      },
    );
    const { PullRequestBody } = await import('release-please/build/src/util/pull-request-body.js');
    const { Version } = await import('release-please/build/src/version.js');
    const pendingMarker = pendingVersion ?? '1.52.7';
    const pending = {
      number: 1157,
      title: `chore(main): release staging OTA ${pendingMarker}`,
      headBranchName: 'release-please--branches--main--components--mobile-ota',
      labels: ['autorelease: pending-mobile-ota'],
      body: new PullRequestBody([
        {
          version: Version.parse(pendingMarker),
          notes: `## [${pendingMarker}](https://example.com/compare/previous...next)`,
        },
      ]).toString(),
    };
    const github = {
      repository: { owner: 'example', repo: 'verity', defaultBranch: 'main' },
      getFileJson: (path: string) =>
        Promise.resolve(JSON.parse(readFileSync(path, 'utf8')) as unknown),
      releaseIterator: () => rows([]),
      tagIterator: () => rows([]),
      mergeCommitIterator: () => rows(commits),
      pullRequestIterator: (_branch: string, status: string) =>
        rows(status === 'MERGED' && pendingVersion !== undefined ? [pending] : []),
      createPullRequest,
    } as unknown as GitHub;
    const manifest = await createOtaManifest(github, baseline, version);
    const prs = await manifest.createPullRequests();
    if (blocked) {
      expect(prs).toEqual([]);
      expect(createPullRequest).not.toHaveBeenCalled();
      return;
    }
    expect(prs).toHaveLength(1);
    expect(prs[0]?.headBranchName).toBe('release-please--branches--main--components--mobile-ota');
    expect(prs[0]?.title).toBe(`chore(release): staging mobile OTA ${version}`);
    expect(prs[0]?.body).toContain('render staged messages');
    const parts = version.split('.').map(Number);
    const previous = `${parts[0]}.${parts[1]}.${Number(parts[2]) - 1}`;
    expect(prs[0]?.body).toContain(`compare/mobile-v${previous}...mobile-v${version}`);
    expect(prs[0]?.body).not.toContain('unrelated deployment');
    expect(prs[0]?.body).not.toContain('already staged change');
    expect(prs[0]?.body).not.toContain('historical change');
    expect(createPullRequest.mock.calls[0]?.[0].labels).toContain(
      'autorelease: pending-mobile-ota',
    );
    const versionUpdate = updates.find((update) => update.path === otaVersionPath);
    expect(versionUpdate?.updater.updateContent(readFileSync(otaVersionPath, 'utf8'))).toBe(
      `${version}\n`,
    );
    expect(updates.map((update) => update.path).sort()).toEqual(
      [otaManifestPath, 'apps/mobile/ota/CHANGELOG.md', otaVersionPath].sort(),
    );
    expect(
      JSON.parse(readFileSync(otaConfigPath, 'utf8')) as {
        packages: Record<string, { 'skip-github-release': boolean }>;
      },
    ).toHaveProperty(['packages', '.', 'skip-github-release'], true);
  },
);

function detectFixture(
  options: {
    nativeVersion?: string;
    released?: boolean;
    complete?: boolean;
    deferred?: boolean;
    event?: string;
    tagCommit?: string;
    reviewedVersion?: string;
    production?: boolean;
    forged?: boolean;
    missingAssociation?: boolean;
    fallbackCommit?: string;
    matchingPatch?: boolean;
    untrustedAuthor?: boolean;
  } = {},
) {
  const cwd = mkdtempSync(join(tmpdir(), 'verity-ota-proposal-'));
  mkdirSync(join(cwd, 'apps/mobile/ota'), { recursive: true });
  mkdirSync(join(cwd, 'bin'));
  writeFileSync(join(cwd, otaVersionPath), '1.52.4\n');
  writeFileSync(join(cwd, 'apps/mobile/version.txt'), `${options.nativeVersion ?? '1.52.0'}\n`);
  writeFileSync(join(cwd, otaManifestPath), JSON.stringify({ '.': '1.52.4' }));
  const commit = 'c'.repeat(40);
  const pr = {
    number: 12,
    merged_at: '2026-10-04',
    merge_commit_sha: options.fallbackCommit ?? commit,
    base: { ref: 'main' },
    head: {
      ref: options.forged
        ? 'feature/manual'
        : 'release-please--branches--main--components--mobile-ota',
      sha: 'a'.repeat(40),
    },
    user: { login: options.untrustedAuthor ? 'unknown[bot]' : 'github-actions[bot]' },
    labels: options.complete
      ? [{ name: 'autorelease: tagged-mobile-ota' }]
      : [{ name: 'autorelease: pending-mobile-ota' }],
  };
  if (options.deferred) pr.labels.push({ name: 'autorelease: deferred-mobile-ota' });
  const gh = `#!${process.execPath}
const args=process.argv.slice(2);
const endpoint=args.at(-1);
let response;
if (args.includes('Accept: application/vnd.github.diff')) { process.stdout.write('reviewed-patch'); process.exit(0); }
if (args[0] === 'label' || args[0] === 'pr') response={};
else if (endpoint.includes('/releases?')) response=[[${options.released ? JSON.stringify({ tag_name: 'mobile-v1.52.4', draft: false, prerelease: !options.production }) : ''}]];
else if (endpoint.endsWith('/pulls')) response=${options.missingAssociation ? '[]' : JSON.stringify([pr])};
else if (endpoint.includes('/pulls?') && endpoint.includes('automation')) response=[[]];
else if (endpoint.includes('/pulls?')) response=[[${JSON.stringify(pr)}]];
else if (endpoint.includes('/contents/')) response={content: ${JSON.stringify(Buffer.from(options.reviewedVersion ?? '1.52.4').toString('base64'))}};
else if (endpoint.endsWith('/pulls/2992')) response={state:'closed',merged_at:null};
else throw new Error('Unexpected gh invocation: '+args.join(' '));
${fakeGhOutput}
`;
  const git = `#!${process.execPath}
const command = process.argv[2];
if (command === 'patch-id') {
 const fs = require('node:fs');
 const input = fs.readFileSync(0, 'utf8');
 process.stdout.write((input === 'actual-patch' || ${Boolean(options.matchingPatch)} ? 'e' : 'f').repeat(40) + ' 0000000000000000000000000000000000000000');
} else process.stdout.write(command === 'log' ? '${commit}' : command === 'show' ? 'actual-patch' : '${options.tagCommit ?? commit}');
`;
  writeFileSync(join(cwd, 'bin/gh'), gh);
  chmodSync(join(cwd, 'bin/gh'), 0o755);
  writeFileSync(join(cwd, 'bin/git'), git);
  chmodSync(join(cwd, 'bin/git'), 0o755);
  const output = join(cwd, 'output');
  writeFileSync(output, '');
  try {
    const result = spawnSync(
      process.execPath,
      [resolve('scripts/mobile-ota-proposal.mjs'), 'detect'],
      {
        cwd,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${join(cwd, 'bin')}:${process.env.PATH}`,
          GITHUB_REPOSITORY: 'example/verity',
          GITHUB_OUTPUT: output,
          GITHUB_EVENT_NAME: options.event ?? 'push',
        },
      },
    );
    return { ...result, output: readFileSync(output, 'utf8'), commit };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

it('publishes from the original merged release source when later main commits exist', () => {
  const result = detectFixture();
  expect(result.status, result.stderr).toBe(0);
  expect(result.output).toContain(`mode=stage\nversion=1.52.4\ncommit=${result.commit}\n`);
});

it('retries an incomplete promotion proposal even when its Staging prerelease already exists', () => {
  const result = detectFixture({ released: true });
  expect(result.status, result.stderr).toBe(0);
  expect(result.output).toContain('mode=stage');
  const completed = detectFixture({ released: true, complete: true });
  expect(completed.status, completed.stderr).toBe(0);
  expect(completed.output).toBe('mode=plan\n');
});

it('resumes a deferred proposal after Staging completion and delivery dispatch', () => {
  const deferred = detectFixture({
    released: true,
    complete: true,
    deferred: true,
    event: 'workflow_dispatch',
  });
  expect(deferred.status, deferred.stderr).toBe(0);
  expect(deferred.output).toContain('mode=stage');
  const nextMerge = detectFixture({ released: true, complete: true, deferred: true });
  expect(nextMerge.status, nextMerge.stderr).toBe(0);
  expect(nextMerge.output).toBe('mode=plan\n');
  const recovered = detectFixture({ released: true, complete: true });
  expect(recovered.status, recovered.stderr).toBe(0);
  expect(recovered.output).toBe('mode=plan\n');
});

it('recovers a missed completion label after production has already delivered the version', () => {
  const result = detectFixture({ released: true, production: true });
  expect(result.status, result.stderr).toBe(0);
  expect(result.output).toBe('mode=plan\n');
});

it('rejects a mismatched public tag or a changed release PR version', () => {
  expect(
    detectFixture({ released: true, complete: true, tagCommit: 'd'.repeat(40) }).status,
  ).not.toBe(0);
  expect(detectFixture({ reviewedVersion: '1.52.3' }).status).not.toBe(0);
  expect(detectFixture({ forged: true }).status).not.toBe(0);
});

it('publishes only merged fixed versions under an independent staging lock', () => {
  const workflow = parse(readFileSync('.github/workflows/mobile-ota.yml', 'utf8')) as {
    concurrency: { group: string; 'cancel-in-progress': boolean };
    jobs: {
      update: {
        steps: Array<{
          id?: string;
          name?: string;
          run?: string;
          if?: string;
          env?: Record<string, string>;
        }>;
      };
    };
  };
  const promotion = parse(readFileSync('.github/workflows/mobile-ota-promote.yml', 'utf8'));
  expect(workflow.concurrency.group).not.toBe(promotion.concurrency.group);
  expect(workflow.concurrency.group).not.toBe('release-mobile');
  expect(workflow.concurrency['cancel-in-progress']).toBe(false);
  const steps = workflow.jobs.update.steps;
  const stage = steps.find((step) => step.id === 'stage');
  expect(stage?.run).toContain('node "$OTA_RELEASE_TOOLS/mobile-ota-release.ts" stage ');
  expect(stage?.if).toContain("steps.intent.outputs.mode == 'stage'");
  expect(stage?.run).toContain('steps.intent.outputs.version');
  expect((stage as { id?: string })?.id).toBe('stage');
  expect(
    steps.find((step) => step.run?.includes('mobile-ota-proposal.mjs complete'))?.run,
  ).toContain('steps.stage.outputs.deferred');
  expect(stage?.env?.OTA_SOURCE_SHA).toContain('steps.intent.outputs.commit');
  const refresh = steps.findIndex((step) => step.run?.includes('git fetch origin main'));
  const ownership = steps.findIndex(
    (step) => step.name === 'Detect commits owned by another mobile workflow',
  );
  const intent = steps.findIndex((step) => step.run?.includes('mobile-ota-proposal.mjs detect'));
  expect(refresh).toBeGreaterThan(ownership);
  expect(intent).toBeGreaterThan(refresh);
  const source = steps.findIndex(
    (step) =>
      step.run?.includes('git checkout --detach') && step.run.includes('intent.outputs.commit'),
  );
  expect(source).toBeGreaterThan(intent);
  expect(source).toBeLessThan(steps.findIndex((step) => step.run === 'npm ci'));
  const native = JSON.parse(readFileSync('release-please-config.mobile.json', 'utf8')) as {
    packages: Record<string, { 'exclude-paths': string[] }>;
  };
  expect(native.packages['apps/mobile']?.['exclude-paths']).toContain('apps/mobile/ota');
});

it('plans the new native line instead of replaying an unfinished obsolete OTA release', () => {
  const result = detectFixture({ nativeVersion: '1.53.0' });
  expect(result.status).toBe(0);
  expect(result.output).toBe('mode=plan\n');
});

it('plans the first patch from a native draft while ignoring unfinished OTA drafts', () => {
  expect(
    otaReleasePlan('1.61.0', [
      { tag_name: 'mobile-v1.60.3', draft: false },
      { tag_name: 'mobile-v1.61.0', draft: true },
      { tag_name: 'mobile-v1.61.1', draft: true },
    ]),
  ).toEqual({ baseline: 'mobile-v1.61.0', version: '1.61.1' });
});

it('gates OTA delivery on native publication while allowing PR planning immediately', () => {
  const workflow = parse(readFileSync('.github/workflows/mobile-ota.yml', 'utf8')) as {
    jobs: { update: { steps: Array<{ id?: string; run?: string; if?: string }> } };
  };
  const steps = workflow.jobs.update.steps;
  const plan = steps.find((step: { run?: string }) =>
    step.run?.includes('mobile-ota-proposal.mjs plan'),
  );
  const gate = steps.find((step: { id?: string }) => step.id === 'version');
  expect(plan?.if).toBe("steps.intent.outputs.mode == 'plan'");
  expect(plan?.run).toContain('apps/mobile/version.txt');
  expect(gate?.if).toBe("steps.intent.outputs.mode == 'stage'");
  expect(steps.find((step) => step.id === 'stage')?.if).toContain(
    "steps.version.outputs.blocked != 'true'",
  );
});

it('uses only an immutable compatible native draft source for early planning', () => {
  const runtime = '1.61.0';
  const source = 'c'.repeat(40);
  const draft = {
    tag_name: `mobile-v${runtime}`,
    draft: true,
    prerelease: false,
    target_commitish: source,
  };
  const calls: string[][] = [];
  const execute = (command: string, args: string[]) => {
    calls.push([command, ...args]);
    return args[0] === 'show' ? runtime : '';
  };
  expect(otaPlanningBaseline(runtime, draft.tag_name, [draft], execute)).toBe(source);
  expect(calls).toContainEqual(['git', 'merge-base', '--is-ancestor', source, 'HEAD']);
  expect(calls).toContainEqual(['node', 'scripts/mobile-native-compatibility.mjs', source, 'HEAD']);
  expect(() =>
    otaPlanningBaseline(runtime, draft.tag_name, [{ ...draft, target_commitish: 'main' }], execute),
  ).toThrow('Invalid OTA release baseline');
  expect(() => otaPlanningBaseline(runtime, draft.tag_name, [draft], () => '1.60.0')).toThrow(
    'does not match',
  );
  expect(
    otaPlanningBaseline(runtime, draft.tag_name, [draft], (command, args) =>
      command === 'node' ? 'native-change' : args[0] === 'show' ? runtime : '',
    ),
  ).toBeNull();
});

// Planning must not reserve an undeliverable OTA on a published native line.
it('checks native compatibility for published planning baselines too', () => {
  const source = 'd'.repeat(40);
  const baseline = 'mobile-v1.61.0';
  const releases = [{ tag_name: baseline, draft: false, prerelease: true }];
  const execute = (command: string, args: string[]) =>
    command === 'node' ? 'Native input changed' : args[0] === 'rev-list' ? source : '';
  expect(otaPlanningBaseline('1.61.0', baseline, releases, execute)).toBeNull();
  expect(
    otaPlanningBaseline('1.61.0', baseline, releases, (command, args) =>
      command === 'git' && args[0] === 'rev-list' ? source : '',
    ),
  ).toBe(source);
});

it('recovers missing commit associations only for the exact merged release source', () => {
  const result = detectFixture({ missingAssociation: true });
  expect(result.status, result.stderr).toBe(0);
  expect(result.output).toContain('mode=stage');
  expect(
    detectFixture({ missingAssociation: true, fallbackCommit: 'd'.repeat(40) }).status,
  ).not.toBe(0);
  expect(detectFixture({ missingAssociation: true, forged: true }).status).not.toBe(0);
  expect(detectFixture({ missingAssociation: true, reviewedVersion: '1.52.3' }).status).not.toBe(0);
});

it('recovers a rewritten release commit only when the full reviewed patch matches', () => {
  const result = detectFixture({
    missingAssociation: true,
    fallbackCommit: 'd'.repeat(40),
    matchingPatch: true,
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.output).toContain(`commit=${result.commit}`);
});

it.each([
  { matchingPatch: false },
  { forged: true },
  { untrustedAuthor: true },
  { reviewedVersion: '1.52.3' },
])('rejects rewritten release association with invalid evidence %j', (invalid) => {
  const result = detectFixture({
    missingAssociation: true,
    fallbackCommit: 'd'.repeat(40),
    matchingPatch: true,
    ...invalid,
  });
  expect(result.status).not.toBe(0);
});

it('compares real Git patch identities across changed commit metadata and rejects changed contents', () => {
  const patch =
    'diff --git a/version.txt b/version.txt\n--- a/version.txt\n+++ b/version.txt\n@@ -1 +1 @@\n-1.80.2\n+1.80.3\n';
  const id = releasePatchId(patch);
  expect(id).toMatch(/^[a-f0-9]{40}$/u);
  expect(releasePatchId(`commit ${'a'.repeat(40)}\n${patch}`)).toBe(id);
  expect(releasePatchId(patch.replace('+1.80.3', '+1.80.4'))).not.toBe(id);
  expect(releasePatchId('')).toBeNull();
  const spaced = patch.replace('+1.80.3', '+hello world');
  expect(releasePatchId(spaced)).not.toBe(
    releasePatchId(spaced.replace('+hello world', '+helloworld')),
  );
});

it('repairs a missing Production proposal on dispatch despite completed Staging labels', () => {
  const result = detectFixture({ released: true, complete: true, event: 'workflow_dispatch' });
  expect(result.status, result.stderr).toBe(0);
  expect(result.output).toContain(`mode=stage\nversion=1.52.4\ncommit=${result.commit}`);
});

it('checks exact Production proposal ownership and candidate at its immutable head', () => {
  vi.stubEnv('GITHUB_REPOSITORY', 'example/verity');
  const runtime = '1.52.0';
  const source = 'c'.repeat(40);
  const candidate = {
    schema: 1,
    runtime,
    version: '1.52.4',
    tag: 'mobile-v1.52.4',
    commit: source,
    group: 'a'.repeat(36),
  };
  const pull = {
    user: { login: 'github-actions[bot]' },
    base: { ref: 'main' },
    head: { ref: `automation/promote-mobile-ota-${runtime}`, sha: 'd'.repeat(40) },
  };
  const check = (pulls: unknown[], artifact = candidate) =>
    hasOtaProductionProposal(runtime, candidate.tag, source, (command, args) => {
      if (command === 'git') return args[0] === 'for-each-ref' ? JSON.stringify(candidate) : source;
      if (args.some((arg) => arg.includes('/pulls?'))) return pullListing([pulls]);
      expect(args.at(-1)).toContain(`?ref=${pull.head.sha}`);
      return JSON.stringify({ content: Buffer.from(JSON.stringify(artifact)).toString('base64') });
    });
  expect(check([])).toBe(false);
  expect(check([pull])).toBe(true);
  expect(check([pull], { ...candidate, commit: 'e'.repeat(40) })).toBe(false);
  expect(check([pull], { ...candidate, group: 'b'.repeat(36) })).toBe(false);
  expect(() => check([pull, pull])).toThrow('Ambiguous');
  expect(() => check([{ ...pull, user: { login: 'unknown[bot]' } }])).toThrow('workflow-owned');
  vi.unstubAllEnvs();
});

function planFixture(options: { nativeChange: boolean; author?: string; history?: number }) {
  const cwd = mkdtempSync(join(tmpdir(), 'verity-ota-plan-'));
  mkdirSync(join(cwd, 'bin'));
  const head = 'a'.repeat(40);
  const calls = join(cwd, 'calls');
  writeFileSync(calls, '');
  const pull = {
    number: 2992,
    base: { ref: 'main' },
    head: { ref: 'release-please--branches--main--components--mobile-ota', sha: 'b'.repeat(40) },
    user: { login: options.author ?? 'verity-release-bot-2[bot]' },
  };
  // Merged release PRs as GitHub lists them: full objects with bodies.
  const history = Array.from({ length: options.history ?? 0 }, (_, index) => ({
    ...pull,
    number: 1000 + index,
    state: 'closed',
    merged_at: '2026-11-01T00:00:00Z',
    body: 'x'.repeat(20_000),
  }));
  const gh = `#!${process.execPath}
const fs=require('node:fs');
const args=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args)+'\\n');
const endpoint=args.at(-1);
let response;
if (args[0] === 'pr') response={};
else if (endpoint.endsWith('/git/ref/heads/main')) response={object:{sha:'${head}'}};
else if (endpoint.includes('/releases?')) response=[[{tag_name:'mobile-v1.96.0',draft:false,prerelease:true},{tag_name:'mobile-v1.96.2',draft:false,prerelease:true}]];
else if (endpoint.includes('/pulls?state=all')) response=[[${JSON.stringify(pull)}, ...${JSON.stringify(history)}]];
else if (endpoint.endsWith('/pulls/2992')) response={state:'closed',merged_at:null};
else throw new Error('Unexpected gh invocation: '+args.join(' '));
${fakeGhOutput}
`;
  const git = `#!${process.execPath}
process.stdout.write(process.argv[2] === 'rev-parse' || process.argv[2] === 'rev-list' ? '${head}' : '');
`;
  // The compatibility check is the only node child plan spawns.
  const node = `#!${process.execPath}
process.stdout.write(${JSON.stringify(options.nativeChange ? 'Native input changed: apps/mobile/native/VerityLiveSTT.swift' : '')});
`;
  for (const [name, source] of Object.entries({ gh, git, node })) {
    writeFileSync(join(cwd, 'bin', name), source);
    chmodSync(join(cwd, 'bin', name), 0o755);
  }
  try {
    const result = spawnSync(
      process.execPath,
      [resolve('scripts/mobile-ota-proposal.mjs'), 'plan', '1.96.0'],
      {
        cwd,
        encoding: 'utf8',
        env: {
          ...process.env,
          // Past the gate planning reaches Release Please; it must not hold a real token.
          GH_TOKEN: '',
          GITHUB_TOKEN: '',
          GH_ENTERPRISE_TOKEN: '',
          PATH: `${join(cwd, 'bin')}:${process.env.PATH}`,
          GITHUB_REPOSITORY: 'example/verity',
          RELEASE_BOT_LOGINS: 'verity-release-bot-2[bot]',
        },
      },
    );
    const invocations = readFileSync(calls, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string[]);
    return {
      ...result,
      prCommands: invocations.filter((args) => args[0] === 'pr'),
      listings: invocations.filter((args) => args.at(-1)?.includes('/pulls?')),
    };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

// #2992: a native change merged while the OTA release PR was open. Planning
// skipped it, the stale PR stayed green, and its merge consumed 1.96.3 on main
// as an OTA version publication could only refuse.
it('closes the open OTA release PR when main gains native changes', () => {
  const result = planFixture({ nativeChange: true });
  expect(result.status, result.stderr).toBe(0);
  expect(result.prCommands).toEqual([
    [
      'pr',
      'close',
      '2992',
      '--repo',
      'example/verity',
      '--comment',
      expect.stringContaining('native mobile changes'),
    ],
    [
      'pr',
      'edit',
      '2992',
      '--repo',
      'example/verity',
      '--remove-label',
      'autorelease: pending-mobile-ota',
    ],
  ]);
  expect(result.stdout).toContain('Closed undeliverable Staging OTA release PR #2992.');
  // A wrong head/base filter would list nothing and close nothing: the #2992 failure.
  expect(result.listings).toEqual([
    [
      'api',
      '--paginate',
      '--jq',
      pullListingFilter,
      'repos/example/verity/pulls?state=all&base=main&head=example%3Arelease-please--branches--main--components--mobile-ota&per_page=100',
    ],
  ]);
});

// Every merged OTA release stays in the state=all listing. Once the full objects
// passed 1 MiB, execFileSync failed with ENOBUFS before any PR was checked.
it('lists a release PR history larger than the child output buffer', () => {
  const result = planFixture({ nativeChange: true, history: 100 });
  expect(result.status, result.stderr).toBe(0);
  expect(result.listings).toEqual([
    expect.arrayContaining(['--paginate', '--jq', pullListingFilter]),
  ]);
  expect(result.stdout).toContain('Closed undeliverable Staging OTA release PR #2992.');
});

it('leaves an OTA release PR it does not own open', () => {
  const result = planFixture({ nativeChange: true, author: 'someone' });
  expect(result.status, result.stderr).toBe(0);
  expect(result.prCommands).toEqual([]);
  expect(result.stdout).toContain('Leaving OTA release PR #2992 open');
});

it('keeps the OTA release PR open while main stays OTA-compatible', () => {
  const result = planFixture({ nativeChange: false });
  // Planning passed the native gate and stopped at the OTA marker this fixture
  // omits, so an earlier crash cannot pass for "nothing closed".
  expect(result.stderr).toContain('apps/mobile/ota/version.txt');
  expect(result.listings).toEqual([]);
  expect(result.prCommands).toEqual([]);
});

it.each([false, true])(
  'preserves publication labels if merge wins closure (merged=%s)',
  (merged) => {
    vi.stubEnv('GITHUB_REPOSITORY', 'example/verity');
    const calls: string[][] = [];
    try {
      const result = closeUndeliverableOtaReleasePrs((_command, args) => {
        calls.push(args);
        if (args.includes('--paginate'))
          return pullListing([
            [
              {
                number: 2992,
                state: 'open',
                merged_at: null,
                base: { ref: 'main' },
                head: { ref: 'release-please--branches--main--components--mobile-ota' },
                user: { login: 'github-actions[bot]' },
              },
            ],
          ]);
        if (args[0] === 'api')
          return JSON.stringify({
            state: 'closed',
            merged_at: merged ? '2026-11-27T00:00:00Z' : null,
          });
        return '';
      });
      expect(calls.some((args) => args.includes('--remove-label'))).toBe(!merged);
      expect(result).toEqual(merged ? [] : [2992]);
    } finally {
      vi.unstubAllEnvs();
    }
  },
);

it('retries pending label cleanup on a closed unmerged OTA PR', () => {
  vi.stubEnv('GITHUB_REPOSITORY', 'example/verity');
  const calls: string[][] = [];
  try {
    closeUndeliverableOtaReleasePrs((_command, args) => {
      calls.push(args);
      if (args.includes('--paginate'))
        return pullListing([
          [
            {
              number: 2992,
              state: 'closed',
              merged_at: null,
              base: { ref: 'main' },
              head: { ref: 'release-please--branches--main--components--mobile-ota' },
              user: { login: 'github-actions[bot]' },
              labels: [{ name: 'autorelease: pending-mobile-ota' }],
            },
          ],
        ]);
      if (args[0] === 'api') return JSON.stringify({ state: 'closed', merged_at: null });
      return '';
    });
    expect(calls.some((args) => args[1] === 'close')).toBe(false);
    expect(calls.some((args) => args.includes('--remove-label'))).toBe(true);
  } finally {
    vi.unstubAllEnvs();
  }
});

// Even after projection, the complete paginated output can exceed the
// default 1 MiB buffer. Pad an empty listing with blank lines to isolate
// the buffer limit from projection and PR matching.
it('reads a pull request listing larger than the default output buffer', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'verity-ota-buffer-'));
  try {
    mkdirSync(join(cwd, 'bin'));
    writeFileSync(
      join(cwd, 'bin/gh'),
      `#!${process.execPath}\nprocess.stdout.write('\\n'.repeat(2 * 1024 * 1024));\n`,
    );
    chmodSync(join(cwd, 'bin/gh'), 0o755);
    vi.stubEnv('PATH', `${join(cwd, 'bin')}:${process.env.PATH ?? ''}`);
    vi.stubEnv('GITHUB_REPOSITORY', 'acme/app');
    expect(hasOtaProductionProposal('runtime', 'mobile-ota-v1.0.0', 'a'.repeat(40))).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    rmSync(cwd, { recursive: true, force: true });
  }
});
