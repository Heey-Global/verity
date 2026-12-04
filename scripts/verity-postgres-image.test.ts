import { execFile } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { newInstallImage, parseCatalog } from './postgres-support.mjs';

const run = promisify(execFile);
const catalog = parseCatalog(readFileSync('deploy/postgres/support.json', 'utf8'));
// A catalog with a single major is a normal state between retiring one major and adding
// the next; only the cases that need an older line skip then.
const olderEntry = catalog.majors.find((entry) => entry.major !== catalog.newInstallMajor);
const older = olderEntry ?? catalog.majors[0]!;
const unsupported = Math.min(...catalog.majors.map((entry) => entry.major)) - 1;
const PROJECT = 'verity';

let root: string | undefined;
const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
  root = undefined;
});

/**
 * A docker CLI that answers from a small description of the host: the postgres
 * containers Compose created for this project (each with an image and the major it
 * bakes), and what a read of the data volume finds when no container is left.
 */
function host(options: {
  containers?: Array<{ image: string; major?: number; version?: string }>;
  /** PG_VERSION of images the daemon holds besides the containers' own, e.g. pins. */
  versions?: Record<string, string>;
  volume?: string[] | 'unreadable';
  broken?: boolean;
}) {
  root = mkdtempSync(join(tmpdir(), 'verity-pg-image-'));
  roots.push(root);
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const log = join(root, 'docker.log');
  const containers = options.containers ?? [];
  const ids = containers.map((_c, index) => `c${String(index)}`).join(' ');
  const volume = options.volume;
  const lines = [
    '#!/bin/sh',
    `printf '%s\\n' "$*" >> '${log}'`,
    options.broken ? 'exit 1' : ':',
    // The wrapper removes its overlay after Compose returns; keep what Compose saw.
    'if [ "$1" = compose ]; then for a; do case "$a" in */postgres-image.yml) cp "$a" "$(dirname "$0")/overlay.yml" ;; esac; done; fi',
    'case "$*" in',
    // Only this project's postgres service; anything else is another installation.
    `  "ps -aq --filter label=com.docker.compose.project=${PROJECT} --filter label=com.docker.compose.service=postgres")`,
    ids === '' ? '    : ;;' : `    printf '%s\\n' ${ids} ;;`,
    "  'ps '*) exit 0 ;;",
    'esac',
    'case "$1 $2" in',
    "  'inspect --format')",
    '    case "$4" in',
    ...containers.map((c, index) => `      c${String(index)}) echo '${c.image}' ;;`),
    '    esac ;;',
    "  'image inspect')",
    '    case "$5" in',
    ...containers.map(
      (c) =>
        `      '${c.image}') ${c.major === undefined ? 'echo PATH=/usr/bin' : `echo 'PG_MAJOR=${String(c.major)}'`}; ${c.version === undefined ? ':' : `echo 'PG_VERSION=${c.version}'`} ;;`,
    ),
    ...Object.entries(options.versions ?? {}).map(
      ([image, version]) => `      '${image}') echo 'PG_VERSION=${version}' ;;`,
    ),
    '    esac ;;',
    `  'volume ls') ${volume === undefined ? ':' : `echo ${PROJECT}_verity-db`} ;;`,
    `  'run --rm') ${volume === 'unreadable' ? 'exit 125' : `printf '%s\\n' ${(volume ?? []).join(' ')}`} ;;`,
    'esac',
  ];
  writeFileSync(join(bin, 'docker'), `${lines.join('\n')}\n`);
  chmodSync(join(bin, 'docker'), 0o755);
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? ''}`,
    COMPOSE_PROJECT_NAME: PROJECT,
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

  it('leaves an initialised but empty data volume to the compose file', async () => {
    await expect(host({ volume: ['empty'] }).run()).resolves.toMatchObject({
      code: 0,
      stdout: '',
    });
  });

  it('leaves a host on the new-install major to the compose file', async () => {
    const h = host({ containers: [{ image: 'postgres:running', major: catalog.newInstallMajor }] });
    await expect(h.run()).resolves.toMatchObject({ code: 0, stdout: '' });
  });

  it.skipIf(olderEntry === undefined)(
    'keeps an older supported major on its own catalog pin',
    async () => {
      // The incident this guards: an 18 host re-running the installer after the
      // compose pin moved to 19, and PostgreSQL 19 refusing the 18 data directory.
      const h = host({ containers: [{ image: 'postgres:running', major: older.major }] });
      await expect(h.run()).resolves.toMatchObject({ code: 0, stdout: older.image });
      expect(older.image).not.toBe(newInstallImage(catalog));
    },
  );

  it.skipIf(olderEntry === undefined)(
    'keeps a newer digest an older-major container already runs',
    async () => {
      // The Updater moves that digest forward on every Server update; this host's
      // installer payload, and so its catalog, may be older.
      const newer = `postgres:${String(older.major)}-alpine@sha256:${'9'.repeat(64)}`;
      const h = host({
        containers: [{ image: newer, major: older.major, version: `${String(older.major)}.99` }],
        versions: { [older.image]: `${String(older.major)}.1` },
      });
      await expect(h.run()).resolves.toMatchObject({ code: 0, stdout: newer });
    },
  );

  it.skipIf(olderEntry === undefined)(
    'moves an older-major container forward to the payload pin',
    async () => {
      // A host without the Updater receives database fixes only this way.
      const stale = `postgres:${String(older.major)}-alpine@sha256:${'7'.repeat(64)}`;
      for (const version of [`${String(older.major)}.0`, undefined]) {
        const h = host({
          containers: [{ image: stale, major: older.major, ...(version ? { version } : {}) }],
          versions: { [older.image]: `${String(older.major)}.1` },
        });
        await expect(h.run()).resolves.toMatchObject({ code: 0, stdout: older.image });
      }
    },
  );

  it('assumes the project and volume names Compose derives itself', () => {
    // The check looks for `<project>_verity-db` under the same project name Compose
    // uses. A top-level `name:` or a fixed volume name would make the two disagree,
    // and the check would miss an existing installation.
    const compose = parse(readFileSync('deploy/docker-compose.yml', 'utf8')) as {
      name?: unknown;
      volumes: Record<string, { name?: unknown } | null>;
    };
    expect(compose.name).toBeUndefined();
    expect(compose.volumes['verity-db']?.name).toBeUndefined();
  });

  it.skipIf(olderEntry === undefined)(
    'reads the major from the data volume when no container is left',
    async () => {
      const h = host({ volume: [String(older.major)] });
      await expect(h.run()).resolves.toMatchObject({ code: 0, stdout: older.image });
      expect(readFileSync(h.log, 'utf8')).toContain(
        `src=${PROJECT}_verity-db,dst=/var/lib/postgresql,readonly`,
      );
    },
  );

  it('refuses a major this release does not support, including the pre-18 layout', async () => {
    for (const evidence of [
      { containers: [{ image: 'postgres:old', major: unsupported }] },
      { volume: [String(unsupported)] },
    ]) {
      const result = await host(evidence).run();
      expect(result.code).toBe(65);
      expect(result.stderr).toContain(`PostgreSQL ${String(unsupported)} is installed`);
    }
  });

  // Fail-closed: a newer PostgreSQL on the same volume would initialise an empty
  // cluster beside the old one, and the Server would migrate an empty database.
  it.each([
    [
      'installations that disagree',
      {
        containers: [
          { image: 'postgres:a', major: older.major },
          { image: 'postgres:b', major: catalog.newInstallMajor },
        ],
      },
    ],
    ['a container whose image declares no major', { containers: [{ image: 'postgres:pruned' }] }],
    ['a data volume that cannot be read', { volume: 'unreadable' as const }],
    ['a data volume with unrecognisable content', { volume: ['unknown'] }],
  ])('refuses to guess for %s', async (_name, evidence) => {
    await expect(host(evidence).run()).resolves.toMatchObject({ code: 69, stdout: '' });
  });

  it('refuses to guess when Docker does not answer', async () => {
    // A transient failure here followed by a working `compose up` would otherwise
    // start the new-install major on whatever data exists.
    await expect(host({ broken: true }).run()).resolves.toMatchObject({ code: 69, stdout: '' });
  });

  it('keeps a newer digest the Updater gave the new-install major, never an older one', async () => {
    const pin = newInstallImage(catalog);
    const major = catalog.newInstallMajor;
    const other = `postgres:${String(major)}-alpine@sha256:${'8'.repeat(64)}`;
    const run = (version: string) =>
      host({
        containers: [{ image: other, major, version }],
        versions: { [pin]: `${String(major)}.1` },
      }).run();
    await expect(run(`${String(major)}.2`)).resolves.toMatchObject({ code: 0, stdout: other });
    // Compared as numbers: as text, .10 would sort before .9.
    const tenth = host({
      containers: [{ image: other, major, version: `${String(major)}.10` }],
      versions: { [pin]: `${String(major)}.9` },
    });
    await expect(tenth.run()).resolves.toMatchObject({ code: 0, stdout: other });
    await expect(run(`${String(major)}.0`)).resolves.toMatchObject({ code: 0, stdout: '' });
  });
});

describe.skipIf(olderEntry === undefined)(
  'verity-compose on a host that runs an older major',
  () => {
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

    it('adds an overlay after the base files that pins the installed major', async () => {
      const h = host({ containers: [{ image: 'postgres:running', major: older.major }] });
      await expect(compose(h, ['config'])).resolves.toBe(0);
      const call = readFileSync(h.log, 'utf8').trim().split('\n').at(-1)!.split(' ');
      const files = call.flatMap((arg, index) => (call[index - 1] === '-f' ? [arg] : []));
      // Compose merges in order, so only a LAST file's `image:` wins over the base.
      expect(files.slice(0, 2)).toEqual([
        join(process.cwd(), 'deploy/docker-compose.yml'),
        join(process.cwd(), 'deploy/docker-compose.runner-supervisor.yml'),
      ]);
      expect(files.at(-1)).toMatch(/verity-postgres-image\.\w+\/postgres-image\.yml$/);
      expect(readFileSync(join(root!, 'bin', 'overlay.yml'), 'utf8')).toBe(
        `services:\n  postgres:\n    image: ${older.image}\n`,
      );
      // Removed once Compose has read it, so nothing is left for another run to trust.
      expect(() => readFileSync(files.at(-1)!)).toThrow();
    });

    it('keeps teardown available when the installed major is unsupported', async () => {
      const h = host({ containers: [{ image: 'postgres:old', major: unsupported }] });
      await expect(compose(h, ['down'])).resolves.toBe(0);
      expect(readFileSync(h.log, 'utf8').trim().split('\n').at(-1)).toMatch(/^compose .* down$/);
    });
  },
);
