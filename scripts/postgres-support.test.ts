import { execFileSync } from 'node:child_process';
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

  it('keeps every supported major on its own digest pin', () => {
    for (const entry of catalog.majors)
      expect(entry.image).toMatch(
        new RegExp(`^postgres:${String(entry.major)}[.-][^@]*@sha256:[a-f0-9]{64}$`),
      );
  });

  it.each([
    [
      'a skipped major',
      (value: Record<string, unknown>) => (value.upgrades = [{ from: 18, to: 20 }]),
    ],
    [
      'an unsupported new-install major',
      (value: Record<string, unknown>) => (value.newInstallMajor = 17),
    ],
    [
      'an ending major without a way off it',
      (value: Record<string, unknown>) => {
        (value.majors as Array<Record<string, unknown>>)[0]!.support = 'ending';
        value.upgrades = [];
      },
    ],
    [
      'a tag that contradicts its major',
      (value: Record<string, unknown>) => {
        const majors = value.majors as Array<Record<string, unknown>>;
        majors[0]!.image = majors[1]!.image;
      },
    ],
  ])('refuses %s', (_name, change) => {
    expect(() => parseCatalog(edit(change))).toThrow(CATALOG_FILE);
  });

  it('bakes a label the release workflow passes through unchanged', () => {
    const printed = execFileSync('node', ['scripts/postgres-support.mjs', 'label'], {
      encoding: 'utf8',
    }).trim();
    expect(printed).toBe(labelValue(catalog));
    expect(JSON.parse(printed)).toEqual(JSON.parse(catalogText));
  });

  it('lists every supported image for the CI smoke matrix', () => {
    const printed = execFileSync('node', ['scripts/postgres-support.mjs', 'images'], {
      encoding: 'utf8',
    });
    expect(printed.trim().split('\n')).toEqual(catalog.majors.map((entry) => entry.image));
  });
});

describe('checking a pin against the registry', () => {
  const entry = catalog.majors[0]!;
  const fakeRegistry = (env: string[], architectures = ['amd64', 'arm64']) =>
    (async (url: string) => {
      const body = url.startsWith('https://auth.docker.io')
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
