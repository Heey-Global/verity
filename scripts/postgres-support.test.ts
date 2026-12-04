import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import {
  CATALOG_FILE,
  checkCompose,
  checkRegistry,
  COMPOSE_FILE,
  composePins,
  labelValue,
  newInstallImage,
  parseCatalog,
} from './postgres-support.mjs';
import { parsePostgresSupport } from '../packages/server/src/self-update/postgres-support.js';

const catalogText = readFileSync(CATALOG_FILE, 'utf8');
const compose = readFileSync(COMPOSE_FILE, 'utf8');
const catalog = parseCatalog(catalogText);
const edit = (change: (value: Record<string, unknown>) => void) => {
  const value = JSON.parse(catalogText) as Record<string, unknown>;
  change(value);
  return JSON.stringify(value);
};

describe('the PostgreSQL support catalog', () => {
  it('installs new hosts from the catalog’s new-install image', () => {
    // The compose file is what `verity-install` bootstraps from, and Renovate bumps it
    // across majors on its own. Disagreement means a major moved without its catalog
    // entry, so new installs would start on a line no release maintains.
    expect(() => checkCompose(catalog, compose)).not.toThrow();
    const service = (parse(compose) as { services: { postgres: { image: string } } }).services
      .postgres;
    expect(service.image).toBe(newInstallImage(catalog));
  });

  it('rejects a compose pin that moved without the catalog', () => {
    const other = compose.replace(
      newInstallImage(catalog),
      `postgres:20-alpine@sha256:${'f'.repeat(64)}`,
    );
    expect(composePins(other)).toHaveLength(1);
    expect(() => checkCompose(catalog, other)).toThrow(/names .* for new installs/);
  });

  it('pins every line by major-only tag, so Renovate moves only digests', () => {
    // A versioned tag (`18.1-alpine`) would turn patch releases into minor/patch
    // updates that Renovate opens per file, and `check` fails each half.
    const service = (parse(compose) as { services: { postgres: { image: string } } }).services
      .postgres;
    for (const image of [service.image, ...catalog.majors.map((entry) => entry.image)])
      expect(image).toMatch(/^postgres:\d+(?:-[a-z][a-z0-9]*)?@sha256:[a-f0-9]{64}$/);
  });

  it('keeps every supported major on its own digest pin', () => {
    for (const entry of catalog.majors)
      expect(entry.image).toMatch(
        new RegExp(`^postgres:${String(entry.major)}(?:[.-][^@]*)?@sha256:[a-f0-9]{64}$`),
      );
  });

  // Derived from the catalog, so each case keeps failing for its own reason after the
  // supported majors move on.
  const first = catalog.majors[0]!;
  const second = catalog.majors[1] ?? first;
  it.skipIf(catalog.majors.length < 2).each([
    [
      'a step that is not to the next major',
      (value: Record<string, unknown>) =>
        (value.upgrades = [{ from: second.major, to: first.major }]),
      /must go to the next major/,
    ],
    [
      'an unsupported new-install major',
      (value: Record<string, unknown>) => (value.newInstallMajor = first.major - 1),
      /newInstallMajor .* is not supported/,
    ],
    [
      'an ending major without a way off it',
      (value: Record<string, unknown>) => {
        (value.majors as Array<Record<string, unknown>>)[0]!.support = 'ending';
        value.upgrades = [];
      },
      /is ending but has no upgrade path/,
    ],
    [
      'a tag that contradicts its major',
      (value: Record<string, unknown>) => {
        (value.majors as Array<Record<string, unknown>>)[0]!.image = second.image;
      },
      /image tag names major/,
    ],
    [
      'a duplicated upgrade path',
      (value: Record<string, unknown>) => {
        const path = { from: first.major, to: second.major };
        value.upgrades = [path, path];
      },
      /is listed twice/,
    ],
    [
      'a major the Updater would refuse',
      (value: Record<string, unknown>) => {
        (value.majors as Array<Record<string, unknown>>)[0]!.major = 1000;
      },
      /is not a PostgreSQL major/,
    ],
  ])('refuses %s', (_name, change, message) => {
    expect(() => parseCatalog(edit(change))).toThrow(message);
  });

  it('bakes a base64 label the release workflow passes through unchanged', () => {
    const printed = execFileSync('node', ['scripts/postgres-support.mjs', 'label'], {
      encoding: 'utf8',
    }).trim();
    expect(printed).toBe(labelValue(catalog));
    // Nothing a build argument or LABEL substitution would rewrite.
    expect(printed).toMatch(/^[A-Za-z0-9+/]+={0,2}$/);
    expect(JSON.parse(Buffer.from(printed, 'base64').toString('utf8'))).toEqual(
      JSON.parse(catalogText),
    );
  });

  it('bakes a label the Updater accepts as the same catalog', () => {
    // Two validators guard the same file; a label this side bakes and the host
    // rejects would stop PostgreSQL maintenance on every host.
    expect(parsePostgresSupport(labelValue(catalog))).toEqual({
      newInstallMajor: catalog.newInstallMajor,
      majors: catalog.majors,
      upgrades: catalog.upgrades,
    });
  });

  it('verifies a built image label against the catalog', () => {
    const verify = (value: string) =>
      spawnSync('node', ['scripts/postgres-support.mjs', 'verify-label', value]).status;
    expect(verify(labelValue(catalog))).toBe(0);
    expect(verify(JSON.stringify(JSON.parse(catalogText)))).not.toBe(0);
    expect(verify('')).not.toBe(0);
  });

  it('lists every supported image for the CI smoke matrix', () => {
    const printed = execFileSync('node', ['scripts/postgres-support.mjs', 'images'], {
      encoding: 'utf8',
    });
    expect(printed.trim().split('\n')).toEqual(catalog.majors.map((entry) => entry.image));
  });

  it('lists every offered upgrade by its two images for the CI upgrade smoke', () => {
    const printed = execFileSync('node', ['scripts/postgres-support.mjs', 'upgrades'], {
      encoding: 'utf8',
    });
    const image = (major: number) => catalog.majors.find((entry) => entry.major === major)?.image;
    expect(printed.split('\n').filter(Boolean)).toEqual(
      catalog.upgrades.map((path) => `${String(image(path.from))} ${String(image(path.to))}`),
    );
  });
});

describe('checking a pin against the registry', () => {
  const entry = catalog.majors[0]!;
  const fakeRegistry = (env: string[], architectures = ['amd64', 'arm64']) =>
    (async (url: string) => {
      const body =
        new URL(url).origin === 'https://auth.docker.io'
          ? { token: 't' }
          : url.includes('/blobs/')
            ? { config: { Env: env } }
            : url.endsWith(entry.image.slice(entry.image.indexOf('@') + 1))
              ? {
                  manifests: architectures.map((architecture) => ({
                    digest: `sha256:${architecture}`,
                    platform: { os: 'linux', architecture },
                  })),
                }
              : { config: { digest: 'sha256:config' } };
      return { ok: true, status: 200, json: async () => body };
    }) as unknown as typeof fetch;

  it('returns the shipped version when every platform carries the catalog major', async () => {
    await expect(
      checkRegistry(entry, fakeRegistry([`PG_MAJOR=${String(entry.major)}`, 'PG_VERSION=18.7'])),
    ).resolves.toBe('18.7');
  });

  it('refuses a pin missing a platform Verity hosts run', async () => {
    await expect(
      checkRegistry(entry, fakeRegistry([`PG_MAJOR=${String(entry.major)}`], ['amd64'])),
    ).rejects.toThrow(/linux\/arm64/);
  });

  it('refuses a pin whose binaries are another major', async () => {
    await expect(checkRegistry(entry, fakeRegistry(['PG_MAJOR=99']))).rejects.toThrow(
      /PG_MAJOR=99/,
    );
  });
});
