import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ignore from 'ignore';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

type WorkflowStep = {
  env?: Record<string, string>;
  id?: string;
  if?: string;
  name?: string;
  run?: string;
  uses?: string;
  with?: Record<string, string>;
};

type WorkflowJob = {
  needs?: string | string[];
  if?: string;
  steps: WorkflowStep[];
};

/**
 * The detector decides which jobs are allowed to skip, and `ci-checks` trusts its
 * verdict — a wrong `false` is a job that never ran and a gate that went green
 * anyway. It is also plain bash inside a YAML string, so nothing type-checks it.
 * Run the real step against a stubbed `git` rather than asserting on its text.
 */
describe('changed-area detector', () => {
  const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
    concurrency?: { group?: string; 'cancel-in-progress'?: boolean };
    on: {
      schedule?: { cron?: string }[];
      workflow_dispatch?: {
        inputs?: Record<string, { default?: string; options?: string[] }>;
      };
    };
    jobs: Record<
      'changes' | 'resolve-check-plan',
      WorkflowJob & { permissions?: Record<string, string> }
    >;
  };
  const routing = workflow.jobs['resolve-check-plan'];
  const detect = routing.steps.find((step) => step.id === 'detect');
  const nativeWorkflow = parse(
    readFileSync('.github/workflows/mobile-native-verify.yml', 'utf8'),
  ) as {
    on?: { pull_request?: { paths?: string[] } };
  };
  const nativePullRequestPaths = nativeWorkflow.on?.pull_request?.paths ?? [];
  const nativePullRequestFiles = ignore().add(nativePullRequestPaths);
  const areas = [
    'lint',
    'typecheck',
    'test',
    'contract_test',
    'coverage',
    'installer',
    'mobile',
    'mobile_app',
    'server_image',
    'agent_seed_drift',
  ] as const;

  it('can validate scoped pull requests with the workflow token', () => {
    expect(routing.permissions?.['pull-requests']).toBe('read');
    const classifier = /detected_train="\$\(([^ ]+)/.exec(detect?.run ?? '')?.[1];
    expect(classifier).toBeDefined();
    expect(existsSync(classifier ?? '')).toBe(true);

    const backend = JSON.parse(readFileSync('release-please-config.backend.json', 'utf8')) as {
      packages: Record<string, unknown>;
    };
    expect(Object.keys(backend.packages)).toEqual(['.']);
    expect(classifier?.startsWith('.release/')).toBe(false);
    // GitHub wraps interpolated `run` blocks in one expression with a hard
    // 21,000-character ceiling. Crossing it creates a zero-job failure with no
    // logs, so keep enough room that a useful comment cannot silently break CI.
    expect(detect?.run?.length).toBeLessThan(20_500);
    expect(readFileSync('scripts/ci-base-verdict.mjs', 'utf8')).toContain('&event=push&');
    expect(workflow.concurrency?.group).toContain('${{ github.event_name }}');
    const title = workflow.jobs.changes.steps.find(
      (step) => step.name === 'Validate Conventional Commit title',
    );
    expect(title?.if).toBe("github.event_name == 'pull_request'");
    expect(title?.run).toContain('.github/scripts/validate-release-title');
    expect(title?.env?.PR_TITLE).toBe('${{ github.event.pull_request.title }}');
    expect(JSON.stringify(workflow)).not.toContain('validate-release-intent');
  });

  it('offers the full manual run and every isolated release train', () => {
    const input = workflow.on.workflow_dispatch?.inputs?.['release-train'];
    expect(input?.default).toBe('full');
    expect(input?.options).toEqual(['full', 'backend', 'mobile', 'website', 'mobile-ota']);
  });

  it('reserves repository-wide coverage for the nightly schedule', async () => {
    expect(workflow.on.schedule).toEqual([{ cron: '17 2 * * *' }]);
    expect(await run({ name: 'schedule' }, [])).toEqual({
      ...all('false'),
      coverage: 'true',
    });
  });

  // The step's own list, not a copy of it: a test that restated these paths would
  // keep passing while the workflow drifted, and the assertions below are only
  // meaningful against whatever the shell actually treats as inert.
  const releaseManaged = (/\n +([^\n(]+)\) ;;\n/.exec(detect?.run ?? '')?.[1] ?? '').split('|');
  const releaseScopedFiles = Object.fromEntries(
    [...(detect?.run ?? '').matchAll(/\n +(backend|mobile|website|mobile-ota):([^\n)]+)\)\n/g)].map(
      ([, train, patterns]) => [
        train,
        (patterns ?? '').split('|').map((pattern) => pattern.replace(/^[\w-]+:/, '')),
      ],
    ),
  ) as Record<'backend' | 'mobile' | 'website' | 'mobile-ota', string[]>;

  const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);

  // Every suite's source with prose removed, read once. A path named in a comment
  // is not a dependency, and two of the tests below would otherwise report the
  // comments explaining them as violations of themselves.
  const suiteSources: [string, string][] = tracked
    .filter((file) => /\.test\.(ts|tsx|mjs|cjs|js)$/.test(file))
    .filter((file) => existsSync(file))
    .map((file) => [
      file,
      readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^[ \t]*\/\/.*$/gm, ''),
    ]);

  // Bounded on both sides, so `deploy/Dockerfile` is not answered for by
  // `deploy/Dockerfile.bak` and `docs/a.md` not by `docs/a.md.tmpl`.
  const mentions = (code: string, file: string): boolean =>
    new RegExp(`(^|[^\\w./-])${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w./-]|$)`).test(
      code,
    );

  // One argument per file. A single string with `\n` in it does not survive
  // `printf '%s'` under double quotes — bash passes the two characters through and
  // `mapfile` reads the whole list back as one path.
  const list = (files: string[]): string =>
    files.length ? `printf '%s\\n' ${files.map((file) => `'${file}'`).join(' ')}` : 'true';

  /** Runs the real step with `git` answering `changed`, and reads its outputs. */
  const run = async (
    event: {
      name: string;
      before?: string;
      baseRef?: string;
      baseSha?: string;
      releaseTrain?: 'backend' | 'mobile' | 'website' | 'mobile-ota';
      checkSuite?: string;
      releasePr?: string;
      prHead?: string;
    },
    changed: string[],
    options: {
      beforeReachable?: boolean;
      headHasParent?: boolean;
      deleted?: string[];
      added?: string[];
      renamedFrom?: string[];
      baseVerdict?: string | null;
      reusePrChecks?: boolean;
      previousReleaseFiles?: string[];
      previousReleaseVerdict?: string;
      releaseAuthor?: string;
      releaseFiles?: string[];
    } = {},
  ): Promise<Record<string, string>> => {
    const {
      beforeReachable = true,
      headHasParent = true,
      deleted = [],
      // Which of `changed` are additions or removals rather than edits. Empty by
      // default, so every case below states an edit unless it says otherwise —
      // the reading that makes the arm table, not the inventory guard, the thing
      // under test.
      added = [],
      // Paths git would report only with rename detection OFF: the source halves of
      // moves whose destinations are in `changed`. Modelled rather than merged into
      // `changed` by the caller, because what needs pinning is that the step asks
      // for them — a diff without `--no-renames` sees the destination alone.
      renamedFrom = [],
      // What the base commit's own CI run reports. `null` is an API that would
      // not answer at all, which is not a verdict and must not be read as one.
      baseVerdict = 'completed/success',
      previousReleaseFiles = [],
      previousReleaseVerdict = 'completed/success',
      releaseAuthor = 'github-actions[bot]',
      releaseFiles,
    } = options;
    const generatedFiles = releaseFiles ?? releaseScopedFiles[event.releaseTrain ?? 'backend'];
    const kept = changed.filter((file) => !deleted.includes(file));
    const inventory = [...added, ...deleted].filter(
      (file) => file.startsWith('packages/') || file.startsWith('scripts/'),
    );
    const dir = await mkdtemp(join(tmpdir(), 'ci-detect-'));
    try {
      await writeFile(
        join(dir, 'gh'),
        '#!/usr/bin/env bash\n' +
          `if [[ "$*" == *'/pulls/${event.releasePr ?? '119'}/files'* ]]; then\n` +
          `  ${list(generatedFiles)}\n` +
          `elif [[ "$*" == *'/pulls/${event.releasePr ?? '119'}'* ]]; then\n` +
          `  printf '%s\\n' ${JSON.stringify(`${releaseAuthor}|main|release-branch|release-sha|0000000000000000000000000000000000000002`)}\n` +
          'else\n' +
          (baseVerdict === null
            ? '  echo "gh: api unreachable" >&2\n  exit 1\n'
            : previousReleaseFiles.length
              ? `  if [[ "$*" == *'head_sha=0000000000000000000000000000000000000003'* ]]; then printf '%s\\n' ${JSON.stringify(previousReleaseVerdict)}; else printf '%s\\n' ${JSON.stringify(baseVerdict)}; fi\n`
              : `  printf '%s\\n' ${JSON.stringify(baseVerdict)}\n`) +
          'fi\n',
        { mode: 0o755 },
      );
      await writeFile(
        join(dir, 'git'),
        '#!/usr/bin/env bash\n' +
          'case "$1" in\n' +
          `  cat-file) exit ${beforeReachable ? '0' : '1'} ;;\n` +
          // Whatever the step falls back to must still resolve to a commit, or the
          // fallback would look indistinguishable from having no base at all.
          '  rev-parse)\n' +
          `    if [[ "$*" == *'HEAD^'* ]]; then ${headHasParent ? "printf '%s\\n' 0000000000000000000000000000000000000001" : 'exit 1'};\n` +
          `    elif [[ "$*" == *'abc^'* ]] && [[ ${previousReleaseFiles.length} -gt 0 ]]; then printf '%s\\n' 0000000000000000000000000000000000000003;\n` +
          '    else exit 1; fi ;;\n' +
          // `--diff-filter=d` is the same diff without the deletions, which is how
          // the step tells an edit from a removal — `--name-only` alone shows both
          // the same way.
          // `--diff-filter=AD` is the inventory guard's question — which paths
          // appeared or disappeared, as opposed to which were edited. Checked
          // first, though the two patterns cannot both match: `=d` is the filter
          // argument, and `=AD` does not start with one.
          '  diff)\n' +
          `    if [[ "$*" == *'0000000000000000000000000000000000000003 abc'* ]]; then ${list(previousReleaseFiles)};\n` +
          '    elif [[ "$*" == *--diff-filter=AD* ]]; then\n' +
          '      if [[ "$*" == *"-- packages scripts"* ]]; then\n' +
          `        ${list(inventory)}\n` +
          '      else\n' +
          `        ${list([...added, ...deleted])}\n` +
          '      fi\n' +
          '    elif [[ "$*" == *--diff-filter=d* ]]; then\n' +
          `      ${list(kept)}\n` +
          // The arm table's own diff. Rename detection is git's default, so the
          // source half of a move is visible only when the step asks for it — the
          // stub answers accordingly rather than handing back the same list either
          // way, which is what makes a dropped `--no-renames` a failing test.
          '    elif [[ "$*" == *--no-renames* ]]; then\n' +
          `      ${list([...changed, ...renamedFrom])}\n` +
          '    else\n' +
          `      ${list(changed)}\n` +
          '    fi ;;\n' +
          '  *) exit 0 ;;\n' +
          'esac\n',
        { mode: 0o755 },
      );
      const script = (detect?.run as string)
        .replaceAll('${{ github.event_name }}', event.name)
        .replaceAll('${{ github.event.before }}', event.before ?? '')
        .replaceAll('${{ github.event.pull_request.base.sha }}', event.baseSha ?? '')
        .replaceAll('${{ github.base_ref }}', event.baseRef ?? 'main');
      // Routing tests stub the verdict boundary; identity and waiting are
      // exercised by ci-base-verdict.test.ts against the real helper.
      const verdictBoundary = `node() { if [[ "$1" == scripts/ci-base-verdict.mjs ]]; then gh api "head_sha=$2"; else command node "$@"; fi; }\n`;
      await writeFile(join(dir, 'detect.sh'), verdictBoundary + script);

      const output = join(dir, 'github-output');
      await writeFile(output, '');
      execFileSync('bash', [join(dir, 'detect.sh')], {
        env: {
          ...process.env,
          PATH: `${dir}:${process.env.PATH ?? ''}`,
          GITHUB_OUTPUT: output,
          GITHUB_REPOSITORY: 'heey-global/verity',
          GITHUB_REF_NAME: 'release-branch',
          GITHUB_SHA: 'release-sha',
          REUSE_PR_CHECKS: options.reusePrChecks ? 'true' : 'false',
          CHECK_SUITE: event.checkSuite ?? 'full',
          RELEASE_TRAIN: event.releaseTrain ?? 'full',
          RELEASE_PR: event.releasePr ?? '',
          PR_NUMBER: event.releasePr ?? '',
          PR_AUTHOR: releaseAuthor,
          PR_HEAD:
            event.prHead ??
            (event.releaseTrain === 'mobile-ota' ? 'automation/promote-mobile-v1.2.3' : ''),
        },
        stdio: 'pipe',
      });
      return Object.fromEntries(
        readFileSync(output, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((line) => line.split('=') as [string, string]),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  const all = (value: 'true' | 'false'): Record<string, string> =>
    Object.fromEntries(areas.map((area) => [area, value]));

  /**
   * Read from the text, unlike everything else here, because the stub cannot see
   * it: `git` is answered by a script that prints paths, so a diff which aborts
   * against the real thing returns a clean list under test. What breaks it is
   * ancestry, and the only place ancestry is decided is the fetch's depth — the
   * step's own comment carries the account of why, and is the copy to keep
   * current.
   */
  it('fetches the pull request base deep enough to have a merge base', () => {
    expect(detect, 'the resolver job has no `detect` step to read').toBeDefined();
    // Comments dropped before anything is graded, or the step's own prose about
    // the flag this forbids would read as a use of it — trailing ones too, since
    // a note after a command sits on the command's own line. Stripped BEFORE
    // continuations are folded, not after: a comment ending in `\` would
    // otherwise swallow the command below it and carry it out of the list.
    // Matched on `git … fetch` anywhere in the line rather than a `git fetch`
    // prefix: `if ! git fetch …` and `git -C "$dir" fetch …` are the same
    // invocation and the same hazard.
    const fetches = (detect?.run ?? '')
      .split('\n')
      .filter((line) => !/^\s*#/.test(line))
      // Only where the `#` opens a comment. Truncating at one inside a quoted
      // argument would take a flag off the end of the line with it and let the
      // check below pass on a command it never saw in full, so a `#` with an
      // unclosed quote before it is left alone.
      .map((line) =>
        line.replace(/\s+#.*$/, (comment, offset: number) => {
          const before = line.slice(0, offset);
          const balanced = (quote: string): boolean => (before.split(quote).length - 1) % 2 === 0;
          return balanced("'") && balanced('"') ? '' : comment;
        }),
      )
      .join('\n')
      .replace(/\\\n\s*/g, ' ')
      .split('\n')
      .filter((line) => /\bgit\b[^\n]*\bfetch\b/.test(line));

    expect(fetches, 'the detector no longer fetches the base branch at all').not.toHaveLength(0);
    // Every fetch, not just the base's: shallowness is a property of the
    // repository, so any fetch in this step grafts the history the diff below
    // reads. `--deepen` included — it extends a shallow history, it does not end
    // one, and the boundary is what breaks the merge base.
    for (const command of fetches) {
      expect(
        command,
        'a shallow fetch leaves no ancestry for `...` to find a merge base in',
      ).not.toMatch(/--depth|--deepen|--shallow-since|--shallow-exclude|fetch\.depth/);
    }

    // Depth is only half of it: the diff is against `origin/<base_ref>`, and if
    // nothing fetches that ref it resolves to whatever a previous job left in this
    // checkout.s workspace. Scoped to one fetch rather than
    // asserted of all, so an unrelated fetch added later is not a failure. Either
    // spelling counts — passing the ref through `env:` is the hardening this test
    // should not stand in the way of.
    expect(
      fetches.some((command) => /\$\{\{\s*github\.base_ref\s*\}\}|\$\{?BASE_REF/.test(command)),
      'no fetch in the detector names the base branch',
    ).toBe(true);

    // The premise the whole fix rests on, asserted where it can drift: the fetch
    // above is only free — and only sufficient — because the checkout already
    // brought the base's history down, and because `fetch-depth: 0` is what makes
    // checkout fetch with `--unshallow` and so repair a workspace an older run
    // grafted. Set it back to the default depth of 1 and the fetch cannot.
    //
    // Every checkout in the job, not the first: a second one added later would
    // leave this guarding a step that is no longer the one `detect` reads.
    const checkouts = routing.steps.filter((step) => step.uses?.startsWith('actions/checkout@'));

    expect(checkouts, 'the resolver job no longer checks anything out').not.toHaveLength(0);
    for (const checkout of checkouts) {
      // Stringified because YAML hands back the number and the step map is typed
      // as strings; `undefined` reads as its own name rather than passing.
      expect(String(checkout.with?.['fetch-depth']), 'the detector checks out a shallow tree').toBe(
        '0',
      );
    }
  });

  /**
   * The native patch runner rewrites an installed dependency against byte-exact
   * anchors, and `mobile-app` is the only job with a full mobile install to check
   * them against. Run rather than pattern-matched: `case` takes the first arm that
   * matches, so an arm added ahead of these can shadow them while a test reading
   * the intended arm's body still passes.
   */
  it('routes the native patch runner and its inputs to the mobile-app job', async () => {
    for (const file of [
      'package-lock.json',
      'apps/mobile/package.json',
      'scripts/patch-mobile-native-deps.mjs',
      'scripts/patch-mobile-native-deps.test.ts',
      'scripts/expo-cli-zod-compat.test.ts',
    ]) {
      const outputs = await run({ name: 'pull_request', baseRef: 'main' }, [file]);
      expect(
        outputs.mobile_app,
        `changing ${file} alone can break the backported native patches, but runs ` +
          'no job that applies them',
      ).toBe('true');
      // And the suite that guards the EAS hook chain, which reads two of these
      // files. First match wins in that `case`, so an arm added ahead of the ones
      // these land in would leave the routing intact and the checking dead.
      expect(
        outputs.test === 'true' || outputs.contract_test === 'true',
        `changing ${file} alone can break the backported native patches, but runs ` +
          'no suite that checks them',
      ).toBe(true);
    }
  }, 30_000);

  it('keeps the patch runner reaching everything the scripts arm reaches', async () => {
    // Its own arm sits ahead of the broad `scripts/*` one, so it has to be a
    // superset: any area it omits is silently dropped for these two files.
    //
    // The baseline is read out of that arm's own body rather than probed with some
    // other script's path, which would only report whatever arm *that* file lands
    // in — the same first-match problem this test exists to catch.
    const broadArm = /\n +[^\n]*\|scripts\/\*\)\n([\s\S]*?);;/.exec(detect?.run ?? '')?.[1];
    const executable = (broadArm ?? '').replace(/^\s*#.*$/gm, '');
    const broad = [...executable.matchAll(/^(\s*)(\w+)=true\s*$/gm)].map(([, , area]) => area);
    expect(
      broad.length,
      'the broad scripts/* arm no longer sets every expected shared area, or extraction broke',
    ).toBeGreaterThan(1);

    for (const file of [
      'scripts/patch-mobile-native-deps.mjs',
      'scripts/patch-mobile-native-deps.test.ts',
      'scripts/expo-cli-zod-compat.test.ts',
    ]) {
      const outputs = await run({ name: 'pull_request', baseRef: 'main' }, [file]);
      for (const area of broad) {
        expect(
          outputs[area],
          `${file} used to run ${area} under scripts/*, and no longer does`,
        ).toBe('true');
      }
    }
  }, 30_000);

  it('reads the release-managed paths out of the step it is testing', () => {
    // Guards the extraction above: an arm that stopped matching would silently
    // turn every release-commit assertion below into a test of an empty list.
    // Deliberately shape-only, naming none of the paths — the scan below reads
    // this file too, and a literal here would be a hit on itself.
    expect(releaseManaged.length).toBeGreaterThan(1);
    for (const path of releaseManaged) expect(path).toMatch(/^[\w.][\w./-]*\.\w+$/);
  });

  /**
   * The safety argument for skipping a release commit is exactly this: nothing any
   * skipped job runs reads those files, so the previous commit's green run still
   * describes this tree. Asserted rather than reasoned about, because the day
   * something starts reading `version.txt` is the day the skip becomes a lie.
   *
   * The skip drops every job, not just the test one, so the scan covers every
   * executable input those jobs have — the suites, the scripts they shell out to,
   * the Dockerfiles the image job builds — and not only `*.test.ts`. The
   * formatter is the one consumer this cannot see, because its input is a glob
   * rather than a path it names; that half is asserted separately below.
   */
  it('skips only files that nothing a skipped job runs reads', () => {
    const testFiles = execFileSync(
      'git',
      [
        'ls-files',
        '*.ts',
        '*.tsx',
        '*.mjs',
        '*.cjs',
        '*.js',
        '*.sh',
        'Dockerfile*',
        '*.Dockerfile',
        'deploy/bin/*',
        'scripts/*',
        // Workflow YAML is scanned by the test below instead, which can tell the
        // jobs the skip drops from the ones it never touches — a distinction this
        // list has no way to draw, and one that matters because ci.yml carries the
        // arm the managed paths were read out of.
        ':!:.github/workflows/*',
      ],
      { encoding: 'utf8' },
    )
      .split('\n')
      .filter(Boolean)
      .filter((file) => existsSync(file));

    // Reading a managed path only matters if a skipped job would run the reader.
    // `scripts/update-toolkit-ledger.mjs` reads the manifest to version the toolkit
    // ledger, and only release.yml runs it — the single test that names it asserts
    // that workflow's text and never executes the script. The half of that which
    // can be checked is: if ci.yml ever invokes it, directly or through one of the
    // npm scripts ci.yml runs, the exemption stops applying and this fails.
    const ciText = readFileSync('.github/workflows/ci.yml', 'utf8');
    const npmScripts = (
      JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> }
    ).scripts;
    const ciRuns =
      ciText +
      Object.entries(npmScripts)
        .filter(([name]) => ciText.includes(`npm run ${name}`))
        .map(([, body]) => body)
        .join('\n');
    // `scripts/release-reconcile.mjs` reads the manifests to name the release a
    // pending PR is waiting for, and only release-reconcile.yml runs it, on a
    // schedule; the same half-check applies.
    const exempt = ['scripts/update-toolkit-ledger.mjs', 'scripts/release-reconcile.mjs'];
    for (const file of exempt) {
      expect(ciRuns, `${file} is exempt only for as long as no CI job runs it`).not.toContain(file);
    }

    for (const file of testFiles) {
      if (exempt.includes(file)) continue;
      const shell = /\.sh$|Dockerfile|^deploy\/bin\//.test(file);
      const code = readFileSync(file, 'utf8')
        // Prose is not a read. Without this, a comment explaining the rule — the
        // one above this test, for a start — reports itself as a violation. `#`
        // only where it starts a comment: in TypeScript it opens a private field.
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^[ \t]*\/\/.*$/gm, '')
        .replace(shell ? /^[ \t]*#.*$/gm : /(?!)/g, '');
      for (const managed of releaseManaged) {
        // Delimited, so `version` does not answer for `version.txt`: a quote on
        // both sides. A basename inside another path is a different input.
        const read = new RegExp(
          `['"\`]${managed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"\`]`,
        ).test(code);
        expect(
          read,
          `${file} reads ${managed}, which the detector treats as inert — either stop ` +
            'reading it there or drop it from the release-managed arm in ci.yml',
        ).toBe(false);
      }
    }
  });

  /**
   * The other half of that scan. A job does not only read the files it runs: a
   * `run:` block is shell in its own right and can read a managed path without a
   * script to carry it, and so can a composite action a job steps into.
   *
   * Which jobs matter is the whole question, and the answer is exactly "the ones
   * the skip drops". `changes` and `resolve-check-plan` classify and resolve
   * the checks, including the release allowlist, on every applicable event.
   * Neither is `ci-checks`, which runs regardless of shard results unless the entire run
   * was superseded. Everything else is gated, so
   * everything else is scanned. release.yml and mobile-ota.yml are outside this
   * workflow and the detector does not gate them; they read these files by
   * design, which is what makes them release tooling rather than a violation.
   */
  it('keeps the release-managed paths out of the jobs the skip drops', () => {
    const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
      jobs: Record<string, unknown>;
    };
    // Named rather than derived: a job that stops being unconditional should
    // fail this list loudly instead of quietly scanning one surface less.
    const unconditional = ['changes', 'resolve-check-plan', 'public-snapshot', 'ci-checks'];
    for (const name of unconditional) {
      expect(Object.keys(ci.jobs), `${name} is no longer a job in ci.yml`).toContain(name);
    }

    const surface: [string, string][] = Object.entries(ci.jobs)
      .filter(([name]) => !unconditional.includes(name))
      .map(([name, job]) => [`ci.yml job ${name}`, JSON.stringify(job)]);
    // Composite actions are the other place a gated job's shell lives.
    for (const action of execFileSync('git', ['ls-files', '.github/actions'], {
      encoding: 'utf8',
    })
      .split('\n')
      .filter(Boolean)) {
      surface.push([action, readFileSync(action, 'utf8')]);
    }
    expect(surface.length).toBeGreaterThan(1);

    for (const [where, raw] of surface) {
      const text = raw.replace(/^[ \t]*#.*$/gm, '');
      for (const managed of releaseManaged) {
        // Bounded on both sides so `apps/mobile/version.txt` — a different file,
        // read by the mobile release path on purpose — does not answer for the
        // root one. Quotes are not required here: shell in a `run:` block reads a
        // path bare as often as not.
        const read = new RegExp(
          `(^|[^\\w./-])${managed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w./-]|$)`,
        ).test(text);
        expect(
          read,
          `${where} reads ${managed}, which the detector treats as inert — either stop ` +
            'reading it there or drop it from the release-managed arm in ci.yml',
        ).toBe(false);
      }
    }
  });

  /**
   * The lint job ends in `npm run format`, which is `prettier --check .` — it takes
   * a directory, so no file names it and the scan above cannot see the read. It did
   * check the release-please manifests until this landed, which are release
   * commits' own output: a formatter disagreeing with release-please would have
   * failed a job the skip drops, and the break would surface on the next unrelated
   * pull request instead.
   */
  it('keeps the formatter out of the files the skip treats as inert', () => {
    // Matched with gitignore semantics rather than by looking for the literal
    // path among the entries: `.prettierignore` is patterns, and `**/CHANGELOG.md`
    // and `docs/` each already cover files no line names. Comparing strings would
    // demand a redundant entry per release-managed path — and still not answer the
    // question, which is whether Prettier reads the file.
    //
    // It is the weaker check of the two, deliberately. A bare `version.txt`
    // matches at any depth, so the next package's version file passes here
    // without anyone adding an entry for it. That is the right answer to the
    // question the skip actually asks, and it is not a per-path review.
    const ignored = ignore().add(readFileSync('.prettierignore', 'utf8'));

    for (const managed of releaseManaged) {
      expect(
        ignored.ignores(managed),
        `prettier --check . reads ${managed}, which the detector treats as inert — either ` +
          'add it to .prettierignore or drop it from the release-managed arm in ci.yml',
      ).toBe(true);
    }
  });

  it('skips every job on a release-please commit', async () => {
    expect(await run({ name: 'push', before: 'abc' }, releaseManaged)).toEqual(all('false'));
  });

  it('falls back to HEAD^ when the pushed-from commit is not reachable', async () => {
    // The all-zero sha of a first push, and any `before` that was never fetched.
    expect(
      await run({ name: 'push', before: '0'.repeat(40) }, releaseManaged, {
        beforeReachable: false,
      }),
    ).toEqual(all('false'));
  });

  it('runs everything when there is no base at all, not even a parent', async () => {
    // Nothing to compare against is the one state that says nothing about the
    // tree, so it has to fall through to the unconditional branch.
    expect(
      await run({ name: 'push', before: '' }, releaseManaged, {
        beforeReachable: false,
        headHasParent: false,
      }),
    ).toEqual({ ...all('true'), coverage: 'false' });
  });

  it('routes deleted release metadata through its focused contract checks', async () => {
    // `git diff --name-only` reports a removal exactly like an edit, so on paths
    // alone a commit deleting the changelog reads as release-please's output. It
    // is not one, and nothing about the previous green run describes that tree.
    expect(
      await run({ name: 'push', before: 'abc' }, releaseManaged, {
        deleted: [releaseManaged[0] as string],
      }),
    ).toEqual({ ...all('false'), lint: 'true', typecheck: 'true', contract_test: 'true' });
  });

  /**
   * The one case a stubbed `git` cannot state honestly, so this one drives the
   * real binary over a real repository. Rename detection is on by default and
   * collapses a delete/add pair into the destination alone, so a commit that
   * moves source code onto a release-managed path lists nothing but that path —
   * allowlisted, and with no deletion for the guard above to find. Whether
   * `--no-renames` is on the diffs is the whole difference, and only git can say.
   */
  it('does not inherit when source was renamed onto a release-managed path', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ci-detect-repo-'));
    try {
      // The global config is cut out rather than overridden: it carries this
      // container's commit signing and hooks path, and neither belongs in a
      // throwaway fixture repository.
      const env = {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_SYSTEM: '/dev/null',
        GIT_AUTHOR_NAME: 'detector fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
        GIT_COMMITTER_NAME: 'detector fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
      };
      const git = (...args: string[]): string =>
        execFileSync('git', args, { cwd: dir, env, encoding: 'utf8', stdio: 'pipe' });

      git('init', '--quiet', '--initial-branch=main');
      // Identical content on both sides of the move, so git scores the pair R100
      // and the collapse this guards against is certain rather than incidental.
      await writeFile(join(dir, 'source.ts'), 'export const gate = () => true;\n');
      git('add', '.');
      git('commit', '--quiet', '--no-verify', '--message', 'base');
      const before = git('rev-parse', 'HEAD').trim();

      // Git pairs a deletion with an ADDITION, so the destination has to be a
      // release-managed path this commit creates — none of them exist in the
      // fixture, so any will do. Read out of the arm rather than named: the scan
      // above reads this file, and a literal here would be a hit on itself.
      const destination = releaseManaged.find((path) => !path.includes('/'));
      expect(destination, 'no release-managed path this fixture can add at its root').toBeTruthy();
      git('mv', 'source.ts', destination as string);
      git('commit', '--quiet', '--no-verify', '--message', 'move source onto a release path');

      const script = (detect?.run as string)
        .replaceAll('${{ github.event_name }}', 'push')
        .replaceAll('${{ github.event.before }}', before)
        .replaceAll('${{ github.base_ref }}', 'main');
      // Routing tests stub the verdict boundary; identity and waiting are
      // exercised by ci-base-verdict.test.ts against the real helper.
      const verdictBoundary = `node() { if [[ "$1" == scripts/ci-base-verdict.mjs ]]; then gh api "head_sha=$2"; else command node "$@"; fi; }\n`;
      await writeFile(join(dir, 'detect.sh'), verdictBoundary + script);
      const output = join(dir, 'github-output');
      await writeFile(output, '');
      // `git` is deliberately the real one here; `gh` is not, and it answers the
      // way that would let the skip through. Without it a regression in the
      // rename guard would abort on the missing binary instead of reporting the
      // verdict this test is about — the same red for the wrong reason.
      await writeFile(join(dir, 'gh'), '#!/usr/bin/env bash\necho completed/success\n', {
        mode: 0o755,
      });
      execFileSync('bash', [join(dir, 'detect.sh')], {
        cwd: dir,
        env: {
          ...env,
          PATH: `${dir}:${process.env.PATH ?? ''}`,
          GITHUB_OUTPUT: output,
          GITHUB_REPOSITORY: 'heey-global/verity',
        },
        stdio: 'pipe',
      });

      expect(
        Object.fromEntries(
          readFileSync(output, 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((line) => line.split('=') as [string, string]),
        ),
      ).toEqual({ ...all('false'), lint: 'true', typecheck: 'true', contract_test: 'true' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  /**
   * The skip does not test the tree, it inherits the base's verdict — so there
   * has to be one, and it has to be green. A base still running has reported
   * nothing yet, which is precisely the state back-to-back merges leave it in;
   * a red base reported a break this tree still carries. Either one inherited
   * would put a green check on a commit that no job looked at.
   */
  it.each([
    ['is still running', 'in_progress/none'],
    ['queued behind another merge', 'queued/none'],
    ['went red', 'completed/failure'],
    ['was cancelled', 'completed/cancelled'],
    ['never ran at all', 'missing/none'],
  ])('runs everything when the base CI run %s', async (_, verdict) => {
    expect(
      await run({ name: 'push', before: 'abc' }, releaseManaged, { baseVerdict: verdict }),
    ).toEqual({ ...all('true'), coverage: 'false' });
  });

  it('inherits across a preceding release whose own CI is still running', async () => {
    // Release Please can merge two trains seconds apart. The second tree has the
    // same source as the last non-release commit, so the first release's pending
    // run must not turn the second one into an unrelated full backend run.
    expect(
      await run({ name: 'push', before: 'abc' }, releaseManaged, {
        baseVerdict: 'in_progress/none',
        previousReleaseFiles: releaseManaged.filter((file) => !file.includes('/')),
        previousReleaseVerdict: 'completed/success',
      }),
    ).toEqual(all('false'));
  });

  it('runs everything when the base verdict cannot be read', async () => {
    // An outage is not a verdict. Reading an unanswered query as success would
    // make the one failure mode of this check a false green.
    expect(
      await run({ name: 'push', before: 'abc' }, releaseManaged, { baseVerdict: null }),
    ).toEqual({ ...all('true'), coverage: 'false' });
  });

  it('routes every changed area when a release commit carries source', async () => {
    expect(
      await run({ name: 'push', before: 'abc' }, [...releaseManaged, 'packages/server/src/app.ts']),
    ).toEqual({
      ...all('false'),
      lint: 'true',
      typecheck: 'true',
      test: 'true',
      contract_test: 'true',
      server_image: 'true',
    });
  });

  it('routes an ordinary push to main by its changed paths', async () => {
    expect(await run({ name: 'push', before: 'abc' }, ['docs/adr/0008-self-update.md'])).toEqual(
      all('false'),
    );
  });

  it('uses the same area routing after a server change reaches main', async () => {
    const changed = ['packages/server/src/app.ts'];
    const expected = await run({ name: 'pull_request', baseRef: 'main' }, changed);
    expect(await run({ name: 'push', before: 'abc' }, changed)).toEqual(expected);
    expect(expected.coverage).toBe('false');
  });

  it('fails broad on main when the previous commit is not green', async () => {
    expect(
      await run({ name: 'push', before: 'abc' }, ['docs/adr/0008-self-update.md'], {
        baseVerdict: 'completed/failure',
      }),
    ).toEqual({ ...all('true'), coverage: 'false' });
  });

  it('runs everything when the diff is empty, rather than reading it as inert', async () => {
    expect(await run({ name: 'push', before: 'abc' }, [])).toEqual({
      ...all('true'),
      coverage: 'false',
    });
  });

  it('skips duplicate expensive jobs only after the exact-checkout proof succeeded', async () => {
    const event = { name: 'pull_request', baseRef: 'main' };
    const changed = ['packages/server/src/app.ts'];
    expect(await run(event, changed, { reusePrChecks: true })).toEqual(all('false'));
    expect((await run(event, changed)).test).toBe('true');
    expect(
      await run(
        {
          ...event,
          releaseTrain: 'mobile',
          releasePr: '119',
          prHead: 'release-please--branches--main--components--mobile',
        },
        ['apps/mobile/app.config.ts'],
        { reusePrChecks: true },
      ),
    ).toEqual(all('false'));
  });

  it('runs everything on a manual dispatch, which has no base to diff against', async () => {
    expect(await run({ name: 'workflow_dispatch' }, [])).toEqual({
      ...all('true'),
      coverage: 'false',
    });
    expect(await run({ name: 'workflow_dispatch', checkSuite: 'server-image' }, [])).toEqual({
      ...all('false'),
      server_image: 'true',
    });
    await expect(
      run(
        {
          name: 'workflow_dispatch',
          checkSuite: 'server-image',
          releaseTrain: 'backend',
          releasePr: '119',
        },
        [],
      ),
    ).rejects.toThrow();
    expect(
      await run({ name: 'pull_request', checkSuite: 'server-image', baseRef: 'main' }, [
        'packages/server/src/app.ts',
      ]),
    ).not.toEqual({ ...all('false'), server_image: 'true' });
  });

  it('scopes generated release PR dispatches to their train', async () => {
    expect(
      await run(
        { name: 'workflow_dispatch', releaseTrain: 'backend', releasePr: '119' },
        releaseManaged,
      ),
    ).toEqual(all('false'));
    expect(
      await run({ name: 'workflow_dispatch', releaseTrain: 'mobile', releasePr: '119' }, []),
    ).toEqual({
      ...all('false'),
      mobile_app: 'true',
    });
    expect(
      await run({ name: 'workflow_dispatch', releaseTrain: 'website', releasePr: '119' }, []),
    ).toEqual(all('false'));
    expect(
      await run({ name: 'workflow_dispatch', releaseTrain: 'mobile-ota', releasePr: '119' }, []),
    ).toEqual(all('false'));
  });

  it('fails broad when a backend release dispatch cannot inherit a green base', async () => {
    expect(
      await run(
        { name: 'workflow_dispatch', releaseTrain: 'backend', releasePr: '119' },
        releaseManaged,
        { baseVerdict: 'completed/failure' },
      ),
    ).toEqual({ ...all('true'), coverage: 'false' });
  });

  it.each(['automation/promote-mobile-v1.2.3', 'automation/promote-mobile-ota-1.2.0'])(
    'scopes the workflow-owned OTA promotion PR %s',
    async (prHead) => {
      expect(
        await run(
          {
            name: 'pull_request',
            baseRef: 'main',
            releaseTrain: 'mobile-ota',
            releasePr: '138',
            prHead,
          },
          ['apps/mobile/ota-promotion.json'],
        ),
      ).toEqual(all('false'));
    },
  );

  it('scopes the Staging OTA release PR using its actual managed files', async () => {
    const manifest = JSON.parse(readFileSync('release-please-config.mobile-ota.json', 'utf8')) as {
      packages: { '.': { 'version-file': string; 'changelog-path': string } };
    };
    const config = manifest.packages['.'];
    const files = [
      config['version-file'],
      config['changelog-path'],
      '.release-please-manifest.mobile-ota.json',
    ];
    expect(
      await run(
        {
          name: 'pull_request',
          baseRef: 'main',
          releaseTrain: 'mobile-ota',
          releasePr: '138',
          prHead: 'release-please--branches--main--components--mobile-ota',
        },
        files,
      ),
    ).toEqual(all('false'));
  });

  it('scopes Release Please synchronize events to their owning train', async () => {
    expect(
      await run(
        {
          name: 'pull_request',
          baseRef: 'main',
          releaseTrain: 'mobile',
          releasePr: '205',
          prHead: 'release-please--branches--main--components--mobile',
        },
        ['apps/mobile/app.config.ts'],
      ),
    ).toEqual({ ...all('false'), mobile_app: 'true' });
    expect(
      await run(
        {
          name: 'pull_request',
          baseRef: 'main',
          baseSha: 'abc',
          releaseTrain: 'backend',
          releasePr: '195',
          prHead: 'release-please--branches--main--components--server',
        },
        [['CHANGE', 'LOG.md'].join('')],
      ),
    ).toEqual(all('false'));
  });

  it('does not inherit a backend release PR from a failed base', async () => {
    expect(
      await run(
        {
          name: 'pull_request',
          baseRef: 'main',
          baseSha: 'abc',
          releaseTrain: 'backend',
          releasePr: '195',
          prHead: 'release-please--branches--main--components--server',
        },
        [['CHANGE', 'LOG.md'].join('')],
        { baseVerdict: 'completed/failure' },
      ),
    ).toEqual({ ...all('true'), coverage: 'false' });
  });

  it('fails broad when a Release Please branch contains a foreign file', async () => {
    expect(
      await run(
        {
          name: 'pull_request',
          baseRef: 'main',
          releaseTrain: 'mobile',
          releasePr: '205',
          prHead: 'release-please--branches--main--components--mobile',
        },
        ['apps/mobile/app.config.ts', 'packages/server/src/app.ts'],
        {
          releaseFiles: ['apps/mobile/app.config.ts', 'packages/server/src/app.ts'],
        },
      ),
    ).toEqual({
      ...all('false'),
      lint: 'true',
      typecheck: 'true',
      test: 'true',
      contract_test: 'true',
      mobile_app: 'true',
      server_image: 'true',
    });
  });

  it('fails closed when an OTA promotion PR is not exactly workflow-owned', async () => {
    const event = {
      name: 'pull_request',
      baseRef: 'main',
      releaseTrain: 'mobile-ota' as const,
      releasePr: '138',
    };
    const ordinaryPromotionChecks = {
      ...all('false'),
      lint: 'true',
      typecheck: 'true',
      contract_test: 'true',
      mobile_app: 'true',
    };

    await expect(
      run(event, ['apps/mobile/ota-promotion.json'], { releaseAuthor: 'someone-else' }),
    ).resolves.toEqual(ordinaryPromotionChecks);
    await expect(
      run({ ...event, prHead: 'automation/promote-mobile-v1.2' }, [
        'apps/mobile/ota-promotion.json',
      ]),
    ).resolves.toEqual(ordinaryPromotionChecks);
    await expect(
      run(event, ['apps/mobile/ota-promotion.json', 'packages/server/src/app.ts'], {
        releaseFiles: ['apps/mobile/ota-promotion.json', 'packages/server/src/app.ts'],
      }),
    ).resolves.toEqual({ ...ordinaryPromotionChecks, test: 'true', server_image: 'true' });
  });

  it('rejects scoped dispatches that are not the generated Release Please PR', async () => {
    const event = {
      name: 'workflow_dispatch',
      releaseTrain: 'mobile' as const,
      releasePr: '119',
    };
    await expect(run(event, [], { releaseAuthor: 'someone-else' })).rejects.toThrow();
    await expect(
      run(event, [], { releaseFiles: ['packages/server/src/app.ts'] }),
    ).rejects.toThrow();
  });

  it('still gates a pull request on the changed paths', async () => {
    expect(
      await run({ name: 'pull_request', baseRef: 'main' }, ['packages/server/src/app.ts']),
    ).toEqual({
      ...all('false'),
      lint: 'true',
      typecheck: 'true',
      test: 'true',
      server_image: 'true',
    });
  });

  it('leaves native-only iOS changes to the macOS verification workflow', async () => {
    for (const file of [
      'apps/mobile/native/CertificatePinDelegate.swift',
      'apps/mobile/native/VerityPinnedTransport.swift',
      'scripts/ios-pinned-tls-smoke.sh',
      'scripts/ios-pinned-tls-smoke.swift',
    ]) {
      expect(await run({ name: 'pull_request', baseRef: 'main' }, [file]), file).toEqual(
        all('false'),
      );
    }

    // The UIKit harness is also a root-CI input. Keeping this path broad avoids
    // leaving the required ci-checks status absent if GitHub rejects the native
    // workflow before it can create a job.
    expect(
      await run({ name: 'pull_request', baseRef: 'main' }, [
        'scripts/ios-pinned-tls-smoke-app.swift',
      ]),
    ).toEqual({
      ...all('false'),
      lint: 'true',
      typecheck: 'true',
      test: 'true',
      server_image: 'true',
    });

    expect(nativePullRequestPaths).toEqual(
      expect.arrayContaining([
        'apps/mobile/app.config.ts',
        'apps/mobile/native/**',
        'apps/mobile/targets/**',
        'apps/mobile/package.json',
        'package-lock.json',
        'scripts/mobile-native-lock-changes.mjs',
        'scripts/ios-pinned-tls-smoke.sh',
        'scripts/ios-pinned-tls-smoke.swift',
        'scripts/ios-pinned-tls-smoke-app.swift',
      ]),
    );
  });

  it('skips every job on a release-please pull request', async () => {
    // This used to be a post-merge shortcut only, on the argument that the
    // allowlist, the two diff guards and the base's verdict did not exist on a
    // pull request. They do now — the detector runs the same three against
    // `pull_request.base.sha`, which is a commit on main with a verdict of its
    // own. What changes is only WHEN the same reasoning is applied: one step
    // earlier, on the PR release-please opens, instead of paying a full Server
    // image build and the Docker chain on the shared dev-server to test a version
    // bump and then skipping the identical commit minutes later.
    expect(
      await run({ name: 'pull_request', baseRef: 'main', baseSha: 'abc' }, releaseManaged),
    ).toEqual(all('false'));
  });

  it('runs everything on a pull request whose base has no green verdict', async () => {
    // The inheritance is the whole mechanism here too: without a completed success
    // to inherit there is nothing to stand on, and the skip must not invent one.
    expect(
      await run({ name: 'pull_request', baseRef: 'main', baseSha: 'abc' }, releaseManaged, {
        baseVerdict: 'completed/failure',
      }),
      // Not everything: without a verdict to inherit the files stop being inert and
      // fall through the ordinary path table, exactly as they did before the skip
      // reached pull requests.
    ).toEqual({ ...all('true'), coverage: 'false' });
  });

  it('still runs everything when a pull request touches source beside those paths', async () => {
    expect(
      await run({ name: 'pull_request', baseRef: 'main', baseSha: 'abc' }, [
        ...releaseManaged,
        'packages/server/src/app.ts',
      ]),
    ).toEqual({
      ...all('false'),
      lint: 'true',
      typecheck: 'true',
      test: 'true',
      contract_test: 'true',
      server_image: 'true',
    });
  });

  /**
   * The table used to fail open: a path no arm named matched nothing, so nothing
   * ran, and the pull request reported green on a suite that never started.
   *
   * Not a hypothetical. Measured against the arms as they were, 43 tracked files
   * that test sources name reached no `test` job — 25 because no arm matched them
   * at all (`deploy/docker-compose.yml`, four of the five workflow YAMLs this very
   * file parses, `deploy/gvisor/versions.env`, `renovate.json`), and 18 because
   * the arm that matched ran only the image build (`.dockerignore`,
   * `deploy/Dockerfile`, the toolkit's published hashes, `agent-seed/bin/git`).
   * The net at the bottom of this block is what keeps that from coming back.
   */
  it('routes the public Compose surface through its clean-install image gate', async () => {
    expect(
      await run({ name: 'pull_request', baseRef: 'main' }, ['deploy/docker-compose.yml']),
    ).toEqual({
      ...all('false'),
      lint: 'true',
      test: 'true',
      server_image: 'true',
    });
    expect(
      await run({ name: 'pull_request', baseRef: 'main' }, [
        'deploy/bin/verity-clean-install-smoke',
      ]),
    ).toEqual({
      ...all('false'),
      lint: 'true',
      test: 'true',
      server_image: 'true',
    });
  });

  it('routes the managed acceptance harness and host image through the image gate', async () => {
    for (const file of [
      'deploy/bin/verity-managed-install-smoke',
      'deploy/managed-install-ci.Dockerfile',
      'scripts/managed-install-acceptance.mjs',
      'scripts/fixtures/managed-install-repair-update.mjs',
    ]) {
      expect(await run({ name: 'pull_request', baseRef: 'main' }, [file])).toEqual({
        ...all('false'),
        lint: 'true',
        test: 'true',
        server_image: 'true',
      });
    }
  });

  // The narrow jobs stay narrow. A catch-all that also turned these on would put
  // a twelve-minute Docker matrix behind a one-line README fix, and each of them
  // covers a set of inputs that genuinely is bounded by path.
  it('leaves the expensive jobs to the arms that name them', async () => {
    const outputs = await run({ name: 'pull_request', baseRef: 'main' }, ['renovate.json']);
    for (const area of ['installer', 'mobile', 'mobile_app', 'server_image', 'agent_seed_drift']) {
      expect(outputs[area], `${area} should not be reachable through the catch-all`).toBe('false');
    }
  });

  it('runs nothing for documentation', async () => {
    expect(
      await run({ name: 'pull_request', baseRef: 'main' }, ['docs/adr/0000-not-a-real-adr.md']),
    ).toEqual(all('false'));
  });

  /** Documentation stays inert even when its tracked tree shape changes. */
  it('limits the inventory guard to packages and scripts', async () => {
    const doc = 'docs/adr/0000-not-a-real-adr.md';
    const event = { name: 'pull_request', baseRef: 'main' };
    expect(await run(event, [doc], { added: [doc] })).toEqual(all('false'));
    expect(await run(event, [doc], { deleted: [doc] })).toEqual(all('false'));
    // The case `--no-renames` is on the diff for. With rename detection the move
    // would report the destination alone; the source leaving is the half that makes
    // the inventory stale, and both halves land under the arm that runs nothing.
    const moved = 'docs/adr/0000-moved.md';
    expect(await run(event, [doc, moved], { deleted: [doc], added: [moved] })).toEqual(
      all('false'),
    );

    const source = 'packages/server/src/new-route.ts';
    expect(await run(event, [source], { added: [source] })).toMatchObject({ test: 'true' });
  });

  /**
   * A move is two facts, and rename detection reports one of them. Git's default
   * collapses `packages/server/src/x.ts` → `docs/x.md` to the destination alone, so
   * the arm table would read a server source file leaving the tree as a
   * documentation edit and never run the job that covers it. Asserted on
   * `server_image` rather than `test`, because the inventory guard sets `test` for
   * any appearance or disappearance — only a job the guard cannot reach proves the
   * source half arrived at the arms.
   */
  it('runs the source arm when a file is renamed out of it', async () => {
    const outputs = await run({ name: 'pull_request', baseRef: 'main' }, ['docs/x.md'], {
      deleted: ['packages/server/src/x.ts'],
      added: ['docs/x.md'],
      renamedFrom: ['packages/server/src/x.ts'],
    });
    expect(outputs.server_image).toBe('true');
    expect(outputs.test).toBe('true');
  });

  /**
   * The per-file net above already covers `app.config.ts`, but only as one entry in a
   * list it derives — a reordering that let an earlier arm answer for `apps/mobile/*`
   * would keep that green while this arm went dead. Pinned as exact outputs, on an
   * EDIT, so it is the arm being measured rather than the inventory guard.
   *
   * The second half is the reason the arm names one file instead of the directory:
   * an ordinary mobile source edit must NOT pull in the whole suite. Satisfying the
   * mention rule with `apps/mobile/*` would pass the first expectation and fail this
   * one, which is exactly the trade being pinned.
   */
  it('runs focused mobile checks for open client source', async () => {
    expect(
      await run({ name: 'pull_request', baseRef: 'main' }, ['apps/mobile/app.config.ts']),
    ).toEqual({
      ...all('false'),
      lint: 'true',
      typecheck: 'true',
      contract_test: 'true',
      mobile_app: 'true',
    });
    // Deliberately a path the repository does not track. The net below requires
    // every TRACKED file a suite names to reach the test job, so naming a real
    // screen here would demand the very `test=true` this case exists to deny.
    expect(
      await run({ name: 'pull_request', baseRef: 'main' }, [
        'apps/mobile/app/untracked-screen.tsx',
      ]),
    ).toEqual({
      ...all('false'),
      lint: 'true',
      typecheck: 'true',
      mobile_app: 'true',
    });
  });

  /**
   * The one arm that still deliberately runs nothing, so the one that has to be
   * proven rather than argued. Every other unnamed path now reaches the catch-all;
   * a file under this one reaches nothing, which is only sound while nothing any
   * job runs reads it.
   *
   * Any mention counts, not just a read call. After comments are stripped, a
   * documentation path appearing in executable test code is close enough to a
   * dependency to be worth failing on, and narrowing the arm is cheap.
   */
  it('keeps the documentation arm free of anything the suite touches', () => {
    // Two lines, unlike the release allowlist above: `docs/*)` then a bare `;;`.
    const inertArm = /\n +([^\n(]*docs[^\n(]*)\)\n +;;\n/.exec(detect?.run ?? '');
    const inert = (inertArm?.[1] ?? '').split('|');
    expect(inert, 'the inert arm is no longer where this test looks for it').toContain('docs/*');

    // The arm's other premise. `lint` runs the formatter over a glob rather than
    // over paths it names, so no scan of the suites can see that consumer — the
    // only thing keeping it away from this directory is `.prettierignore`, and
    // dropping the entry there would make the arm skip a check that now applies.
    const ignored = readFileSync('.prettierignore', 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#'));
    for (const pattern of inert) {
      expect(
        ignored.some((line) => pattern.startsWith(line)),
        `${pattern} runs no jobs, but .prettierignore no longer excludes it from the formatter`,
      ).toBe(true);
    }

    // Not every documentation path is inert: executable website assets live
    // below docs for static hosting, and the runbooks package suites pin are
    // read by those suites. Both are claimed by an arm above the fallback, and
    // `case` takes the first arm that matches. Read those arms back out of the
    // table rather than restating them — a restated list keeps this check
    // failing for a file that has since been given an arm, and keeps it passing
    // for one whose arm was deleted, which is the direction that costs a green.
    const matches = (pattern: string, file: string): boolean =>
      new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`).test(
        file,
      );
    const active = [
      ...(detect?.run ?? '')
        .slice(0, inertArm?.index ?? 0)
        .matchAll(/\n +([^\n(#]*docs[^\n(]*)\)\n/gu),
    ].flatMap((arm) => (arm[1] ?? '').split('|'));
    for (const pattern of active) {
      expect(
        inert.includes(pattern),
        `${pattern} was read as both routed and inert — the arm extraction has drifted`,
      ).toBe(false);
    }

    const documentation = tracked.filter(
      (file) =>
        !active.some((pattern) => matches(pattern, file)) &&
        inert.some((pattern) => matches(pattern, file)),
    );
    expect(documentation.length).toBeGreaterThan(10);

    for (const [suite, code] of suiteSources) {
      for (const file of documentation) {
        expect(
          mentions(code, file),
          `${suite} names ${file}, which the table treats as inert — either stop ` +
            'reading it there, or narrow the documentation arm in ci.yml',
        ).toBe(false);
      }
    }
  });

  /**
   * The net. Every tracked file that any suite names has to reach the `test` job,
   * whichever arm it lands in — that is the property the holes above violated, and
   * asserting it per file is what makes a new hole a failing test instead of a
   * quiet green. Before the catch-all arm, 25 files the suite reads matched no arm
   * at all and so ran nothing — among them deploy/docker-compose.yml, four of the
   * five workflow YAMLs this file parses, deploy/gvisor/versions.env and
   * renovate.json. The detector's own `run` block is a few hundred characters
   * below GitHub's hard ceiling, so that history lives here rather than there.
   *
   * Deliberately loose on what counts as "names": a bare mention in non-comment
   * code, not a proven read. A fixture path that only gets written costs one job
   * on one pull request; a genuine read that no job runs costs a false green.
   */
  it('runs the test job for every tracked file a suite names', async () => {
    const named = tracked.filter(
      (file) =>
        !suiteSources.some(([suite]) => suite === file) &&
        suiteSources.some(([, code]) => mentions(code, file)),
    );
    // A rewrite that broke the extraction would otherwise pass on an empty list.
    expect(named.length).toBeGreaterThan(20);

    for (const file of named) {
      const outputs = await run({ name: 'pull_request', baseRef: 'main' }, [file]);
      const packageSuiteReadsRuntimeArtifact =
        /^(deploy\/|agent-seed\/|features\/verity-sandbox-toolkit\/|\.dockerignore$|\.github\/workflows\/(?:ci|self-update)\.yml$)/.test(
          file,
        ) &&
        suiteSources.some(([suite, code]) => suite.startsWith('packages/') && mentions(code, file));
      expect(
        packageSuiteReadsRuntimeArtifact
          ? outputs.test === 'true'
          : outputs.test === 'true' ||
              outputs.contract_test === 'true' ||
              nativePullRequestFiles.ignores(file),
        `a suite reads ${file}, but changing it alone reaches neither a test job nor ` +
          'the native verification workflow — route it to one of them, or stop reading it',
      ).toBe(true);
    }
  }, 120_000);

  it.each(['knowledge-api.ts', 'session-file-schemas.ts', 'api-error.ts'])(
    'runs contract checks when extracted %s is the only changed file',
    async (name) => {
      const outputs = await run({ name: 'pull_request', baseRef: 'main' }, [
        `packages/mobile/src/${name}`,
      ]);
      expect(outputs).toEqual({
        ...all('false'),
        lint: 'true',
        typecheck: 'true',
        contract_test: 'true',
        mobile: 'true',
        mobile_app: 'true',
      });
    },
  );
});
