import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import ts from 'typescript';
import { parse } from 'yaml';
import { describe, expect, it } from 'vitest';

describe('restore host preparation', () => {
  const source = readFileSync('deploy/bin/verity-backup-restore-smoke', 'utf8');
  const definition = (name: string) => {
    const start = source.indexOf(`\n${name}() {\n`);
    const end = source.indexOf('\n}\n', start + 1);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    return source.slice(start + 1, end + 2);
  };
  it('applies the recovery image diagnostics to the current compiled backup modules', async () => {
    const work = await mkdtemp(join(tmpdir(), 'recovery-image-'));
    try {
      const command = definition('build_test_image').match(
        /^RUN node --input-type=module -e '(.*)'$/m,
      )?.[1];
      expect(command).toContain('"/app/packages/server/dist/backup/"');
      for (const moduleName of ['runtime', 'identity-request', 'scheduler']) {
        const code = readFileSync('packages/server/src/backup/' + moduleName + '.ts', 'utf8');
        const compiled = ts.transpileModule(code, {
          compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.ESNext },
        }).outputText;
        await writeFile(join(work, moduleName + '.js'), compiled);
      }
      const scheduler = join(work, 'scheduler.js');
      const original = readFileSync(scheduler, 'utf8');
      execFileSync(process.execPath, [
        '--input-type=module',
        '-e',
        command!.replace('"/app/packages/server/dist/backup/"', JSON.stringify(work + '/')),
      ]);
      expect(readFileSync(scheduler, 'utf8')).toBe(original);
      expect(readFileSync(join(work, 'runtime.js'), 'utf8')).toContain('BACKUP_ACCEPTANCE_FAILURE');
      expect(readFileSync(join(work, 'identity-request.js'), 'utf8')).toContain(
        'BACKUP_ACCEPTANCE_IDENTITY',
      );
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  });

  const digest = `ghcr.io/heey-global/verity/verity-server@sha256:${'a'.repeat(64)}`;
  // Runs the real begin_host/finish_host against a stubbed preparation.
  const adopt = async (prepare: string) => {
    const work = await mkdtemp(join(tmpdir(), 'restore-host-'));
    try {
      const result = spawnSync(
        'bash',
        [
          '-c',
          [
            'set -euo pipefail',
            'work=$WORK',
            'declare -A preparing=()',
            `prepare_host() { ${prepare}; }`,
            definition('begin_host'),
            definition('finish_host'),
            'begin_host x-fresh',
            'finish_host x-fresh',
            'printf "%s|%s|%s|%s" "$daemon_name" "${socket#"unix://$work"}" "$daemon_id" "$digest"',
          ].join('\n'),
        ],
        { encoding: 'utf8', env: { ...process.env, WORK: work } },
      );
      return result;
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  };
  const ready = `printf '%s\\n%s\\n' daemon-1 '${digest}' >"$work/fresh.ready"`;

  it('adopts a host only from a preparation that succeeded', async () => {
    const ok = await adopt(`mkdir "$work/fresh"; ${ready}`);
    expect(ok.status).toBe(0);
    expect(ok.stdout).toBe(`x-fresh|/fresh/docker.sock|daemon-1|${digest}`);
    // A background failure is visible only through `wait`. Adopting the
    // half-prepared host would run the restore against a daemon that may not
    // hold the candidate image, or not even be running.
    const failed = await adopt(`${ready}; false`);
    expect(failed.status).not.toBe(0);
    expect(failed.stderr).toContain('restore fixture host fresh preparation failed');
    expect(failed.stdout).toBe('');
  });

  it('retries a registry push that timed out, and only a bounded number of times', () => {
    // Runs the real push_image against a stub registry that fails `failures` times.
    const push = (failures: number) =>
      spawnSync(
        'bash',
        [
          '-c',
          [
            'set -euo pipefail',
            'calls=0',
            // `exit`, not a failed test: push_image calls inner as an `if` condition.
            `inner() { [[ "$*" == 'push --quiet ghcr.io/x:tag' ]] || exit 97; calls=$((calls + 1)); (( calls > ${failures} )); }`,
            'sleep() { :; }',
            definition('push_image'),
            'status=0; push_image ghcr.io/x:tag || status=$?',
            'printf "%s|%s" "$status" "$calls"',
          ].join('\n'),
        ],
        { encoding: 'utf8' },
      );
    expect(push(0).stdout).toBe('0|1');
    // One slow layer commit on a loaded runner used to fail the whole recovery leg.
    expect(push(2).stdout).toBe('0|3');
    const exhausted = push(5);
    expect(exhausted.stdout).toBe('1|3');
    expect(exhausted.stderr).toContain('attempt 3 of 3');
  });

  it('pushes to the restore registry only through the retrying helper', () => {
    const body = definition('push_image');
    const outside = source.replace(body, '');
    expect(outside).not.toMatch(/\binner push\b/u);
    expect(definition('prepare_host')).toMatch(/^\s*push_image "\$repo:/mu);
  });

  it('adopts every prepared host, the fresh one only after the original is gone', () => {
    const lines = source.split('\n');
    const at = (line: string) => lines.indexOf(line);
    for (const host of ['original', 'fresh', 'second']) {
      expect(at(`begin_host "$${host}"`)).toBeGreaterThanOrEqual(0);
    }
    expect(source.match(/^finish_host /gm)).toHaveLength(3);
    // The restore is original-host-free: preparing the fresh host early must
    // not let it be adopted while the original daemon still exists.
    expect(at('host_docker rm -f "$original" >/dev/null')).toBeGreaterThanOrEqual(0);
    expect(at('host_docker rm -f "$original" >/dev/null')).toBeLessThan(at('finish_host "$fresh"'));
    // An abandoned preparation would otherwise outlive the cleanup that
    // removes its daemon.
    expect(definition('cleanup')).toContain('kill "$pid"');
  });

  it('parks the installation before the ownership driver opens its repository', () => {
    // A live server runs maintenance under the repository lock right after the
    // capture verify-api waits for; the driver then fails on a busy lock, but
    // only when the timing lines up, so the leg flakes instead of failing.
    const lines = source.split('\n');
    const sites = lines.flatMap((line, index) =>
      line === 'run_driver owned-maintenance' ? [index] : [],
    );
    // One site per accepted host: the first and the second ownership host.
    expect(sites).toHaveLength(2);
    for (const site of sites) expect(lines[site - 1]).toBe('park_installation');
  });

  it('parks only once no container is left running', () => {
    const park = (afterStop: string, psFails = false) =>
      spawnSync(
        'bash',
        [
          '-c',
          [
            'set -euo pipefail',
            'stopped=0',
            `inner() { case $1 in ps) ${psFails ? 'return 1' : ':'}; if [[ $stopped = 0 ]]; then printf 'c1\\nc2\\n'; else printf '%s' '${afterStop}'; fi ;; stop) shift; printf 'stop %s\\n' "$*" >&2; stopped=1 ;; esac; }`,
            definition('park_installation'),
            'park_installation',
          ].join('\n'),
        ],
        { encoding: 'utf8' },
      );
    const parked = park('');
    expect(parked.status).toBe(0);
    expect(parked.stderr).toBe('stop c1 c2\n');
    // A container that survives the stop (or a restart policy bringing one
    // back) would still hold the lock the ownership driver needs.
    const survivor = park('c3');
    expect(survivor.status).not.toBe(0);
    expect(survivor.stderr).toContain('still running after stop: c3');
    // An unreachable daemon lists nothing; that must not pass as parked.
    const unlisted = park('', true);
    expect(unlisted.status).not.toBe(0);
    expect(unlisted.stderr).not.toContain('stop ');
  });

  it('keeps restore daemon sockets within the Linux Unix-socket path limit', () => {
    const assignment = source.match(/^ {2}local socket_dir=(.+)$/m)?.[0];
    expect(assignment).toBeDefined();
    const workTemplate = source.match(/^work=\$\(mktemp -d "(.+)"\)$/m)?.[1];
    expect(workTemplate).toBeDefined();
    const paths = ['original', 'fresh', 'second'].map((host) =>
      execFileSync(
        'bash',
        [
          '-c',
          `RUNNER_TEMP=/home/runner/work/_temp; work="${workTemplate}"; daemon_name="$1"; socket_path() { ${assignment}; printf '%s' "$socket_dir/docker.sock"; }; socket_path`,
          'socket-guard',
          `verity-backup-restore-dind-40510879161-1-acceptance-${host}`,
        ],
        { encoding: 'utf8' },
      ),
    );
    expect(new Set(paths).size).toBe(3);
    // Linux sockaddr_un reserves one of its 108 bytes for the terminating NUL.
    for (const path of paths) expect(Buffer.byteLength(path)).toBeLessThanOrEqual(107);
  });
});

type Step = {
  name?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
};

describe('recovery matrix legs', () => {
  const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
    jobs: {
      'server-image-build': { steps: (Step & { with?: Record<string, string> })[] };
      'server-image': {
        env: Record<string, string>;
        steps: Step[];
        strategy: { matrix: { include: { installer: string }[] } };
      };
    };
  };
  const job = workflow.jobs['server-image'];
  const archive = String(
    workflow.jobs['server-image-build'].steps.find(
      (entry) => entry.name === 'Build Verity server image',
    )?.with?.outputs ?? '',
  )
    .replace(/^type=docker,dest=/, '')
    .replace('${{ runner.temp }}', '$RUNNER_TEMP')
    .replace(/\$\{\{ env\.(\w+) \}\}/g, (_, name: string) => job.env[name] ?? '');
  const recovery = readFileSync('deploy/bin/verity-backup-restore-smoke', 'utf8');
  const dispatch = recovery.match(/^case "\$part" in\n([\s\S]*?)^esac$/m)?.[1] ?? '';
  const parts = [...dispatch.matchAll(/^([a-z][a-z-]*)\)\n([\s\S]*?)^;;$/gm)];
  const runners = job.steps.filter((entry) =>
    entry.run?.includes('deploy/bin/verity-backup-restore-smoke '),
  );
  const runner = runners[0];
  // Other legs build the same fixture for themselves; this one serves recovery.
  const builders = job.steps.filter(
    (entry) =>
      entry !== runner &&
      entry.if === runner?.if &&
      entry.run?.includes('--file deploy/gvisor-ci.Dockerfile'),
  );
  const builder = builders[0];
  const legs = job.strategy.matrix.include
    .map((leg) => leg.installer)
    .filter((installer) => installer.startsWith('recovery'));

  // Runs the real fixture and recovery steps in order against a stubbed docker,
  // sharing one RUNNER_TEMP the way consecutive steps of a job do.
  const runLeg = async (leg: string, build: string) => {
    const temp = await mkdtemp(join(tmpdir(), 'verity-recovery-leg-'));
    try {
      const env = {
        ...process.env,
        ...job.env,
        GITHUB_RUN_ID: '123',
        GITHUB_RUN_ATTEMPT: '1',
        RECOVERY_LEG: leg,
        RUNNER_TEMP: temp,
      };
      const stub = `docker() { if [[ $1 = build ]]; then ${build}; fi; }`;
      const started = spawnSync('bash', ['-c', `${stub}\n${builder?.run}\nwait`], {
        encoding: 'utf8',
        env,
      });
      expect(started.status).toBe(0);
      const smoke = spawnSync(
        'bash',
        [
          '-c',
          [
            stub,
            'function deploy/bin/verity-backup-restore-smoke() { printf "%s\\n" "$@"; }',
            runner?.run,
          ].join('\n'),
        ],
        // A wait that never ends must fail here rather than block the suite.
        { encoding: 'utf8', env, timeout: 20_000 },
      );
      const tags = join(temp, 'tags');
      const built = existsSync(tags) ? readFileSync(tags, 'utf8').trim().split('\n') : [];
      return { ...smoke, built, archive: archive.replace('$RUNNER_TEMP', temp) };
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  };

  const scenarios = (source: string) => source.split(/^echo '--- recovery: /m).slice(1);

  it('assigns every recovery scenario to exactly one part', () => {
    const name = (scenario: string) => scenario.split("'\n", 1)[0];
    const assigned = parts.flatMap(([, part, body]) => {
      const covered = scenarios(body);
      expect(covered.length).toBeGreaterThan(0);
      expect(body).toContain(`echo 'Recovery ${part} passed:`);
      // A surviving banner alone cannot demonstrate that its scenario still runs.
      for (const scenario of covered) {
        expect(scenario, name(scenario)).toMatch(
          /^ *(?:run_driver (?!begin\b|abort\b)\S+|expect_interruption |run_identity_helper$|accept_new_identity$)/m,
        );
      }
      return covered.map(name);
    });
    // An unassigned scenario would run outside the dispatch or be skipped altogether.
    expect(assigned).toEqual(scenarios(recovery).map(name));
    expect(assigned).toHaveLength(15);
    expect(new Set(assigned).size).toBe(assigned.length);
  });

  it('checks recovery after aborts on both rejection and acceptance hosts', () => {
    const body = (name: string) => parts.find(([, part]) => part === name)?.[2] ?? '';
    const rejection = scenarios(body('rejection'));
    expect(rejection.at(-1)).toMatch(/^successful restore after all aborts'\n/);
    expect(rejection.at(-1)).toContain(
      'run_driver assert-restored\nrun_driver advance\ninside jq -e \'.phase == "accepted"\'',
    );
    // Keep publication abort and the installer acceptance on the same host.
    const [publication, preserved] = scenarios(body('acceptance'));
    expect(publication).toMatch(
      /^interrupted publication and abort restore only owned resources'\n/,
    );
    expect(publication).toMatch(
      /^expect_interruption promote\nrun_driver abort\nrun_driver assert-aborted$/m,
    );
    expect(preserved).toMatch(/^preserved identity,/);
    expect(preserved).toMatch(/^activate_installer$/m);
  });

  it('runs distinct parts against the same candidate archive', async () => {
    expect(runners).toHaveLength(1);
    expect(legs.toSorted()).toEqual(parts.map(([, part]) => `recovery-${part}`).toSorted());
    expect(new Set(legs).size).toBe(legs.length);
    expect(runner?.if).toBe("startsWith(matrix.installer, 'recovery-')");
    expect(runner?.env?.RECOVERY_LEG).toBe('${{ matrix.installer }}');
    const managed = job.steps.find((entry) =>
      entry.run?.includes('deploy/bin/verity-managed-install-smoke '),
    );
    expect(managed?.run).not.toContain('verity-backup-restore-smoke');
    for (const leg of legs) {
      // The smoke receives the tag the fixture step actually built, not one
      // the recovery step merely names.
      const result = await runLeg(leg, 'printf "%s\\n" "${@: -2:1}" >>"$RUNNER_TEMP/tags"');
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      const lines = result.stdout.trim().split('\n');
      expect(lines.slice(0, 2)).toEqual([leg.slice('recovery-'.length), job.env.VERITY_CI_IMAGE]);
      expect(lines.at(-1)).toBe(result.archive);
      expect(result.built).toHaveLength(2);
      expect(lines.at(-2)).toBe(result.built.at(-1));
      expect(lines.at(-2)).toContain(leg);
    }
  });

  it('builds the daemon fixture while the candidate archive downloads', () => {
    expect(builders).toHaveLength(1);
    expect(builder?.run).toContain('--file deploy/managed-install-ci.Dockerfile');
    const at = (step?: Step) => job.steps.indexOf(step as Step);
    const download = job.steps.find((entry) =>
      entry.uses?.startsWith('actions/download-artifact@'),
    );
    // After the download the build would sit on the critical path again.
    expect(at(builder)).toBeLessThan(at(download));
    expect(at(download)).toBeLessThan(at(runner));
    // Holding the step's output open would make the runner wait for the build.
    expect(builder?.run).toMatch(/<\/dev\/null >"\$fixture_dir\/build\.log" 2>&1 &$/m);
  });

  it('refuses a fixture whose build failed', async () => {
    // Without the recorded status, the smoke would start daemons from a stale
    // or missing fixture image and fail far from the cause, or not at all.
    const result = await runLeg(legs[0] ?? '', 'return 3');
    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('recovery daemon fixture build failed or did not finish');
  });

  it('refuses a fixture build that ended without a status', async () => {
    // Killing the builder before it records a status must neither hang the
    // step until the job timeout nor let the smoke run.
    const result = await runLeg(legs[0] ?? '', 'kill -KILL $BASHPID');
    expect(result.status).not.toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('recovery daemon fixture build failed or did not finish');
  });
});
