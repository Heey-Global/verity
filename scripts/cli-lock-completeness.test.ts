import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

type LockedPackage = {
  version?: string;
  name?: string;
  optionalDependencies?: Record<string, string>;
};

const directory = 'features/verity-sandbox-toolkit/npm';

describe('CLI lockfile optional packages', () => {
  const locks = [
    'package-lock.json',
    ...readdirSync(directory).map((cli) => `${directory}/${cli}/package-lock.json`),
  ];
  for (const file of locks) {
    it(`${file} locks every exact CLI optional dependency`, () => {
      const lock = JSON.parse(readFileSync(file, 'utf8')) as {
        packages: Record<string, LockedPackage>;
      };
      // npm may omit a platform package during lockfile refresh, then reject
      // the same lock in a clean image before the CLI can be installed.
      for (const [location, pkg] of Object.entries(lock.packages)) {
        if (
          file === 'package-lock.json' &&
          !/node_modules\/(?:@anthropic-ai|@agentclientprotocol|@openai|@opencode)\//u.test(
            location,
          )
        )
          continue;
        for (const [name, version] of Object.entries(pkg.optionalDependencies ?? {})) {
          const alias = /^npm:(.+)@([^@]+)$/u.exec(version);
          const exactVersion = alias?.[2] ?? version;
          if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u.test(exactVersion)) continue;
          let ancestor = location;
          let installed: LockedPackage | undefined;
          while (!installed) {
            installed = lock.packages[`${ancestor ? `${ancestor}/` : ''}node_modules/${name}`];
            if (!ancestor) break;
            const boundary = ancestor.lastIndexOf('/node_modules/');
            ancestor = boundary < 0 ? '' : ancestor.slice(0, boundary);
          }
          expect(installed?.version, `${location}: missing ${name}@${version}`).toBe(exactVersion);
          if (alias)
            expect(installed?.name, `${location}: wrong alias target ${name}`).toBe(alias[1]);
        }
      }
    });
  }
});
