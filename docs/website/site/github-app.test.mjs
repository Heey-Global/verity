import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

import { githubFormAction, parseLaunchFragment } from './github-app.js';

const here = dirname(fileURLToPath(import.meta.url));
const manifest = {
  name: 'Verity-a1b2c3d4',
  url: 'https://verity.build',
  hook_attributes: { url: 'https://verity.build/github/webhook', active: false },
  redirect_url: 'https://verity.build/github/app/callback?phase=created&returnTo=%2Fonboarding%2Fgithub',
  setup_url: 'https://verity.build/github/app/callback?phase=installed&returnTo=%2Fonboarding%2Fgithub',
  setup_on_update: false,
  public: false,
  default_permissions: {
    contents: 'write', pull_requests: 'write', checks: 'read', actions: 'write', workflows: 'write',
    issues: 'write', metadata: 'read', packages: 'read', statuses: 'read', deployments: 'read',
  },
  default_events: [],
};

function fragment(overrides = {}) {
  return `#${encodeURIComponent(JSON.stringify({
    state: 'one-time-state-value', manifest, ...overrides,
  }))}`;
}

test('accepts an opaque state and native callback manifest', () => {
  assert.deepEqual(parseLaunchFragment(fragment()).manifest, manifest);
});

test('rejects malformed or oversized state', () => {
  assert.throws(() => parseLaunchFragment(fragment({ state: 'bad state' })));
  assert.throws(() => parseLaunchFragment(fragment({ state: 'a'.repeat(257) })));
});

test('selects only personal or strictly validated organization form destinations', () => {
  const html = readFileSync(join(here, 'github-app.html'), 'utf8');
  assert.match(html, /action="https:\/\/github\.com\/settings\/apps\/new"/);
  assert.equal(githubFormAction(undefined), 'https://github.com/settings/apps/new');
  assert.equal(
    githubFormAction(parseLaunchFragment(fragment({ owner: 'Heey-Global' })).owner),
    'https://github.com/organizations/Heey-Global/settings/apps/new',
  );
  for (const owner of ['-acme', 'acme-', 'acme/example', 'acme?x=1', 'a'.repeat(40)]) {
    assert.throws(() => parseLaunchFragment(fragment({ owner })));
  }
});

test('rejects a manifest with broader permissions or a web callback', () => {
  assert.throws(() => parseLaunchFragment(fragment({ manifest: {
    ...manifest, default_permissions: { ...manifest.default_permissions, administration: 'write' },
  } })));
  assert.throws(() => parseLaunchFragment(fragment({ manifest: {
    ...manifest, redirect_url: 'https://example.com/collect',
  } })));
  assert.throws(() => parseLaunchFragment(fragment({ manifest: {
    ...manifest, callback_urls: ['https://example.com/collect'],
  } })));
});

for (const permission of ['statuses', 'deployments']) {
  test(`requires read-only ${permission} access in the launch manifest`, () => {
    for (const value of [undefined, 'write']) {
      const permissions = { ...manifest.default_permissions, [permission]: value };
      if (value === undefined) delete permissions[permission];
      assert.throws(() => parseLaunchFragment(fragment({ manifest: {
        ...manifest, default_permissions: permissions,
      } })));
    }
  });
}

test('bridge CSP sends forms only to GitHub and never sends a referrer', () => {
  const nginx = readFileSync(join(here, '..', 'nginx.conf'), 'utf8');
  assert.match(nginx, /location = \/github\/app\//);
  assert.match(nginx, /Referrer-Policy "no-referrer"/);
  assert.match(nginx, /form-action https:\/\/github\.com/);
  assert.match(nginx, /location = \/github\/app\/callback \{\s+access_log off;/);
  assert.match(nginx, /location = \/mcp\/oauth\/callback \{\s+access_log off;/);
});

test('no part of the website keeps an access log, as the privacy policy states', () => {
  const nginx = readFileSync(join(here, '..', 'nginx.conf'), 'utf8').replace(/^\s*#.*$/gm, '');
  // The base image enables access logging, so the server itself must turn it off;
  // a location can turn it back on for its own requests.
  const serverLevel = nginx.slice(0, nginx.indexOf('location '));
  assert.match(serverLevel, /^\s*access_log off;$/m);
  const directives = nginx.match(/\baccess_log\b[^;]*;/g);
  assert.deepEqual([...new Set(directives)], ['access_log off;']);
});

test('the image smoke compares its log from before and after the requests', () => {
  const smoke = readFileSync(
    join(here, '..', '..', '..', 'deploy/bin/verity-website-smoke'),
    'utf8',
  );
  const baseline = smoke.indexOf('stdout_when_ready="$(docker logs');
  const comparison = smoke.indexOf('test "$stdout_after_requests" = "$stdout_when_ready"');
  // A baseline taken after the requests would already contain their access lines
  // and always match.
  assert.ok(baseline > -1 && baseline < smoke.indexOf('page="$(docker exec'));
  assert.ok(comparison > smoke.lastIndexOf('wget -T 2 -t 1'));
});

test('the claimed callback is bound to the signed Verity app at image build time', () => {
  const associationTemplate = readFileSync(
    join(here, 'apple-app-site-association.json'),
    'utf8',
  );
  const association = JSON.parse(
    associationTemplate.replaceAll('__APPLE_TEAM_ID__', 'ABCDE12345'),
  );
  const mobileConfig = readFileSync(
    join(here, '..', '..', '..', 'apps/mobile/app.config.ts'),
    'utf8',
  );
  const bundleIds = mobileConfig.match(/bundleIdentifier: staging \? '([^']+)' : '([^']+)'/);
  assert.ok(bundleIds, 'Mobile bundle identifiers must be available to the callback guard');
  const appIds = bundleIds.slice(1).map((bundle) => `ABCDE12345.${bundle}`).sort();
  assert.deepEqual([...association.applinks.details[0].appIDs].sort(), appIds);
  assert.deepEqual(
    association.applinks.details[0].components.map((component) => component['/']),
    ['/github/app/callback', '/github/user/callback', '/mcp/oauth/callback'],
  );
  // ASWebAuthenticationSession refuses an HTTPS callback before showing its
  // sheet unless the app is also authorized under `webcredentials`.
  assert.deepEqual([...association.webcredentials.apps].sort(), appIds);

  const dockerfile = readFileSync(join(here, '..', 'Dockerfile'), 'utf8');
  assert.match(dockerfile, /type=secret,id=apple_team_id/);
  assert.match(dockerfile, /REQUIRE_APPLE_ASSOCIATION/);
  assert.match(dockerfile, /\.well-known\/apple-app-site-association/);
});
