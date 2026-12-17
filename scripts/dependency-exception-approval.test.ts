import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { env, fixture, policyHelperSource } from './dependency-fixture.js';

// Central preparation runs `npm ci` through the Verity npm wrapper, which asks for
// a release-age exception before downloading, and verifies the same lockfile
// again afterwards. Without handing the wrapper's approval to that follow-up,
// every exception was requested and announced twice for one installation.
function prepare(recorded: string | undefined) {
  const f = fixture();
  const trusted = join(f.root, 'bin', 'approval-policy');
  mkdirSync(trusted);
  cpSync(
    'agent-seed/bin/verity-dependency-storage-preload.mjs',
    join(trusted, 'verity-dependency-storage-preload.mjs'),
  );
  cpSync(
    'features/verity-sandbox-toolkit/bin/verity-npm-preflight.mjs',
    join(trusted, 'verity-npm-preflight.mjs'),
  );
  const verifications = join(f.root, 'verifications');
  writeFileSync(
    join(trusted, 'verity-package-install.mjs'),
    `import fs from 'node:fs';
const args = process.argv.slice(2).join(' ');
if (args === 'npm --verity-prepare-only') fs.writeFileSync('.npmrc','min-release-age=3\\n');
else if (args === 'npm ci --verity-verify-only') fs.appendFileSync(${JSON.stringify(verifications)}, JSON.stringify(process.env.VERITY_NPM_EXCEPTION_APPROVAL_TOKEN ?? null) + '\\n');
else process.exit(2);
`,
  );
  // Stands in for the wrapper in front of the fixture's npm and records the
  // approval the server would have issued for this installation.
  const shim = join(f.root, 'shim');
  mkdirSync(shim);
  writeFileSync(
    join(shim, 'npm'),
    `#!${process.execPath}
const fs = require('node:fs');
const file = process.env.VERITY_NPM_EXCEPTION_APPROVAL_FILE;
const recorded = ${JSON.stringify(recorded ?? null)};
if (file && recorded && process.argv[2] === 'ci') fs.writeFileSync(file, recorded);
const env = { ...process.env };
delete env.VERITY_NPM_EXCEPTION_APPROVAL_FILE;
const result = require('node:child_process').spawnSync(${JSON.stringify(join(f.root, 'bin', 'npm'))}, process.argv.slice(2), { env, stdio: 'inherit' });
process.exit(result.status ?? 1);
`,
    { mode: 0o755 },
  );
  const instrumented = join(f.root, 'bin', 'approval-helper.mjs');
  writeFileSync(instrumented, policyHelperSource(trusted));
  writeFileSync(
    join(f.worktree, 'package-lock.json'),
    JSON.stringify({
      lockfileVersion: 3,
      packages: { 'node_modules/young': { version: '1.0.0' } },
    }),
  );
  const installed = spawnSync(process.execPath, [instrumented, 'install'], {
    cwd: f.worktree,
    env: {
      ...env,
      PATH: `${shim}:${join(f.root, 'bin')}:${process.env.PATH}`,
      VERITY_SESSION_ID: 'fixture-session',
    },
    encoding: 'utf8',
  });
  const presented = existsSync(verifications)
    ? readFileSync(verifications, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string | null)
    : [];
  return { f, installed, presented };
}

// Each case prepares a real central inventory twice; that takes most of the default budget.
describe('central preparation release-age approval', { timeout: 60_000 }, () => {
  it('presents the approval of the prepared install to its follow-up verification', () => {
    const token = '11111111-1111-4111-8111-111111111111';
    const { f, installed, presented } = prepare(token);
    expect(installed.status, installed.stderr).toBe(0);
    expect(readFileSync(f.called, 'utf8').match(/\nci\n/g)).toHaveLength(1);
    // Still verified: the token only lets the server skip a second card.
    expect(presented).toEqual([token]);
    expect(existsSync(join(f.worktree, 'node_modules', 'young'))).toBe(true);
  });

  it('verifies without an approval when the install needed no exception', () => {
    const { installed, presented } = prepare(undefined);
    expect(installed.status, installed.stderr).toBe(0);
    expect(presented).toEqual([null]);
  });
});
