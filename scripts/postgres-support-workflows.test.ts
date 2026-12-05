import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * How the release and CI workflows carry the PostgreSQL pins (ADR 0008 D14): the
 * single new-install pin older Updaters read, the support catalog that keeps every
 * supported major maintained, and the CI smoke that starts the Server against each.
 */
interface WorkflowStep {
  id?: string;
  if?: string;
  name?: string;
  run?: string;
  with?: Record<string, string>;
}
interface Workflow {
  jobs: Record<string, { steps?: WorkflowStep[] }>;
}
const steps = (workflow: Workflow, job: string): WorkflowStep[] => workflow.jobs[job]?.steps ?? [];

describe('the CI Server image and its PostgreSQL pins', () => {
  const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as Workflow;
  const buildJob = { steps: steps(workflow, 'server-image-build') };
  const build = buildJob.steps.find((step) => step.name === 'Build Verity server image');
  const smoke = steps(workflow, 'server-image').find(
    (step) => step.name === 'Smoke-test Verity server image',
  );

  // A script the image job runs must also start that job when it changes; otherwise an
  // edit to the upgrade smoke passes CI without the smoke ever running.
  it('runs the image job whenever a script it runs changes', () => {
    const scripts = new Set(
      steps(workflow, 'server-image').flatMap((step) =>
        [...(step.run ?? '').matchAll(/\.github\/scripts\/[\w.-]+\.mjs/g)].map((match) => match[0]),
      ),
    );
    expect(scripts).toContain('.github/scripts/postgres-upgrade-smoke.mjs');
    // Run the workflow's own classification rather than searching its text: in a
    // shell `case` the first matching pattern wins, so a broader glob earlier in the
    // list would decide, whatever an arm further down says.
    const detect =
      steps(workflow, 'resolve-check-plan').find((step) => step.id === 'detect')?.run ?? '';
    const lines = detect.split('\n');
    const starts = lines.flatMap((line, index) =>
      line.trim() === 'case "$file" in' ? [index] : [],
    );
    // The last top-level `case "$file"` is the per-file classification of the changed list.
    const start = starts.at(-1) ?? -1;
    expect(start).toBeGreaterThan(-1);
    const indent = /^\s*/.exec(lines[start]!)![0];
    const end = lines.findIndex((line, index) => index > start && line === `${indent}esac`);
    expect(end).toBeGreaterThan(start);
    const classify = lines.slice(start, end + 1).join('\n');
    for (const script of scripts) {
      const verdict = execFileSync(
        'bash',
        [
          '-c',
          `file="$1"\nserver_image=false\n${classify}\nprintf %s "$server_image"`,
          'classify',
          script,
        ],
        { encoding: 'utf8' },
      );
      expect(verdict, script).toBe('true');
    }
  });

  it('builds the recovery candidate with the real pinned PostgreSQL image label', async () => {
    const resolve = buildJob.steps.find((step) => step.id === 'postgres');
    expect(resolve?.run).toBeDefined();
    const root = await mkdtemp(join(tmpdir(), 'ci-postgres-pin-'));
    const output = join(root, 'output');
    try {
      execFileSync('bash', ['-c', resolve!.run!], {
        env: { ...process.env, GITHUB_OUTPUT: output },
      });
      const compose = parse(readFileSync('deploy/docker-compose.yml', 'utf8'));
      const catalog = JSON.parse(readFileSync('deploy/postgres/support.json', 'utf8'));
      const lines = readFileSync(output, 'utf8').trim().split('\n');
      expect(lines).toContain(`image=${compose.services.postgres.image}`);
      // The candidate carries every maintained major, as a release does, so the
      // managed and recovery legs exercise the label the Updater actually reads.
      const support = lines.find((line) => line.startsWith('support='));
      expect(
        JSON.parse(Buffer.from(support!.slice('support='.length), 'base64').toString('utf8')),
      ).toEqual(catalog);
      expect(build?.with?.['build-args']).toContain(
        'VERITY_BUNDLED_POSTGRES_IMAGE=${{ steps.postgres.outputs.image }}',
      );
      expect(build?.with?.['build-args']).toContain(
        'VERITY_BUNDLED_POSTGRES_SUPPORT=${{ steps.postgres.outputs.support }}',
      );
      const dockerfile = readFileSync('deploy/Dockerfile', 'utf8');
      expect(dockerfile).toContain(
        'LABEL org.verity.postgres-image=${VERITY_BUNDLED_POSTGRES_IMAGE}',
      );
      expect(dockerfile).toContain(
        'LABEL org.verity.postgres-support=${VERITY_BUNDLED_POSTGRES_SUPPORT}',
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('carries the pins as labels, never as image environment', () => {
    // `managed-server-owner.ts` keeps exactly one image-provided environment
    // exemption; a second re-opens the spec/image disagreement that once stopped
    // the Updater starting its Server.
    const dockerfile = readFileSync('deploy/Dockerfile', 'utf8');
    for (const name of ['VERITY_BUNDLED_POSTGRES_IMAGE', 'VERITY_BUNDLED_POSTGRES_SUPPORT']) {
      expect(dockerfile).toContain(`ARG ${name}=`);
      expect(dockerfile).not.toContain(`ENV ${name}`);
    }
  });

  it('checks the built image still carries the catalog label intact', () => {
    const verify = steps(workflow, 'server-image').find(
      (step) => step.name === 'Verify the PostgreSQL support label survived the build',
    );
    expect(verify?.run).toContain('org.verity.postgres-support');
    expect(verify?.run).toContain('node scripts/postgres-support.mjs verify-label');
    // The image is on the host daemon only in the leg the image smoke runs in.
    expect(verify?.if).toBe(smoke?.if);
  });

  it('starts the Server against every PostgreSQL major the release maintains', () => {
    // A hard-coded image here kept proving one major while the release maintained
    // two; the older line would only fail on the hosts that run it.
    expect(smoke?.run).toContain('node scripts/postgres-support.mjs images');
    expect(smoke?.run).toContain('"$postgres_image"');
    expect(smoke?.run).not.toMatch(/^\s*postgres:\d+[^\s]*\s*$/m);
  });
});

describe('the released Server image and its PostgreSQL pins', () => {
  const workflow = parse(readFileSync('.github/workflows/release.yml', 'utf8')) as Workflow;

  it('labels the Server image with the PostgreSQL pin the compose file carries', () => {
    // ADR 0008 D14. Without this wiring a Renovate bump to the compose pin
    // reaches an installed host exactly once, at bootstrap, and its database is
    // never patched again — which is precisely the state this test exists to
    // stop the release workflow from silently returning to.
    const server = { steps: steps(workflow, 'build-server') };
    const resolve = server.steps.find((step) => step.name === 'Resolve the bundled PostgreSQL pin');
    expect(resolve?.id).toBe('postgres');
    // Read out of the compose file, so the line Renovate bumps stays the one
    // source of truth and cannot drift from what a fresh install bootstraps.
    expect(resolve?.run).toContain('deploy/docker-compose.yml');

    const build = server.steps.find((step) => step.name?.startsWith('Build + push'));
    expect(build?.with?.['build-args']).toContain(
      'VERITY_BUNDLED_POSTGRES_IMAGE=${{ steps.postgres.outputs.image }}',
    );
    // Every maintained major, so a host one major behind the new-install default
    // keeps receiving its own fixes (deploy/postgres/support.json).
    expect(resolve?.run).toContain('node scripts/postgres-support.mjs check');
    // Assigned before `echo`, so a failing script fails the step instead of baking
    // an empty label.
    expect(resolve?.run).toContain('support="$(node scripts/postgres-support.mjs label)"');
    expect(resolve?.run).toContain('echo "support=${support}"');
    expect(build?.with?.['build-args']).toContain(
      'VERITY_BUNDLED_POSTGRES_SUPPORT=${{ steps.postgres.outputs.support }}',
    );
    expect(
      Object.values(workflow.jobs).some((job) =>
        (job.steps ?? []).some((step) =>
          step.run?.includes('node scripts/postgres-support.mjs registry'),
        ),
      ),
    ).toBe(true);

    const dockerfile = readFileSync('deploy/Dockerfile', 'utf8');
    expect(dockerfile).toContain('ARG VERITY_BUNDLED_POSTGRES_IMAGE=');
    // A LABEL and not an ENV: `managed-server-owner.ts` keeps exactly one
    // image-provided environment exemption, and a second one re-opens the
    // spec/image disagreement that once stopped the Updater starting its Server.
    expect(dockerfile).toContain(
      'LABEL org.verity.postgres-image=${VERITY_BUNDLED_POSTGRES_IMAGE}',
    );
    expect(dockerfile).not.toContain('ENV VERITY_BUNDLED_POSTGRES_IMAGE');

    // The extractor's own contract: exactly one digest-pinned postgres image in
    // the file it reads, or the release fails rather than guessing.
    const compose = readFileSync('deploy/docker-compose.yml', 'utf8');
    const pins = compose.match(/^\s*image:\s*postgres:\S+@sha256:[0-9a-f]{64}\s*$/gm);
    expect(pins).toHaveLength(1);
  });
});

describe('the CI upgrade smoke', () => {
  const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as Workflow;
  const step = steps(workflow, 'server-image').find(
    (candidate) => candidate.name === 'Verify guided PostgreSQL major upgrades against real data',
  );
  const script = readFileSync('.github/scripts/postgres-upgrade-smoke.mjs', 'utf8');

  it('runs every upgrade the catalog offers, not a list of its own', () => {
    // A hand-written image pair would keep passing after the catalog moved on.
    expect(step?.run).toContain('node scripts/postgres-support.mjs upgrades');
    expect(step?.run).toContain('.github/scripts/postgres-upgrade-smoke.mjs');
    expect(step?.if).toBe("matrix.installer == 'compose'");
  });

  it('imports only what the Server build actually exports', () => {
    // The script loads the compiled modules by path inside the image, outside any type
    // check; a rename would otherwise surface only as a CI failure in the image job.
    const imports = [
      ...script.matchAll(/import \{([^}]+)\} from '\/app\/packages\/server\/dist\/([^']+)\.js'/g),
    ];
    expect(imports.length).toBeGreaterThan(0);
    for (const [, names, module] of imports) {
      const source = readFileSync(`packages/server/src/${module!}.ts`, 'utf8');
      for (const name of names!
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean))
        expect(source).toMatch(
          new RegExp(
            `export (async )?(function|const|class) ${name}\\b|export \\{[^}]*\\b${name}\\b`,
          ),
        );
    }
  });
});
