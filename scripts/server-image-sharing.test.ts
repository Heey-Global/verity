import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { parse } from 'yaml';
import { afterEach, describe, expect, it } from 'vitest';
type Step = {
  id?: string;
  name?: string;
  uses?: string;
  with?: Record<string, string | number | boolean>;
  run?: string;
  env?: Record<string, string>;
  if?: string;
  'working-directory'?: string;
  'timeout-minutes'?: number;
  'continue-on-error'?: boolean;
};
type Job = {
  needs?: string[];
  steps?: Step[];
  env?: Record<string, string>;
  outputs?: Record<string, string>;
  permissions?: Record<string, string>;
};
const workflow = (name: string) =>
  parse(readFileSync(`.github/workflows/${name}.yml`, 'utf8')) as { jobs: Record<string, Job> };

const { jobs } = workflow('ci');
const producer = jobs['server-image-build'];
const consumers = jobs['server-image'];
const builds = Object.values(jobs)
  .flatMap((job) => job.steps ?? [])
  .filter((step) => step.name === 'Build Verity server image');
const split = producer.steps?.find((step) => step.name === 'Split Server image archive');
const uploads = (producer.steps ?? []).filter((step) =>
  step.uses?.startsWith('actions/upload-artifact@'),
);
const download = consumers.steps?.find((step) => step.name === 'Download Server image archive');
const runId = '4242';

describe('shared CI image', () => {
  it('builds once and distributes the same archive to every installer path', () => {
    expect(builds).toHaveLength(1);
    expect(consumers.needs).toContain('server-image-build');
    expect(jobs['ci-checks'].needs).toContain('server-image-build');
    const gate = jobs['ci-checks'].steps?.find(
      (step) => step.name === 'Verify all required jobs succeeded',
    );
    expect(gate?.run).toContain('require_when_changed server-image-build');
    expect(producer.env?.VERITY_CI_IMAGE).toBe(consumers.env?.VERITY_CI_IMAGE);
    expect(consumers.env?.VERITY_CI_IMAGE).not.toContain('github.run_attempt');
    expect(consumers.env?.VERITY_CI_IMAGE_ARCHIVE).not.toContain('github.run_attempt');
    expect(producer.env?.VERITY_CI_IMAGE_ARCHIVE).toBe(consumers.env?.VERITY_CI_IMAGE_ARCHIVE);
    expect(consumers.steps?.some((step) => step.name === 'Build Verity server image')).toBe(false);
    // The split step reads the file the docker exporter wrote.
    expect(String(builds[0].with?.outputs)).toBe(
      'type=docker,dest=${{ runner.temp }}/${{ env.VERITY_CI_IMAGE_ARCHIVE }}',
    );
    expect(split?.['working-directory']).toBe('${{ runner.temp }}');
    expect(download?.['working-directory']).toBe('${{ runner.temp }}');
    // The consumer compares against the producer's digest, carried by a job
    // output so a failed consumer rerun still reads the successful build's.
    expect(producer.outputs?.archive_sha256).toBe(`\${{ steps.${split?.id}.outputs.sha256 }}`);
    expect(download?.env?.ARCHIVE_SHA256).toBe(
      '${{ needs.server-image-build.outputs.archive_sha256 }}',
    );
    // `gh run download` needs the Actions API; nothing in this job writes.
    expect(consumers.permissions).toEqual({ actions: 'read', contents: 'read' });
    for (const upload of uploads) {
      // Failed-job reruns reuse the successful producer's artifacts and image tag.
      expect(upload.with?.name).not.toContain('github.run_attempt');
      expect(upload.with?.overwrite).toBe(true);
      expect(Number(upload.with?.['retention-days'])).toBeGreaterThanOrEqual(30);
      expect(upload.with?.['compression-level']).toBe(0);
      expect(upload.with?.['if-no-files-found']).toBe('error');
      expect(upload.if).toBeUndefined();
    }
  });
});

// Runs the producer's split step, publishes what its upload steps name, then
// runs the consumer's download step against a `gh` stub serving exactly those
// artifacts. A part the producer forgets to upload, a renamed artifact or a
// reordered reassembly would otherwise only surface as a broken `docker load`
// on a real runner — or, for a reorder that still parses, not at all.
describe('split image archive round trip', () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  const expand = (value: string, temp: string) =>
    value.replaceAll('${{ runner.temp }}', temp).replaceAll('${{ github.run_id }}', runId);

  const setup = () => {
    const root = mkdtempSync(join(tmpdir(), 'ci-image-split-'));
    roots.push(root);
    const producerTemp = join(root, 'producer');
    const consumerTemp = join(root, 'consumer');
    const store = join(root, 'artifacts');
    const bin = join(root, 'bin');
    for (const dir of [producerTemp, consumerTemp, store, bin]) mkdirSync(dir);
    // Serves `gh run download <run> --repo <r> --name <artifact> --dir <dir>`.
    writeFileSync(
      join(bin, 'gh'),
      `#!/usr/bin/env bash
set -euo pipefail
[[ "$1 $2 $3" == "run download ${runId}" ]]
shift 3
while (($#)); do
  case "$1" in
    --name) name=$2; shift 2 ;;
    --dir) dir=$2; shift 2 ;;
    *) shift ;;
  esac
done
[[ -d "${store}/$name" ]] || { echo "no artifact $name" >&2; exit 1; }
mkdir -p "$dir"
cp "${store}/$name"/* "$dir/"
`,
    );
    // The retry backoff is not under test.
    writeFileSync(join(bin, 'sleep'), '#!/bin/sh\nexit 0\n');
    chmodSync(join(bin, 'gh'), 0o755);
    chmodSync(join(bin, 'sleep'), 0o755);
    const archiveName = 'verity-server-ci-test.tar';
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      VERITY_CI_IMAGE_ARCHIVE: archiveName,
      GITHUB_RUN_ID: runId,
      GITHUB_REPOSITORY: 'example/verity',
    };
    // Not a multiple of eight, so the last part differs in size.
    const original = randomBytes(8 * 4099 + 5);
    writeFileSync(join(producerTemp, archiveName), original);
    const producerOutput = join(root, 'producer-output');
    writeFileSync(producerOutput, '');
    execFileSync('bash', ['-c', split!.run!], {
      cwd: producerTemp,
      env: { ...env, GITHUB_OUTPUT: producerOutput },
    });
    const sha256 = /^sha256=([0-9a-f]{64})$/m.exec(readFileSync(producerOutput, 'utf8'))?.[1];
    for (const upload of uploads) {
      const name = expand(String(upload.with?.name), producerTemp);
      const path = expand(String(upload.with?.path), producerTemp);
      mkdirSync(join(store, name));
      copyFileSync(path, join(store, name, basename(path)));
    }
    const consume = (archiveSha256 = sha256 ?? '') =>
      execFileSync('bash', ['-c', download!.run!], {
        cwd: consumerTemp,
        env: { ...env, ARCHIVE_SHA256: archiveSha256 },
        stdio: 'pipe',
      });
    return { original, sha256, store, consumerTemp, archiveName, consume };
  };

  it('reassembles the byte-identical archive the producer built', () => {
    const { original, sha256, consumerTemp, archiveName, consume } = setup();
    expect(sha256).toBe(createHash('sha256').update(original).digest('hex'));
    expect(uploads).toHaveLength(8);
    consume();
    expect(readFileSync(join(consumerTemp, archiveName)).equals(original)).toBe(true);
  });

  it('fails when a part is missing', () => {
    const { store, consume } = setup();
    rmSync(join(store, `server-image-${runId}-part-5`), { recursive: true });
    expect(() => consume()).toThrow();
  });

  it('fails when parts are swapped', () => {
    const { store, consume } = setup();
    const first = join(store, `server-image-${runId}-part-1`, 'part-1');
    const second = join(store, `server-image-${runId}-part-2`, 'part-2');
    const bytes = readFileSync(first);
    copyFileSync(second, first);
    writeFileSync(second, bytes);
    expect(() => consume()).toThrow(/does not match/);
  });

  it('refuses to run without the producer digest', () => {
    const { consume } = setup();
    expect(() => consume('')).toThrow();
  });
});
