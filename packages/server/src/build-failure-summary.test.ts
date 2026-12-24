import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUILD_TIMEOUT_MS,
  buildOutputTail,
  buildTimeoutMs,
  describeBuildTimeout,
} from './build-failure-summary.js';
import { BuildStorage, type BuildStorageLease } from './build-storage.js';
import { defaultDevcontainerBuildSpawner } from './provisioner.js';

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'verity-build-summary-'));
  roots.push(root);
  return root;
}

const bar = (percent: number) =>
  `|${'■'.repeat(percent * 0.8).padEnd(80)}| ${String(percent).padStart(3)}% of 170.4 MiB`;

// Plain BuildKit progress as the devcontainer CLI relays it: a finished step, a
// step that stalls after a Playwright browser download, and an earlier cached one.
const stalledOutput = [
  '[2026-11-30T13:10:02.114Z] Start: Run: docker buildx build --load ...',
  '#8 [dev 2/6] COPY package.json package-lock.json ./',
  '#8 CACHED',
  '',
  '#9 [dev 3/6] RUN npm ci',
  '#9 12.03 added 812 packages in 11s',
  '#9 DONE 12.4s',
  '',
  '#10 [dev 4/6] RUN npx -y playwright install --with-deps chromium',
  '#10 1.904 Downloading Chromium 141.0.7390.37 (playwright build v1194)',
  ...[10, 50, 90, 100].map((p, i) => `#10 ${(3 + i * 7).toFixed(3)} ${bar(p)}`),
].join('\n');

function timedOut(output: string, timeoutMs = 30 * 60_000) {
  return Object.assign(new Error('Build command timed out'), {
    stdout: output,
    stderr: '\nBuild command timed out',
    [BUILD_TIMEOUT_MS]: timeoutMs,
  });
}

describe('describeBuildTimeout', () => {
  it('names the limit, the still-running step and its last output', () => {
    expect(describeBuildTimeout('build/export', timedOut(stalledOutput), 30 * 60_000)).toBe(
      'build/export timed out after 30 min in step [dev 4/6] RUN npx -y playwright install ' +
        `--with-deps chromium; its last output, 24 s into the step, was "${bar(100)}"`,
    );
  });

  it('does not blame a step that finished, even when it wrote the last line', () => {
    const output = [
      '#11 [dev 5/6] RUN apt-get update',
      '#11 4.000 Reading package lists...',
      '#12 [dev 6/6] RUN make',
      '#12 2.000 compiling',
      '#11 DONE 9.1s',
    ].join('\n');
    expect(describeBuildTimeout('build/export', timedOut(output), 60_000)).toBe(
      'build/export timed out after 1 min in step [dev 6/6] RUN make; its last output, ' +
        '2 s into the step, was "compiling"',
    );
  });

  it('separates a later build that reuses step numbers and names unbracketed steps', () => {
    const output = [
      '#3 [dev 1/2] RUN npm ci',
      '#3 DONE 9.1s',
      '#3 [uid 1/1] RUN usermod -u 1000 node',
      '#3 0.400 usermod: no changes',
      '#3 [uid 1/1] RUN usermod -u 1000 node',
      '#4 exporting to image',
      '#4 exporting layers',
    ].join('\n');
    expect(describeBuildTimeout('build/export', timedOut(output), 60_000)).toBe(
      'build/export timed out after 1 min in step exporting to image; it wrote no output',
    );
    expect(describeBuildTimeout('build/export', timedOut(output.split('\n#4')[0]!), 60_000)).toBe(
      'build/export timed out after 1 min in step [uid 1/1] RUN usermod -u 1000 node; its ' +
        'last output, 0 s into the step, was "usermod: no changes"',
    );
  });

  it('reports a silent step and falls back to the limit alone without BuildKit steps', () => {
    expect(
      describeBuildTimeout('build/export', timedOut('#4 [dev 1/2] RUN sleep 9999'), 30 * 60_000),
    ).toBe(
      'build/export timed out after 30 min in step [dev 1/2] RUN sleep 9999; it wrote no output',
    );
    expect(describeBuildTimeout('build/export', timedOut(`#4 ${'x'.repeat(300)}`), 60_000)).toBe(
      'build/export timed out after 1 min',
    );
    for (const midStep of ['#10 1.904 Downloading', '#10 3.001 '])
      expect(describeBuildTimeout('build/export', timedOut(midStep), 90_000)).toBe(
        'build/export timed out after 90 s',
      );
    expect(describeBuildTimeout('image import', timedOut('loading layers'), 15_000)).toBe(
      'image import timed out after 15 s',
    );
  });

  it('keeps the raw tail available for diagnostics', () => {
    expect(buildOutputTail(new Error('wrapped', { cause: timedOut(stalledOutput) }))).toContain(
      bar(90),
    );
  });
});

describe('build timeout marker', () => {
  it('is set by the build command runner when it stops a command at its limit', async () => {
    const root = tempRoot();
    const report = join(root, 'report.json');
    const observedAt = new Date().toISOString();
    writeFileSync(
      report,
      JSON.stringify({
        schemaVersion: 1,
        hostBootId: '11111111-1111-4111-8111-111111111111',
        hostIdentity: 'a'.repeat(64),
        observedAt,
        roots: ['buildkit', 'docker', 'containerd', 'export', 'project'].map((kind) => ({
          kind,
          state: 'available',
          observedAt,
          filesystemId: 'test',
          availableBytes: 1e12,
          freeInodes: 1e9,
        })),
      }),
    );
    const lease = new BuildStorage(
      join(root, 'build-storage'),
      report,
      { estimateBytes: 1, reserveBytes: 1, reserveInodes: 1 },
      () => ({ availableBytes: 1e12, freeInodes: 1e9 }),
    ).acquire();
    try {
      const stopped = lease
        .run(
          process.execPath,
          ['-e', "console.log('#4 [dev 1/2] RUN wait'); setInterval(() => {}, 1000)"],
          {
            env: process.env,
            timeout: 1000,
            maxBuffer: 1024 * 1024,
          },
        )
        .catch((error: unknown) => error);
      // Without the limit on the error the status shows the stalled step's tail.
      expect(buildTimeoutMs(await stopped)).toBe(1000);
      // The step can only be named when the stopped command's output reaches the error.
      expect(describeBuildTimeout('build/export', await stopped, 1000)).toContain('RUN wait');
      expect(buildTimeoutMs(new Error('wrapped', { cause: await stopped }))).toBe(1000);
      expect(buildTimeoutMs(new Error('Build command exited 1'))).toBeUndefined();
    } finally {
      lease.dispose();
    }
  }, 15_000);
});

describe('devcontainer build spawner timeout message', () => {
  it('reports the stalled step instead of its progress output', async () => {
    const directory = tempRoot();
    vi.stubEnv('VERITY_DEVCONTAINER_BUILDKIT_ENDPOINT', 'unix:///private/buildkit.sock');
    const lease: BuildStorageLease = {
      directory,
      retainArtifacts: true,
      reserveBuild: () => undefined,
      dispose: () => undefined,
      run: (command) =>
        command === 'devcontainer'
          ? Promise.reject(timedOut(stalledOutput))
          : Promise.resolve({ stdout: '', stderr: '' }),
    };
    const failure: Error = await defaultDevcontainerBuildSpawner({
      workspaceFolder: directory,
      imageName: 'probe:test',
      dockerHost: 'unix:///target/docker.sock',
      storageLease: lease,
    }).then(
      () => new Error('build unexpectedly succeeded'),
      (error: unknown) => error as Error,
    );
    expect(failure.message).toMatch(
      /^Sandbox image build\/export timed out after 30 min in step \[dev 4\/6\] RUN npx -y playwright install --with-deps chromium; its last output, 24 s into the step, was "\|■+ *\| 100% of 170\.4 MiB"\. The builder has not confirmed/u,
    );
    expect(failure.message).not.toContain('90% of');
    expect(buildOutputTail(failure)).toContain(bar(90));
  });
});
