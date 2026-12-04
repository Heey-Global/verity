import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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

  it('adopts every prepared host, the fresh one only after the original is gone', () => {
    const lines = source.split('\n');
    const at = (line: string) => lines.indexOf(line);
    for (const host of ['original', 'fresh', 'second']) {
      expect(at(`begin_host "$${host}"`)).toBeGreaterThanOrEqual(0);
    }
    expect(source.match(/^finish_host /gm)).toHaveLength(3);
    expect(at('finish_host "$original"')).toBeLessThan(at('begin_host "$fresh"'));
    // The restore is original-host-free: preparing the fresh host early must
    // not let it be adopted while the original daemon still exists.
    expect(at('host_docker rm -f "$original" >/dev/null')).toBeGreaterThanOrEqual(0);
    expect(at('host_docker rm -f "$original" >/dev/null')).toBeLessThan(at('finish_host "$fresh"'));
    // An abandoned preparation would otherwise outlive the cleanup that
    // removes its daemon.
    expect(definition('cleanup')).toContain('kill "$pid"');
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
