import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventStore, migrateToLatest } from '@verity/store';
import { createEmbeddedDb } from '@verity/store/testing';

import { type EmbeddedServer } from './embedded.js';
import { buildTestEmbeddedServer } from './testing.js';
import { testProjectRelayConfig } from './embedded-server.test-helper.js';
import { ProvisionerImpl } from './provisioner.js';
import {
  startAgentGatewayControlServer,
  type AgentGatewayConfiguration,
} from './agent-gateway-control.js';

describe('buildEmbeddedServer', () => {
  let server: EmbeddedServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
    vi.unstubAllGlobals();
  });

  it('honors logger + permissionMode + push config', async () => {
    server = await buildTestEmbeddedServer({
      logger: false,
      permissionMode: 'auto',
      pushEnabled: true,
    });
    const res = await server.app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json().pushEnabled).toBe(true);
  });

  it('wires the OpenCode backend + /models from settings', async () => {
    const providerModels = ['zai-org/GLM-5.2', 'provider/another-model'];
    const fetchModels = vi.fn(async () =>
      Response.json({ data: providerModels.map((id) => ({ id })) }),
    );
    vi.stubGlobal('fetch', fetchModels);
    server = await buildTestEmbeddedServer();
    const init = await server.app.inject({
      method: 'POST',
      url: '/secret/init',
      payload: { password: 'correct horse battery staple', deviceLabel: 'test device' },
    });
    const token = String(init.json().token);
    const settings = await server.app.inject({
      method: 'PATCH',
      url: '/settings',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        opencodeBaseUrl: 'https://api.deepinfra.test/v1',
        opencodeApiKey: 'opencode-key-fixture',
      },
    });
    expect(settings.statusCode).toBe(200);
    expect(fetchModels).toHaveBeenCalledWith(
      new URL('https://api.deepinfra.test/v1/models'),
      expect.objectContaining({ method: 'GET', redirect: 'manual' }),
    );
    const res = await server.app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);

    const models = await server.app.inject({
      method: 'GET',
      url: '/models',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(models.statusCode).toBe(200);
    const body = models.json<{ models: string[]; default?: string }>();
    // OpenCode requires a project sandbox, so it is available for explicit
    // project selection but never becomes the project-less global default.
    expect(body.default).toBeUndefined();
    expect(body.models).toEqual(providerModels.map((id) => `verity/${id}`).sort());
  });

  it('offers Codex and OpenCode models side by side', async () => {
    const providerModels = ['zai-org/GLM-5.2', 'provider/another-model'];
    const fetchModels = vi.fn(async () =>
      Response.json({ data: providerModels.map((id) => ({ id })) }),
    );
    vi.stubGlobal('fetch', fetchModels);
    server = await buildTestEmbeddedServer({
      codexEnabled: true,
      codexModels: ['codex/gpt-5.6-sol'],
    });

    // Codex ids are gated on a stored Codex login — a subscription backend is not
    // offered in the picker without one — while the OpenCode ids are not, because they
    // are pay-per-token against the operator's own provider config. Storing the login
    // is what makes this a side-by-side case rather than an OpenCode-only one.
    const init = await server.app.inject({
      method: 'POST',
      url: '/secret/init',
      payload: { password: 'correct horse battery staple', deviceLabel: 'test device' },
    });
    const token = init.json().token as string;
    const settings = await server.app.inject({
      method: 'PATCH',
      url: '/settings',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        codexAuthJson: '{"tokens":{"access_token":"codex-token"}}',
        opencodeBaseUrl: 'https://api.deepinfra.test/v1',
        opencodeApiKey: 'opencode-key-fixture',
      },
    });
    expect(settings.statusCode).toBe(200);

    const models = await server.app.inject({
      method: 'GET',
      url: '/models',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(models.statusCode).toBe(200);
    const body = models.json<{ models: string[]; default?: string }>();
    expect(body.default).toBe('codex/gpt-5.6-sol');
    expect(body.models).toEqual(
      ['codex/gpt-5.6-sol', ...providerModels.map((id) => `verity/${id}`)].sort(),
    );
  });

  it('refreshes visible Codex models from the credential-free bundled catalog', async () => {
    const bundled = vi.fn(async () => ['codex/gpt-5.6-sol', 'codex/gpt-5.6-terra']);
    server = await buildTestEmbeddedServer({
      codexEnabled: true,
      codexBundledModelLoader: bundled,
    });

    const init = await server.app.inject({
      method: 'POST',
      url: '/secret/init',
      payload: { password: 'correct horse battery staple', deviceLabel: 'test device' },
    });
    const token = init.json().token as string;
    const settings = await server.app.inject({
      method: 'PATCH',
      url: '/settings',
      headers: { authorization: `Bearer ${token}` },
      payload: { codexAuthJson: '{"tokens":{"access_token":"codex-token"}}' },
    });
    expect(settings.statusCode).toBe(200);

    const response = await server.app.inject({
      method: 'GET',
      url: '/models',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      models: ['codex/gpt-5.6-sol', 'codex/gpt-5.6-terra'],
      modelOrder: ['codex/gpt-5.6-sol', 'codex/gpt-5.6-terra'],
      default: 'codex/gpt-5.6-sol',
    });
    expect(bundled).toHaveBeenCalled();
  });

  it('keeps the credential-free bundled Codex catalog across a sealed restart and unlock', async () => {
    // Reproduces the restart bug: after a reboot the secret store is sealed, so the
    // stored login cannot be decrypted. The picker must still be populated from the
    // bundled catalog, which needs neither an unlock nor a materialized credential,
    // instead of stalling on the `codex/default` fallback.
    const dataDir = await mkdtemp(join(tmpdir(), 'verity-codex-sealed-'));
    const password = 'correct horse battery staple';
    const bundled = vi.fn(async () => ['codex/gpt-5.6-nova']);
    try {
      // Phase 1 — a live, unlocked server logs Codex in and persists the encrypted
      // login in the encrypted on-disk store, then shuts down cleanly.
      const first = await buildTestEmbeddedServer({
        dataDir,
        codexEnabled: true,
        codexBundledModelLoader: bundled,
      });
      const init = await first.app.inject({
        method: 'POST',
        url: '/secret/init',
        payload: { password, deviceLabel: 'test device' },
      });
      const firstToken = init.json().token as string;
      const login = await first.app.inject({
        method: 'PATCH',
        url: '/settings',
        headers: { authorization: `Bearer ${firstToken}` },
        payload: { codexAuthJson: '{"tokens":{"access_token":"codex-token"}}' },
      });
      expect(login.statusCode).toBe(200);
      await first.close();

      bundled.mockClear();

      // Phase 2 — restart against the same store. It boots SEALED, but the bundled
      // catalog remains available without reading the stored login.
      server = await buildTestEmbeddedServer({
        dataDir,
        codexEnabled: true,
        codexBundledModelLoader: bundled,
      });
      // The phase-1 device token is a persisted SHA-256 hash (auth.ts), reloaded into
      // the registry on restart, so it authenticates the gated `/models` route while the
      // store is still sealed — no unlock needed to read the picker.
      const sealedModels = await server.app.inject({
        method: 'GET',
        url: '/models',
        headers: { authorization: `Bearer ${firstToken}` },
      });
      expect(sealedModels.statusCode).toBe(200);
      expect(sealedModels.json()).toEqual({
        models: ['codex/gpt-5.6-nova'],
        modelOrder: ['codex/gpt-5.6-nova'],
        default: 'codex/gpt-5.6-nova',
      });
      expect(bundled).toHaveBeenCalled();

      // Unlock refreshes the same credential-free catalog. The Server never
      // materializes Codex credentials merely to discover models.
      const unlock = await server.app.inject({
        method: 'POST',
        url: '/secret/unlock',
        payload: { password, deviceLabel: 'test device' },
      });
      expect(unlock.statusCode).toBe(200);

      const unlockedModels = await server.app.inject({
        method: 'GET',
        url: '/models',
        headers: { authorization: `Bearer ${firstToken}` },
      });
      expect(unlockedModels.statusCode).toBe(200);
      expect(unlockedModels.json()).toEqual({
        models: ['codex/gpt-5.6-nova'],
        modelOrder: ['codex/gpt-5.6-nova'],
        default: 'codex/gpt-5.6-nova',
      });
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it('retains Claude projection on transient refresh failure and retries the registered timer', async () => {
    const root = await mkdtemp(join(tmpdir(), 'verity-claude-projection-'));
    const socketPath = join(root, 'control.sock');
    const configured: AgentGatewayConfiguration[] = [];
    const intervals = vi.spyOn(globalThis, 'setInterval');
    let refreshMode: 'unavailable' | 'ready' | 'rejected' = 'unavailable';
    const refresh = vi.fn(async (url: string | URL | Request) => {
      const target = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
      if (target.startsWith('https://opencode.test/')) {
        return new Response(JSON.stringify({ data: [{ id: 'provider/model' }] }));
      }
      if (refreshMode === 'unavailable') throw new Error('network unavailable');
      return new Response(
        JSON.stringify(
          refreshMode === 'rejected'
            ? { error: 'invalid_grant' }
            : { access_token: 'recovered-token', refresh_token: 'rotated-token', expires_in: 3600 },
        ),
        { status: refreshMode === 'rejected' ? 400 : 200 },
      );
    });
    vi.stubGlobal('fetch', refresh);
    const control = await startAgentGatewayControlServer({
      socketPath,
      configure(value): void {
        configured.push(value);
      },
      status: () => ({
        ready: true,
        configured: configured.length > 0,
        claudePeerCount: 0,
        codexCredentialReady: true,
        codexListenerReady: true,
      }),
    });
    try {
      server = await buildTestEmbeddedServer({
        dataDir: join(root, 'data'),
        ...testProjectRelayConfig,
        dockerBaseUrl: 'http://127.0.0.1:1',
        hostCloneRoot: '/tmp/verity-projects',
        agentGatewayControlSocket: socketPath,
        agentGatewayUnsealKey: 'a'.repeat(64),
      });
      const init = await server.app.inject({
        method: 'POST',
        url: '/secret/init',
        payload: { password: 'correct horse battery staple', deviceLabel: 'test device' },
      });
      const headers = { authorization: `Bearer ${String(init.json().token)}` };
      const unauthenticated = await server.app.inject({ method: 'GET', url: '/settings' });
      expect(unauthenticated.statusCode).toBe(401);
      const login = async (expiresAt: number): Promise<void> => {
        const response = await server!.app.inject({
          method: 'PATCH',
          url: '/settings',
          headers,
          payload: {
            claudeCodeOauthCredentialsJson: JSON.stringify({
              claudeAiOauth: {
                accessToken: 'initial-token',
                refreshToken: 'initial-refresh',
                expiresAt,
              },
            }),
          },
        });
        expect(response.statusCode).toBe(200);
      };
      const status = async (): Promise<unknown> => {
        const response = await server!.app.inject({ method: 'GET', url: '/settings', headers });
        expect(response.statusCode).toBe(200);
        expect(response.body).not.toContain('initial-refresh');
        expect(response.body).not.toContain('initial-token');
        expect(response.body).not.toContain('rotated-token');
        expect(response.body).not.toContain('recovered-token');
        return response.json().settings.claudeCredentialStatus;
      };
      await login(Date.now() + 3_600_000);
      await vi.waitFor(() =>
        expect(configured.at(-1)?.claude.credential?.accessToken).toBe('initial-token'),
      );
      const otherLogins = await server.app.inject({
        method: 'PATCH',
        url: '/settings',
        headers,
        payload: {
          codexAuthJson: '{"tokens":{"access_token":"codex-token"}}',
          opencodeBaseUrl: 'https://opencode.test/v1',
          opencodeApiKey: 'opencode-token',
        },
      });
      expect(otherLogins.statusCode).toBe(200);
      await vi.waitFor(() =>
        expect(configured.at(-1)).toMatchObject({
          codex: { credential: { authJson: '{"tokens":{"access_token":"codex-token"}}' } },
          opencode: { apiKey: 'opencode-token' },
        }),
      );
      const firstApplied = configured.length;
      await login(1);
      await vi.waitFor(async () =>
        expect(await status()).toMatchObject({ state: 'refresh_failed' }),
      );
      const afterFailureApplied = configured.length;
      await vi.waitFor(() => expect(configured.length).toBeGreaterThan(afterFailureApplied), {
        timeout: 7_500,
      });
      // A resolved refresh failure must never become a revocation snapshot.
      expect(
        configured
          .slice(firstApplied)
          .every((value) => value.claude.credential?.accessToken === 'initial-token'),
      ).toBe(true);
      expect(configured.at(-1)?.claude.credential?.accessToken).toBe('initial-token');

      // Another provider's logout must reach the gateway even while Claude's
      // own refresh remains unavailable.
      const otherLogout = await server.app.inject({
        method: 'PATCH',
        url: '/settings',
        headers,
        payload: { codexAuthJson: null, opencodeApiKey: null },
      });
      expect(otherLogout.statusCode).toBe(200);
      await vi.waitFor(() => {
        expect(configured.at(-1)?.codex?.credential.authJson).toBeNull();
        expect(configured.at(-1)?.opencode).toBeUndefined();
        expect(configured.at(-1)?.claude.credential?.accessToken).toBe('initial-token');
      });

      refreshMode = 'ready';
      const retry = intervals.mock.calls.find(
        ([callback, delay]) =>
          delay === 60_000 &&
          typeof callback === 'function' &&
          callback.name === 'projectCredentialSafely',
      )?.[0];
      expect(retry).toBeTypeOf('function');
      if (typeof retry === 'function') retry();
      await vi.waitFor(() =>
        expect(configured.at(-1)?.claude.credential?.accessToken).toBe('recovered-token'),
      );
      expect(await status()).toEqual({ state: 'ready', code: null });

      refreshMode = 'rejected';
      await login(1);
      await vi.waitFor(async () =>
        expect(await status()).toEqual({ state: 'relogin_required', code: 'refresh_rejected' }),
      );
      await vi.waitFor(() => expect(configured.at(-1)?.claude.credential?.accessToken).toBeNull());

      await login(Date.now() + 3_600_000);
      await vi.waitFor(() =>
        expect(configured.at(-1)?.claude.credential?.accessToken).toBe('initial-token'),
      );
      const logout = await server.app.inject({
        method: 'PATCH',
        url: '/settings',
        headers,
        payload: { claudeCodeOauthCredentialsJson: null },
      });
      expect(logout.statusCode).toBe(200);
      await vi.waitFor(() => expect(configured.at(-1)?.claude.credential?.accessToken).toBeNull());
      expect(await status()).toEqual({ state: 'missing', code: null });
    } finally {
      await server?.close();
      server = undefined;
      await control.close();
      intervals.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each([false, true])(
    'configures the agent gateway on unlock rather than on the 60s credential timer (Claude refresh unavailable: %s)',
    async (refreshUnavailable) => {
      // Reproduces the self-update stall. A sealed boot cannot read the Claude
      // credential, so `agentGatewayAccessToken` stayed `undefined` — and the
      // identity projection that runs on unlock skips sending a configuration
      // entirely in that state. The synchronizer then has no snapshot, which makes
      // its 5s reconciler a no-op (`latest === undefined`), so the gateway stayed
      // unconfigured until the 60s credential timer happened to fire.
      //
      // That hole is what a self-update falls into: it replaces the gateway with a
      // fresh container, whose `/healthz` answers 200 only once the Server has
      // projected into it, and gives up after ~30s. Measured on the dev-server:
      // unlock at 08:15:22, updater gave up at 08:16:16, credential timer due at
      // 08:16:22 — six seconds short, so every update rolled back. The signature
      // was zero reconciliation attempts during the entire replacement window.
      const root = await mkdtemp(join(tmpdir(), 'verity-agent-gateway-unlock-'));
      const dataDir = join(root, 'data');
      const socketPath = join(root, 'control.sock');
      const password = 'correct horse battery staple';
      const configured: AgentGatewayConfiguration[] = [];
      const order: string[] = [];
      const resume = vi
        .spyOn(ProvisionerImpl.prototype, 'resumeProjectRelay')
        .mockImplementation(async (id) => {
          order.push(`resume:${id}`);
          if (id === 'unavailable-unlock') throw new Error('host egress service unavailable');
        });
      if (refreshUnavailable) {
        vi.stubGlobal(
          'fetch',
          vi.fn(async () => {
            throw new Error('network unavailable');
          }),
        );
      }
      const control = await startAgentGatewayControlServer({
        socketPath,
        configure(value): void {
          configured.push(value);
          order.push('configure');
        },
        status: () => ({
          ready: true,
          configured: configured.length > 0,
          claudePeerCount: 0,
          codexCredentialReady: true,
          codexListenerReady: true,
        }),
      });
      // The egress identity — the thing `projectAgentGatewayIdentity` returns early
      // without — is only built for a Docker-backed server with a clone root, so
      // this needs the full relay config rather than the gateway keys alone.
      const gatewayConfig = {
        ...testProjectRelayConfig,
        dockerBaseUrl: 'http://127.0.0.1:1',
        hostCloneRoot: '/tmp/verity-projects',
        agentGatewayControlSocket: socketPath,
        // The gateway's control protocol rejects anything that is not 64 hex
        // characters, so the shared placeholder key would fail validation rather
        // than the assertion — a green test that proves nothing.
        agentGatewayUnsealKey: 'a'.repeat(64),
      } as const;
      try {
        // Phase 1 — create the store and persist a Claude credential into it. The
        // credential is the whole point: without one stored, reading it while
        // sealed resolves harmlessly to "revoked" instead of throwing, the token
        // is settled at construction, and the bug cannot appear at all.
        const first = await buildTestEmbeddedServer({ dataDir, ...gatewayConfig });
        try {
          const init = await first.app.inject({
            method: 'POST',
            url: '/secret/init',
            payload: { password, deviceLabel: 'test device' },
          });
          expect(init.statusCode).toBe(200);
          const token = init.json().token as string;
          const login = await first.app.inject({
            method: 'PATCH',
            url: '/settings',
            headers: { authorization: `Bearer ${token}` },
            payload: {
              claudeCodeOauthCredentialsJson: '{"claudeAiOauth":{"accessToken":"claude-db-token"}}',
              codexAuthJson:
                '{"tokens":{"access_token":"codex-access","refresh_token":"codex-refresh","account_id":"account-1"}}',
            },
          });
          expect(login.statusCode).toBe(200);
          if (refreshUnavailable) {
            const expires = await first.app.inject({
              method: 'PATCH',
              url: '/settings',
              headers: { authorization: `Bearer ${token}` },
              payload: {
                claudeCodeOauthCredentialsJson: JSON.stringify({
                  claudeAiOauth: {
                    accessToken: 'claude-db-token',
                    refreshToken: 'refresh-token',
                    expiresAt: 1,
                  },
                }),
              },
            });
            expect(expires.statusCode).toBe(200);
          }
        } finally {
          // An assertion above must not leak this server's timers into the rest of
          // the suite; the phase-2 server is the suite-managed one.
          await first.close();
        }

        const retainedDb = createEmbeddedDb(dataDir);
        try {
          const retainedStore = new EventStore(retainedDb);
          // A failed project dependency must not prevent administrative unlock
          // or stop another retained project's listener recovery.
          await retainedStore.upsertProject({
            id: 'unavailable-unlock',
            owner: 'local',
            repo: 'unavailable',
            containerName: 'dev-unavailable',
            state: 'active',
          });
          await retainedStore.upsertProject({
            id: 'retained-unlock',
            owner: 'local',
            repo: 'retained',
            containerName: 'dev-retained',
            state: 'active',
          });
        } finally {
          await retainedDb.destroy();
        }

        // Phase 2 — boot SEALED against that store, the state a host reboot or a
        // self-update handover leaves behind.
        configured.length = 0;
        server = await buildTestEmbeddedServer({ dataDir, ...gatewayConfig });
        expect(configured).toEqual([]);

        order.length = 0;
        const unlock = await server.app.inject({
          method: 'POST',
          url: '/secret/unlock',
          payload: { password, deviceLabel: 'test device' },
        });
        expect(unlock.statusCode).toBe(200);
        expect(resume).toHaveBeenCalledWith('unavailable-unlock');
        expect(resume).toHaveBeenCalledWith('retained-unlock');
        expect(order.indexOf('resume:retained-unlock')).toBeGreaterThanOrEqual(0);

        // Two things are asserted, and both matter. The DEADLINE: a configuration
        // has to reach the gateway now, well inside a replacement's health window
        // — waiting longer here would pass on the unfixed code too. And the
        // CONTENT: it must carry the credential that was locked away, not a
        // revocation. A refresh that resolved to `null` would leave the gateway
        // refusing to start its listener, so `/healthz` stays 503 and the update
        // still fails — a configuration arriving is not the same as the right one.
        await vi.waitFor(
          () =>
            expect(configured.at(-1)?.claude.credential).toEqual({
              unsealKey: 'a'.repeat(64),
              ...(refreshUnavailable ? {} : { accessToken: 'claude-db-token' }),
            }),
          { timeout: 5_000 },
        );
        expect(order.indexOf('configure')).toBeGreaterThan(order.indexOf('resume:retained-unlock'));
        expect(configured.at(-1)?.codex?.credential).toMatchObject({
          unsealKey: 'a'.repeat(64),
          authJson:
            '{"tokens":{"access_token":"codex-access","refresh_token":"codex-refresh","account_id":"account-1"}}',
        });
        expect(configured.at(-1)?.codex?.credential.sourceRevision).toMatch(/^[a-f0-9]{64}$/u);
      } finally {
        resume.mockRestore();
        await control.close();
        await rm(root, { recursive: true, force: true });
      }
    },
    60_000,
  );

  it('does not expose OpenCode models until all settings are configured', async () => {
    server = await buildTestEmbeddedServer();
    const res = await server.app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);

    const models = await server.app.inject({ method: 'GET', url: '/models' });
    expect(models.statusCode).toBe(200);
    const body = models.json<{ models: string[]; default?: string }>();
    expect(body.default).toBeUndefined();
    expect(body.models).toEqual([]);
  });

  it('returns the local project cache when provisioning is not configured (#174)', async () => {
    server = await buildTestEmbeddedServer();
    const res = await server.app.inject({ method: 'GET', url: '/projects' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it('does not resume relay-era Codex project turns through credential-bearing docker exec', async () => {
    const root = mkdtempSync(join(tmpdir(), 'verity-relay-resume-'));
    const dataDir = join(root, 'db');
    const hostCloneRoot = join(root, 'clones');
    const worktree = join(hostCloneRoot, 'heey-global-k8s', '.verity-sessions', 'agent-test');
    mkdirSync(worktree, { recursive: true });
    const db = createEmbeddedDb(dataDir);
    await migrateToLatest(db);
    const store = new EventStore(db);
    await store.upsertProject({
      id: 'p-k8s',
      owner: 'heey-global',
      repo: 'k8s',
      containerName: 'dev-heey-k8s',
      state: 'active',
    });
    await store.createSession({
      sessionId: 's-k8s',
      worktree,
      model: 'codex/default',
      projectId: 'p-k8s',
    });
    await db.destroy();

    const binDir = join(root, 'bin');
    const argsFile = join(root, 'docker-args.json');
    mkdirSync(binDir, { recursive: true });
    const fakeDocker = join(binDir, 'docker');
    writeFileSync(
      fakeDocker,
      `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)) + "\\n");
process.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: 'codex-thread' }) + "\\n");
`,
    );
    chmodSync(fakeDocker, 0o755);
    const oldPath = process.env.PATH;
    process.env.PATH = `${binDir}:${oldPath ?? ''}`;
    try {
      server = await buildTestEmbeddedServer({
        ...testProjectRelayConfig,
        dataDir,
        dockerBaseUrl: 'http://docker-proxy:2375/v1.41',
        hostCloneRoot,
        codexEnabled: true,
        runnerSupervisor: true,
        runnerSupervisorTrustedDefaultImage: true,
      });
      const res = await server.app.inject({
        method: 'POST',
        url: '/sessions/s-k8s/turns',
        payload: { prompt: 'diagnose' },
      });
      expect(res.statusCode).toBe(202);
      await new Promise((resolve) => setTimeout(resolve, 100));
      // A rejected relay-era turn need not invoke the Docker CLI at all.
      const calls = (existsSync(argsFile) ? readFileSync(argsFile, 'utf8').trim().split('\n') : [])
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[]);
      expect(calls.some((call) => call.includes('codex'))).toBe(false);
    } finally {
      process.env.PATH = oldPath;
    }
  });

  it('wires sandbox update status whenever project Docker provisioning is configured', async () => {
    server = await buildTestEmbeddedServer({
      ...testProjectRelayConfig,
      dockerBaseUrl: 'http://127.0.0.1:9234/v1.41',
      hostCloneRoot: '/data/dev',
    });

    const created = await server.app.inject({
      method: 'POST',
      url: '/projects',
      payload: { repo: 'heey-global/legal-docs' },
    });
    expect(created.statusCode).toBe(201);

    const project = await server.app.inject({
      method: 'GET',
      url: `/projects/${String(created.json().project.id)}`,
    });
    expect(project.statusCode).toBe(200);
    expect(project.json()).toEqual(
      expect.objectContaining({
        project: expect.objectContaining({
          owner: 'heey-global',
          repo: 'legal-docs',
          sandboxUpdate: expect.objectContaining({
            state: 'unknown',
            reason: 'project is not active',
          }),
        }),
      }),
    );
    const repositories = await server.app.inject({ method: 'GET', url: '/github/repositories' });
    expect(repositories.statusCode).toBe(200);
    expect(repositories.json()).toEqual([
      expect.objectContaining({
        id: 'repository:heey-global/legal-docs',
        owner: 'heey-global',
        repo: 'legal-docs',
        containerName: 'repository:heey-global/legal-docs',
        state: 'absent',
        imageRef: null,
        provisionError: null,
        sandboxUpdate: expect.objectContaining({
          state: 'unknown',
          reason: 'project is not active',
        }),
      }),
    ]);
  });

  it('rejects an unknown permissionMode at build time (not a background spawn failure)', async () => {
    await expect(buildTestEmbeddedServer({ permissionMode: 'acceptedits' })).rejects.toThrow(
      /invalid permissionMode/,
    );
  });

  it('close() is idempotent — a double call coalesces onto one teardown', async () => {
    const s = await buildTestEmbeddedServer();
    await Promise.all([s.close(), s.close()]); // concurrent
    await s.close(); // repeat after settled — still safe, no throw

    // A fresh build afterwards shares no global state.
    server = await buildTestEmbeddedServer();
    const res = await server.app.inject({ method: 'GET', url: '/sessions' });
    expect(res.statusCode).toBe(200);
  });
});
