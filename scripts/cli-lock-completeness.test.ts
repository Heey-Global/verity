import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type LockedPackage = {
  version?: string;
  optionalDependencies?: Record<string, string>;
};

const directory = 'features/verity-sandbox-toolkit/npm';

describe('CLI lockfile optional packages', () => {
  for (const cli of readdirSync(directory)) {
    it(`${cli} locks every exact optional dependency`, () => {
      const lock = JSON.parse(readFileSync(`${directory}/${cli}/package-lock.json`, 'utf8')) as {
        packages: Record<string, LockedPackage>;
      };
      // npm may omit a platform package during lockfile refresh, then reject
      // the same lock in a clean image before the CLI can be installed.
      for (const [location, pkg] of Object.entries(lock.packages)) {
        for (const [name, version] of Object.entries(pkg.optionalDependencies ?? {})) {
          if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u.test(version)) continue;
          const installed =
            lock.packages[`${location}/node_modules/${name}`] ??
            lock.packages[`node_modules/${name}`];
          expect(installed?.version, `${location}: missing ${name}@${version}`).toBe(version);
        }
      }
    });
  }
});
