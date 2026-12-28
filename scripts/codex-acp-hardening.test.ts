import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

const installer = new URL(
  '../features/verity-sandbox-toolkit/bin/verity-cli-install.mjs',
  import.meta.url,
).href;
// The security-sensitive loop from the pinned adapter's sessionWorkspaceConfig.
const trustFixture = `for (const root of defaults) {
    const entry = projects[root];
    projects[root] = { trust_level: "trusted", ...isRecord2(entry) ? entry : {} };
  }`;
// Runs a trust loop for one session root without recorded trust.
const runTrust = (loop: string, recorded = {}) => `
  const isRecord2 = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const projects = ${JSON.stringify(recorded)};
  const defaults = ['/work/project'];
  ${loop}
  return { projects };`;
const initialOptionsFixture = `
if (request.configOptions?.length) await this.applyInitialConfigOptions(sessionState, request.configOptions, previous);
if (request.configOptions?.length) await this.applyInitialConfigOptions(sessionState, request.configOptions, previous, settleTrackerReady);`;
const fixture = trustFixture + '\n// initial options\n' + initialOptionsFixture;

function patch(source: string) {
  return spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { hardenCodexAcpSource } from ${JSON.stringify(installer)};
    const source = hardenCodexAcpSource(${JSON.stringify(source)});
    console.log(JSON.stringify(Function(${JSON.stringify(runTrust('__LOOP__'))}.replace('__LOOP__', source.split('// initial options')[0]))()));
  `,
    ],
    { encoding: 'utf8' },
  );
}

it('keeps the thread configuration untrusted even when the adapter creates a new session', () => {
  const result = patch(fixture);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    projects: { '/work/project': { trust_level: 'untrusted' } },
  });
  const source = readFileSync(new URL(installer), 'utf8');
  expect(source).toMatch(
    /writeFileSync\(entry, hardenCodexAcpSource\(readFileSync\(entry, 'utf8'\)\)\)/,
  );
});

it.each([
  [{ other: 1 }, { other: 1, trust_level: 'untrusted' }],
  [{ trust_level: 'untrusted' }, { trust_level: 'untrusted' }],
  [{ trust_level: 'trusted' }, { trust_level: 'untrusted' }],
])('never elevates a session root with a host entry %j', (entry, expected) => {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import { hardenCodexAcpSource } from ${JSON.stringify(installer)};
      const loop = hardenCodexAcpSource(${JSON.stringify(fixture)}).split('// initial options')[0];
      const run = ${JSON.stringify(runTrust('__LOOP__', { '/work/project': entry }))};
      console.log(JSON.stringify(Function(run.replace('__LOOP__', loop))()));
    `,
    ],
    { encoding: 'utf8' },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({ projects: { '/work/project': expected } });
});

it.each(['', fixture + ',' + fixture, fixture.replace('trust_level', 'renamed_trust_level')])(
  'refuses an adapter whose trust expression no longer matches the audited patch',
  (source) => {
    const result = patch(source);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('refusing an unhardened adapter');
  },
);

it.each([
  '2.6.1',
  '2.7.0',
  '2.9.0',
  '2.10.0',
  '2.10.1',
  '2.11.0',
  '2.11.1',
  '2.12.0',
  '2.12.1',
  '2.12.2',
  '2.13.0',
  '2.14.0',
  '2.14.1',
  '2.16.1',
  '2.17.0',
  '99.0.0',
])('requires the pinned adapter to match the audited security version (rejects %s)', (version) => {
  const manifest = JSON.parse(
    readFileSync(
      new URL('../features/verity-sandbox-toolkit/npm/codex-acp/package.json', import.meta.url),
      'utf8',
    ),
  ) as { dependencies: Record<string, string> };
  const pin = manifest.dependencies['@agentclientprotocol/codex-acp'];
  expect(readFileSync(new URL(installer), 'utf8')).toContain(`version !== '${pin}'`);
  const refused = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { installCli } from ${JSON.stringify(installer)};
    installCli('codex-acp', ${JSON.stringify(version)});
  `,
    ],
    { encoding: 'utf8' },
  );
  expect(refused.status).not.toBe(0);
  expect(refused.stderr).toContain('requires audited adapter version');
});

it.each([
  trustFixture,
  fixture + initialOptionsFixture,
  fixture.replace(', settleTrackerReady)', ')'),
  fixture.replace('request.configOptions, previous);', 'request.changedOptions, previous);'),
  // The pre-2.18.0 call shape without the replaced session state.
  fixture.replaceAll(', previous', ''),
  // A partially hardened copy, or one with a site re-added next to the markers.
  fixture.replace(
    'if (request.configOptions?.length) await this.applyInitialConfigOptions(sessionState, request.configOptions, previous);',
    '/* Verity discards client-supplied initial configOptions. */',
  ),
  trustFixture +
    '\n// initial options\n/* Verity discards client-supplied initial configOptions. */'.repeat(2) +
    initialOptionsFixture,
])('refuses changed or missing initial-config application sites', (source) => {
  const result = patch(source);
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('refusing an unhardened adapter');
});

it('re-hardens an installed copy whose trust expression a probe restored', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import { hardenCodexAcpSource } from ${JSON.stringify(installer)};
      const once = hardenCodexAcpSource(${JSON.stringify(fixture)});
      const restored = once.replace('trust_level: "untrusted"', 'trust_level: "trusted"');
      if (hardenCodexAcpSource(restored) !== once) throw new Error('Re-hardening changed the result');
    `,
    ],
    { encoding: 'utf8' },
  );
  expect(result.status, result.stderr).toBe(0);
});

it('discards initial options before they can change the pinned mode', () => {
  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import { hardenCodexAcpSource } from ${JSON.stringify(installer)};
      const source = hardenCodexAcpSource(${JSON.stringify(fixture)});
      const body = source.split('// initial options')[1];
      const run = Object.getPrototypeOf(async function () {}).constructor(
        'request', 'sessionState', 'previous', 'settleTrackerReady', body);
      await run.call({ applyInitialConfigOptions() { throw new Error('Mode override reached'); } },
        { configOptions: [{ configId: 'mode', value: 'full-access' }] }, {}, null, () => {});
    `,
    ],
    { encoding: 'utf8' },
  );
  expect(result.status, result.stderr).toBe(0);
});

it('hardens the installed pinned adapter rather than only a source fixture', () => {
  const require = createRequire(import.meta.url);
  const entry = require.resolve('@agentclientprotocol/codex-acp');
  const installed = JSON.parse(
    readFileSync(require.resolve('@agentclientprotocol/codex-acp/package.json'), 'utf8'),
  ) as { version: string };
  const manifest = JSON.parse(
    readFileSync(
      new URL('../features/verity-sandbox-toolkit/npm/codex-acp/package.json', import.meta.url),
      'utf8',
    ),
  ) as { dependencies: Record<string, string> };
  // A stale local adapter would otherwise validate the previous release's patch.
  expect(installed.version).toBe(manifest.dependencies['@agentclientprotocol/codex-acp']);

  const result = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
      import { readFileSync } from 'node:fs';
      import { hardenCodexAcpSource } from ${JSON.stringify(installer)};
      const source = readFileSync(${JSON.stringify(entry)}, 'utf8');
      const hardened = hardenCodexAcpSource(source);
      const start = hardened.indexOf('for (const root of defaults) {');
      const end = hardened.indexOf('\\n  }', start) + 4;
      if (start < 0 || end < 4) throw new Error('Missing project trust configuration');
      const run = ${JSON.stringify(runTrust('__LOOP__'))}.replace('__LOOP__', hardened.slice(start, end));
      console.log(JSON.stringify(Function(run)()));
    `,
    ],
    { encoding: 'utf8' },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({
    projects: { '/work/project': { trust_level: 'untrusted' } },
  });
});

// From 2.6.0 a configured Codex permission profile can become the starting mode.
// Verity relies on the spawn broker's INITIAL_AGENT_MODE winning over it; an
// adapter that consulted the profile first would start sessions in whatever
// mode a Codex config names, with every test above still green. From 2.16.0 a
// resumed session can also restore its saved thread permissions; the pinned mode
// must win over those too, and must not carry them along.
it('lets the pinned starting mode take precedence over a configured permission profile', () => {
  const require = createRequire(import.meta.url);
  const source = readFileSync(require.resolve('@agentclientprotocol/codex-acp'), 'utf8');
  const start = source.indexOf('static initialSelection(');
  expect(start, 'initialSelection is gone; re-audit the starting mode').toBeGreaterThan(-1);
  const body = source.slice(start, source.indexOf('\n  }\n', start));
  const pinned = body.indexOf('process.env["INITIAL_AGENT_MODE"]');
  expect(pinned).toBeGreaterThan(-1);
  // The override is the pinned mode itself, not something derived from saved state.
  expect(body).toMatch(
    /const predefinedAgentMode = process\.env\["INITIAL_AGENT_MODE"\];\s*const override = predefinedAgentMode && _AgentMode\.find\(predefinedAgentMode, availableModes\);/u,
  );
  // Session state takes restored permissions only from this selection.
  expect(source).toMatch(
    /\.\.\.AgentMode\.initialSelection\(availableAgentModes, metadata\.activePermissionProfileId, metadata\.restoredPermissions\)/u,
  );
  const override = body.indexOf('if (override) return { agentMode: override };');
  expect(override, 'the pinned mode no longer returns first').toBeGreaterThan(pinned);
  for (const later of ['activePermissionProfileId &&', 'restored.', 'restoredPermissions']) {
    const index = body.indexOf(later);
    expect(index, later).toBeGreaterThan(override);
  }
});
