import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type LockedPackage = {
  version?: string;
  name?: string;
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
          const alias = /^npm:(.+)@([^@]+)$/u.exec(version);
          const exactVersion = alias?.[2] ?? version;
          if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u.test(exactVersion)) continue;
          const installed =
            lock.packages[`${location}/node_modules/${name}`] ??
            lock.packages[`node_modules/${name}`];
          expect(installed?.version, `${location}: missing ${name}@${version}`).toBe(exactVersion);
          if (alias)
            expect(installed?.name, `${location}: wrong alias target ${name}`).toBe(alias[1]);
        }
      }
    });
  }
});
