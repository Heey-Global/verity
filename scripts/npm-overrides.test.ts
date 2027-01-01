import { readFileSync } from 'node:fs';

import { satisfies, valid } from 'semver';
import { describe, expect, it } from 'vitest';

type OverrideTree = { [key: string]: string | OverrideTree };
interface Manifest {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  version?: string;
}

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
const root = readJson<Manifest & { overrides: OverrideTree }>('package.json');
const lock = readJson<{ packages: Record<string, Manifest> }>('package-lock.json').packages;
const renovate = readJson<{
  schedule: string[];
  lockFileMaintenance: { enabled?: boolean; schedule?: string[] };
  vulnerabilityAlerts: { enabled?: boolean };
  npm: { ignorePaths: string[] };
  packageRules: Array<{
    enabled?: boolean;
    automerge?: boolean;
    allowedVersions?: string;
    matchDepTypes?: string[];
    matchFileNames?: string[];
    matchPackageNames?: string[];
    matchUpdateTypes?: string[];
    separateMinorPatch?: boolean;
  }>;
}>('renovate.json');

function leaves(tree: OverrideTree, parents: string[] = []) {
  return Object.entries(tree).flatMap(
    ([key, value]): Array<{ name: string; parents: string[]; value: string }> =>
      typeof value === 'string'
        ? [{ name: key, parents, value }]
        : leaves(value, [...parents, key]),
  );
}

const overrides = leaves(root.overrides);
const direct = { ...root.dependencies, ...root.devDependencies };
const lockedName = (path: string) => path.split('node_modules/').at(-1);

describe('npm overrides', () => {
  it.each(overrides)('names $name so that Renovate can update it', ({ name, value }) => {
    // Renovate drops `name@range` keys as invalid names without opening a pull
    // request. The override then pins its version until somebody notices.
    expect(name).toMatch(/^(?:@[^@/]+\/)?[^@/]+$/);
    if (value.startsWith('$')) expect(direct).toHaveProperty([value.slice(1)]);
    else expect(valid(value), `${name} needs an exact version`).not.toBeNull();
  });

  it.each(overrides)('still applies $name to a locked package', ({ name, parents }) => {
    // An override whose consumer is gone is green forever and hides which pins matter.
    const selector = /^(?<parent>(?:@[^@/]+\/)?[^@/]+)(?:@(?<range>.+))?$/.exec(
      parents.at(-1) ?? '',
    )?.groups;
    const consumers = Object.entries(lock).filter(
      ([path, manifest]) =>
        (!selector ||
          (lockedName(path) === selector.parent &&
            satisfies(manifest.version ?? '', selector.range ?? '*', {
              includePrerelease: true,
            }))) &&
        [
          manifest.dependencies,
          manifest.devDependencies,
          manifest.optionalDependencies,
          manifest.peerDependencies,
        ].some((dependencies) => dependencies && name in dependencies),
    );
    expect(consumers).not.toEqual([]);
  });

  it('keeps every disabled package open to manually merged security updates', () => {
    // Renovate applies `enabled: false` to security updates too, unless the
    // alert settings force them. A held-back pin would stay vulnerable silently.
    expect(renovate.vulnerabilityAlerts.enabled).toBe(true);
    const names = new Set(overrides.map(({ name }) => name));
    const held = renovate.packageRules.filter(
      (rule) => rule.enabled === false && rule.matchPackageNames?.some((name) => names.has(name)),
    );
    expect(held).not.toEqual([]);
    for (const rule of held) expect(rule.automerge, String(rule.matchPackageNames)).toBe(false);
    // Forced security updates would otherwise rewrite the historical fixture.
    expect(renovate.npm.ignorePaths).toContain('scripts/fixtures/**');
  });

  it('offers patches for every Metro package it holds to a release line', () => {
    const metro = overrides.map(({ name }) => name).filter((name) => name.startsWith('metro'));
    const rules = renovate.packageRules.filter((rule) =>
      metro.every((name) => rule.matchPackageNames?.includes(name)),
    );
    expect(rules.find((rule) => rule.enabled === false)?.matchUpdateTypes).toEqual([
      'major',
      'minor',
    ]);
    // By default Renovate proposes only the newest patch or minor. Once a newer
    // minor exists, the disabled minor would take the patch with it. The option
    // has no effect in a rule that matches update types.
    const separated = rules.filter((rule) => rule.separateMinorPatch === true);
    expect(separated).toHaveLength(1);
    expect(separated[0].matchUpdateTypes).toBeUndefined();
    expect(separated[0].enabled).not.toBe(false);
  });

  it('limits the plist parser to the release line its consumer supports', () => {
    const parser = overrides.find(({ name }) => name === '@xmldom/xmldom');
    const rule = renovate.packageRules.find((candidate) => candidate.allowedVersions === '<0.9.0');
    // Without the limit Renovate proposes only 0.9 and withholds every 0.8 fix.
    expect(rule).toMatchObject({
      matchDepTypes: ['overrides'],
      matchPackageNames: ['@xmldom/xmldom'],
    });
    expect(satisfies(parser!.value, rule!.allowedVersions!)).toBe(true);
  });

  it('refreshes indirect packages in the repository window', () => {
    // The built-in Monday schedule applies whenever this one is missing.
    expect(renovate.lockFileMaintenance).toMatchObject({
      enabled: true,
      schedule: renovate.schedule,
    });
  });
});
