import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

import { newInstallImage, parseCatalog } from './postgres-support.mjs';

const run = promisify(execFile);
const catalog = parseCatalog(readFileSync('deploy/postgres/support.json', 'utf8'));
const imageFor = (major: number) => catalog.majors.find((entry) => entry.major === major)!.image;
const older = catalog.majors.find((entry) => entry.major !== catalog.newInstallMajor)!;
const unsupported = Math.min(...catalog.majors.map((entry) => entry.major)) - 1;

let root: string | undefined;
afterEach(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

/**
 * A docker CLI that answers from a small description of the host: the postgres
 * containers Compose created (each with an image and the major it bakes), and the
 * majors found in the data volume when no container is left.
 */
function host(options: {
  containers?: Array<{ image: string; major: number }>;
  volumeMajors?: number[];
  broken?: boolean;
}) {
  root = mkdtempSync(join(tmpdir(), 'verity-pg-image-'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const log = join(root, 'docker.log');
  const containers = options.containers ?? [];
  const lines = [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> '${log}'`,
    options.broken ? 'exit 1' : ':',
    'case "$1 $2" in',
    `  'ps -aq') printf '%s\\n' ${containers.map((_c, index) => `c${String(index)}`).join(' ')} ;;`,
    "  'inspect --format')",
    '    case "$4" in',
    ...containers.map((c, index) => `      c${String(index)}) echo '${c.image}' ;;`),
    '    esac ;;',
    "  'image inspect')",
    '    case "$5" in',
    ...containers.map(
      (c) => `      '${c.image}') echo 'PG_MAJOR=${String(c.major)}'; echo 'PG_VERSION=x' ;;`,
    ),
    '    esac ;;',
    `  'volume inspect') ${options.volumeMajors === undefined ? 'exit 1' : 'exit 0'} ;;`,
    `  'run --rm') printf '%s\\n' ${(options.volumeMajors ?? []).join(' ')} ;;`,
    'esac',
  ];
  writeFileSync(join(bin, 'docker'), `${lines.join('\n')}\n`);
  chmodSync(join(bin, 'docker'), 0o755);
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    COMPOSE_PROJECT_NAME: 'verity',
  };
  return {
    log,
    env,
    run: () =>
      run('deploy/bin/verity-postgres-image', [], { env }).then(
        ({ stdout, stderr }) => ({ code: 0, stdout: stdout.trim(), stderr }),
        (error: { code: number; stdout: string; stderr: string }) => ({
          code: error.code,
          stdout: error.stdout.trim(),
          stderr: error.stderr,
        }),
      ),
  };
}

describe('the PostgreSQL image an installation keeps', () => {
  it('leaves a fresh host to the compose file', async () => {
    await expect(host({}).run()).resolves.toMatchObject({ code: 0, stdout: '' });
  });

  it('leaves a host on the new-install major to the compose file', async () => {
    const h = host({ containers: [{ image: 'postgres:running', major: catalog.newInstallMajor }] });
    await expect(h.run()).resolves.toMatchObject({ code: 0, stdout: '' });
  });

  it('keeps an older supported major on its own catalog pin', async () => {
    // The incident this guards: an 18 host re-running the installer after the
    // compose pin moved to 19, and PostgreSQL 19 refusing the 18 data directory.
    const h = host({ containers: [{ image: 'postgres:running', major: older.major }] });
    await expect(h.run()).resolves.toMatchObject({ code: 0, stdout: older.image });
    expect(older.image).not.toBe(newInstallImage(catalog));
  });

  it('reads the major from the data volume when no container is left', async () => {
    const h = host({ volumeMajors: [older.major] });
    await expect(h.run()).resolves.toMatchObject({ code: 0, stdout: imageFor(older.major) });
    expect(readFileSync(h.log, 'utf8')).toContain('dst=/var/lib/postgresql,readonly');
  });

  it('refuses a major this release does not support', async () => {
    const h = host({ containers: [{ image: 'postgres:old', major: unsupported }] });
    const result = await h.run();
    expect(result.code).toBe(65);
    expect(result.stderr).toContain(`PostgreSQL ${String(unsupported)} is installed`);
  });

  it('refuses to choose between installations that disagree', async () => {
    const h = host({
      containers: [
        { image: 'postgres:a', major: older.major },
        { image: 'postgres:b', major: catalog.newInstallMajor },
      ],
    });
    await expect(h.run()).resolves.toMatchObject({ code: 69 });
  });

  it('stays out of the way when Docker itself does not answer', async () => {
    await expect(host({ broken: true }).run()).resolves.toMatchObject({ code: 0, stdout: '' });
  });
});

describe('verity-compose on a host that runs an older major', () => {
  const compose = (h: ReturnType<typeof host>, args: string[]) =>
    run('deploy/bin/verity-compose', args, {
      env: {
        ...h.env,
        VERITY_HOST_CLONE_ROOT: join(root!, 'workspaces'),
        VERITY_SECRET_MATERIALIZATION_ROOT: join(root!, 'secrets'),
        TMPDIR: root!,
      },
    }).then(
      () => 0,
      (error: { code: number }) => error.code,
    );

  it('adds an overlay that pins the installed major for Compose', async () => {
    const h = host({ containers: [{ image: 'postgres:running', major: older.major }] });
    await compose(h, ['config']);
    const call = readFileSync(h.log, 'utf8').trim().split('\n').at(-1)!;
    const overlay = /-f (\S*verity-postgres-image\.\w+)/.exec(call)?.[1];
    expect(overlay).toBeDefined();
    expect(readFileSync(overlay!, 'utf8')).toBe(
      `services:\n  postgres:\n    image: ${older.image}\n`,
    );
  });

  it('keeps teardown available when the installed major is unsupported', async () => {
    const h = host({ containers: [{ image: 'postgres:old', major: unsupported }] });
    await expect(compose(h, ['down'])).resolves.toBe(0);
    expect(readFileSync(h.log, 'utf8').trim().split('\n').at(-1)).toMatch(/^compose .* down$/);
  });
});
