import { ReturnPathActivation } from './remote-return-path-activation.js';
import type { EventBus } from '@verity/session';
import type { EventStore, ProjectRecord } from '@verity/store';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import type { ServerDeps } from './server.js';
import { createRuntimeDiagnostics } from './runtime-diagnostics.js';

// Capture what buildControlPlane hands to buildServer. The control plane forwards
// its dependencies key by key rather than spreading them, so a dep the route layer
// reads can be declared, wired in embedded.ts, type-check cleanly (a conditional
// spread bypasses excess-property checking) and still never arrive — which is how
// the sandbox git for the GitHub-free merge went missing in production while every
// route-level test, injecting into buildServer directly, stayed green.
const forwarded: ServerDeps[] = [];
vi.mock('./server.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./server.js')>();
  return {
    ...actual,
    buildServer: (deps: ServerDeps): FastifyInstance => {
      forwarded.push(deps);
      return {} as FastifyInstance;
    },
  };
});

const { buildControlPlane } = await import('./app.js');

const project = { id: 'p1' } as ProjectRecord;

/** buildControlPlane only reads `projectBackend` eagerly and takes the conductor as a
 *  factory, so bare stores are enough to observe the forwarding. */
function forward(deps: Partial<Parameters<typeof buildControlPlane>[0]>): ServerDeps {
  forwarded.length = 0;
  buildControlPlane({
    eventStore: {} as EventStore,
    bus: {} as EventBus,
    ...deps,
  });
  const [got] = forwarded;
  expect(got).toBeDefined();
  return got!;
}

describe('buildControlPlane dependency forwarding', () => {
  it('passes the Uplink webhook authority through to online meetings', () => {
    const attendeeEdge = { create: vi.fn(), remove: vi.fn(), isAvailable: () => true };
    expect(forward({ attendeeEdge }).attendeeEdge).toBe(attendeeEdge);
    expect(forward({}).attendeeEdge).toBeUndefined();
  });

  it('forwards temporary diagnostic consent and live connector assignment to the API', () => {
    const activation = new ReturnPathActivation(() => ({ enabled: false }));
    const count = () => 2;
    const deps = forward({ returnPathActivation: activation, returnPathConnectorCount: count });
    expect(deps.returnPathActivation).toBe(activation);
    expect(deps.returnPathConnectorCount).toBe(count);
    activation.dispose();
  });
  it('keeps runtime evidence available through the production composition seam', () => {
    const runtimeDiagnostics = createRuntimeDiagnostics({});
    expect(forward({ runtimeDiagnostics }).runtimeDiagnostics).toBe(runtimeDiagnostics);
  });

  // Both were dropped here once: deleted projects kept their images on disk, and the
  // audit routes and deletion events never reached the route layer.
  it('passes post-delete image cleanup and the audit trail through', () => {
    const onProjectHidden = vi.fn(async () => {});
    const audit = { recorder: {}, log: {} } as NonNullable<ServerDeps['audit']>;
    const got = forward({ onProjectHidden, audit });
    expect(got.onProjectHidden).toBe(onProjectHidden);
    expect(got.audit).toBe(audit);
  });

  // Dropped here, the delete route removed the row itself and the cleanup worker
  // skipped the record, leaving the project's Runner folder and data behind.
  it('passes the deleted-project cleanup queue through', () => {
    const projectCleanup = { setSessionReaper: vi.fn() };
    expect(forward({ projectCleanup }).projectCleanup).toBe(projectCleanup);
  });

  it('passes the Knowledge data root through to the session file routes', () => {
    const got = forward({ dataRoot: '/srv/verity' });
    expect(got.dataRoot).toBe('/srv/verity');
  });

  it('passes direct-listener TLS and device-pairing authority through', () => {
    const https = { key: 'key', cert: 'certificate' };
    const devicePairing = {
      exchange: vi.fn(),
      verifySession: vi.fn(),
    } as unknown as NonNullable<ServerDeps['devicePairing']>;
    const got = forward({ https, devicePairing });
    expect(got.https).toBe(https);
    expect(got.devicePairing).toBe(devicePairing);
  });

  it('passes the browser export and authenticated public origin through', () => {
    const browserRequestOrigin = vi.fn(() => 'https://core.local');
    const got = forward({ webAppDir: '/srv/verity/web', browserRequestOrigin });
    expect(got.webAppDir).toBe('/srv/verity/web');
    expect(got.browserRequestOrigin).toBe(browserRequestOrigin);
  });

  it('passes the managed release-channel resolver through', () => {
    const serverUpdateResolver = { resolve: vi.fn() };
    const got = forward({ serverUpdateResolver });
    expect(got.serverUpdateResolver).toBe(serverUpdateResolver);
  });

  /**
   * The state path is the notifier's on/off switch — `buildServer` builds no
   * notifier without it. Declared in `EmbeddedServerConfig` and set by `main.ts`,
   * it was dropped here in between: the conditional spread type-checks, so the
   * feature would have shipped inert in production with every unit test green.
   */
  it('passes the update-notifier state path through, without which nothing is announced', () => {
    const got = forward({ serverUpdateNotifierStatePath: '/data/server-state/announced.json' });
    expect(got.serverUpdateNotifierStatePath).toBe('/data/server-state/announced.json');
  });

  it('passes the sandbox git through, so the GitHub-free merge is not refused as unconfigured', () => {
    const sandboxGit = vi.fn(() => async () => '');
    const got = forward({ sandboxGit });
    expect(got.sandboxGit).toBe(sandboxGit);
  });

  it('passes the project-fleet dependencies through', () => {
    const listProjectGitHubIssues = vi.fn(async () => ({
      connected: true,
      viewerLogin: null,
      issues: [],
    }));
    const listAvailableRepositories = vi.fn(async () => [project]);
    const reconcileProjectState = vi.fn(async () => project);
    const refreshProjectToken = vi.fn(async () => undefined);
    const got = forward({
      listProjectGitHubIssues,
      listAvailableRepositories,
      reconcileProjectState,
      refreshProjectToken,
    });
    expect(got.listProjectGitHubIssues).toBe(listProjectGitHubIssues);
    expect(got.listAvailableRepositories).toBe(listAvailableRepositories);
    expect(got.reconcileProjectState).toBe(reconcileProjectState);
    expect(got.refreshProjectToken).toBe(refreshProjectToken);
  });

  it('passes the Uplink lifecycle dependencies through', () => {
    const previewShareManager = {
      isAvailable: vi.fn(() => true),
    } as unknown as NonNullable<ServerDeps['previewShareManager']>;
    const onUplinkCredentialsChanged = vi.fn();
    const onPremiumFeatureSwitchesChanged = vi.fn();
    const got = forward({
      previewShareManager,
      onUplinkCredentialsChanged,
      onPremiumFeatureSwitchesChanged,
    });
    expect(got.previewShareManager).toBe(previewShareManager);
    expect(got.onUplinkCredentialsChanged).toBe(onUplinkCredentialsChanged);
    expect(got.onPremiumFeatureSwitchesChanged).toBe(onPremiumFeatureSwitchesChanged);
  });

  it('omits an absent dep instead of forwarding an explicit undefined', () => {
    const got = forward({});
    expect('dataRoot' in got).toBe(false);
    expect('sandboxGit' in got).toBe(false);
    expect('reconcileProjectState' in got).toBe(false);
    expect('previewShareManager' in got).toBe(false);
    expect('onUplinkCredentialsChanged' in got).toBe(false);
    expect('onPremiumFeatureSwitchesChanged' in got).toBe(false);
  });
});
