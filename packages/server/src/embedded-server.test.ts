import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:net';
import { mkdir, utimes, writeFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deriveKeyFromPassword, EventStore, migrateToLatest } from '@verity/store';
import { createEmbeddedDb } from '@verity/store/testing';
import { pendingSessionCleanups, queueSessionCleanup } from './pending-session-cleanup.js';

import { type EmbeddedServer, type EmbeddedServerConfig } from './embedded.js';
import { buildTestEmbeddedServer } from './testing.js';
import { secretJobsConfig, testProjectRelayConfig } from './embedded-server.test-helper.js';
import { ProvisionerImpl } from './provisioner.js';

describe('buildEmbeddedServer', () => {
  it('validates Secret Job activation atomically and requires direct unix attach', async () => {
    const withoutResolver = { ...secretJobsConfig() };
    delete withoutResolver.resolveSecrets;
    await expect(
      buildTestEmbeddedServer({
        dockerBaseUrl: 'unix:///var/run/docker.sock',
        secretJobs: withoutResolver,
      }),
    ).rejects.toThrow(/exactly one of resolveSecrets or doppler/);
    await expect(
      buildTestEmbeddedServer({
        dockerBaseUrl: 'unix:///var/run/docker.sock',
        secretJobs: {
          ...secretJobsConfig(),
          doppler: {},
        },
      }),
    ).rejects.toThrow(/exactly one of resolveSecrets or doppler/);
    await expect(buildTestEmbeddedServer({ secretJobs: secretJobsConfig() })).rejects.toThrow(
      /dockerBaseUrl is required/,
    );
    await expect(
      buildTestEmbeddedServer({
        dockerBaseUrl: 'http://docker-proxy:2375/v1.41',
        secretJobs: secretJobsConfig(),
      }),
    ).rejects.toThrow(/unix Docker socket/);
    await expect(
      buildTestEmbeddedServer({
        dockerBaseUrl: 'unix://',
        secretJobs: secretJobsConfig(),
      }),
    ).rejects.toThrow(/empty socket path/);
    await expect(
      buildTestEmbeddedServer({
        dockerBaseUrl: 'unix://relative.sock',
        secretJobs: secretJobsConfig(),
      }),
    ).rejects.toThrow(/absolute, non-empty unix Docker socket path/);
    await expect(
      buildTestEmbeddedServer({
        dockerBaseUrl: 'unix:///var/run/docker.sock',
        secretJobs: {
          ...secretJobsConfig(),
          executorImageRepository: 'ghcr.io/example/worker:latest',
        },
      }),
    ).rejects.toThrow(/untagged repository/);
    await expect(
      buildTestEmbeddedServer({
        dockerBaseUrl: 'unix:///var/run/docker.sock',
        secretJobs: {
          ...secretJobsConfig(),
          executorImageRepository: 'ghcr.io/example/',
        },
      }),
    ).rejects.toThrow(/untagged repository/);
    server = await buildTestEmbeddedServer({
      dockerBaseUrl: 'unix:///var/run/docker.sock',
      secretJobs: {
        ...secretJobsConfig(),
        executorImageRepository: 'localhost:5000/example/worker',
      },
    });
    expect(server.secretJobs).toBeDefined();
  });

  it('composes the durable Secret Job core when every collaborator is present', async () => {
    server = await buildTestEmbeddedServer({
      dockerBaseUrl: 'unix:///var/run/docker.sock',
      secretJobs: secretJobsConfig(),
    });

    expect(server.secretJobs).toBeDefined();
    expect(server.secretJobs?.executor.boundGrants()).toBe(0);
    const invocation = {
      context: {
        protocolVersion: 1 as const,
        projectId: 'project-1',
        sessionId: 'session-1',
        turnId: 'turn-1',
        toolCallId: 'call-1',
        channel: 'codex-mcp' as const,
      },
      request: {
        kind: 'restricted' as const,
        profile: { id: 'fixed-read', version: 1, policyHash: 'a'.repeat(64) },
        parameters: { operation: 'read' },
        snapshotId: 'b'.repeat(64),
      },
    };
    const actor = { actorId: 'actor-1', authorizationHash: 'c'.repeat(64) };
    await expect(server.secretJobs?.service.request(invocation, actor)).resolves.toEqual({
      approvalId: 'approval-1',
    });
    await expect(server.secretJobs?.frames.readPage('job-1')).resolves.toEqual({
      frames: [],
      nextSequence: 0,
      hasMore: false,
    });
  });

  it('does not require provider administration for the transitional resolver', async () => {
    const config = secretJobsConfig();
    delete config.authorizeProviderAdministration;
    server = await buildTestEmbeddedServer({
      dockerBaseUrl: 'unix:///var/run/docker.sock',
      secretJobs: config,
    });
    expect(server.secretJobs).toBeDefined();
  });

  it('composes the real Doppler resolver with the durable catalog at startup', async () => {
    const config = secretJobsConfig();
    delete config.resolveSecrets;
    const fetch = vi.fn(() => Promise.reject(new Error('must not run during composition')));
    server = await buildTestEmbeddedServer({
      dockerBaseUrl: 'unix:///var/run/docker.sock',
      secretJobs: {
        ...config,
        doppler: { fetch },
      },
    });

    expect(server.secretJobs).toBeDefined();
    expect(server.secretJobs?.executor.boundGrants()).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  let server: EmbeddedServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
    vi.unstubAllGlobals();
  });

  it('rejects project Docker provisioning without a project relay at startup', async () => {
    await expect(
      buildTestEmbeddedServer({
        dockerBaseUrl: 'unix:///var/run/docker.sock',
        hostCloneRoot: '/tmp/workspaces',
      }),
    ).rejects.toThrow('Project Docker provisioning requires a digest-pinned project relay image');
  });

  it('rejects retired relay transport options from untyped callers', async () => {
    await expect(
      buildTestEmbeddedServer({
        signingBrokerUrl: 'http://legacy-broker',
      } as EmbeddedServerConfig & { signingBrokerUrl: string }),
    ).rejects.toThrow('signingBrokerUrl was removed');
  });

  it('rejects empty mandatory relay paths', async () => {
    await expect(
      buildTestEmbeddedServer({
        ...testProjectRelayConfig,
        dockerBaseUrl: 'unix:///var/run/docker.sock',
        hostCloneRoot: '',
      }),
    ).rejects.toThrow('project relay requires: hostCloneRoot');
  });

  it('rejects an invalid mandatory Claude connector port', async () => {
    await expect(
      buildTestEmbeddedServer({
        ...testProjectRelayConfig,
        dockerBaseUrl: 'unix:///var/run/docker.sock',
        hostCloneRoot: '/tmp/workspaces',
        claudeConnectorPort: 0,
      }),
    ).rejects.toThrow('project relay requires: claudeConnectorPort');
  });

  it('wires an in-memory embedded server that serves the control-plane routes', async () => {
    server = await buildTestEmbeddedServer(); // no dataDir → in-memory pglite

    const health = await server.app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    // /healthz also carries the server version (baked in at release; a sentinel in
    // dev/test) — assert the liveness field and that a version string is present.
    expect(health.json()).toMatchObject({
      status: 'ok',
      version: expect.any(String),
      pushEnabled: false,
    });

    // The DB was migrated and wired: an empty store returns an empty list.
    const sessions = await server.app.inject({ method: 'GET', url: '/sessions' });
    expect(sessions.statusCode).toBe(200);
    expect(sessions.json()).toEqual([]);
  });

  it('runs the orphaned-transcript sweep on boot when a deployment leaves it on', async () => {
    // The units are covered directly; what this pins is the WIRING — that a booted
    // server points the sweep at `<dataVolumeRoot>/runners`, hands it the store's live
    // ids, and runs it with the real defaults rather than a test's. `buildTestEmbeddedServer`
    // keeps it off precisely because it deletes files, so this asks for it explicitly.
    const root = mkdtempSync(join(tmpdir(), 'verity-sweep-wiring-'));
    try {
      // A store with a session in it. Not decoration: an empty `sessions` table is how a
      // server pointed at the wrong control-plane database looks, and the sweep refuses to
      // delete anything on that reading — so a wiring test that boots on an empty store
      // would pass while deleting nothing, and pin nothing.
      const dataDir = join(root, 'db');
      const db = createEmbeddedDb(dataDir);
      await migrateToLatest(db);
      const store = new EventStore(db);
      await store.upsertProject({
        id: 'proj-1',
        owner: 'Heey-Global',
        repo: 'Verity',
        containerName: 'dev-heey-global--verity',
        state: 'active',
      });
      await store.createSession({
        sessionId: 's-sweep-live',
        worktree: join(root, 'clones', 'heey-global-verity', '.verity-sessions', 'agent-live'),
        model: 'codex/default',
        projectId: 'proj-1',
      });
      await db.destroy();

      const day = join(root, 'runners', 'proj-1', 'codex-sessions', '2026', '08', '18');
      await mkdir(day, { recursive: true });
      const orphan = join(day, 'rollout-2026-08-18T10-00-00-thread-gone.jsonl');
      const recent = join(day, 'rollout-2026-08-18T11-00-00-thread-fresh.jsonl');
      await writeFile(orphan, '{"payload":{"id":"thread-gone"}}\n', 'utf8');
      await writeFile(recent, '{"payload":{"id":"thread-fresh"}}\n', 'utf8');
      // Only the first is older than the default 24h grace window. The second is a
      // session that may still be binding, and the wiring must be passing that default
      // through for it to survive.
      const old = new Date(Date.now() - 48 * 60 * 60 * 1000);
      await utimes(orphan, old, old);

      server = await buildTestEmbeddedServer({
        dataDir,
        dataVolumeRoot: root,
        transcriptSweep: 'on',
      });

      // Awaited through to the end of the walk, so `recent` surviving means the sweep
      // considered it and spared it — not merely that the walk had yet to reach it.
      const result = await server.transcriptSweepWalk;

      expect(existsSync(orphan)).toBe(false);
      expect(existsSync(recent)).toBe(true);
      expect(result).toMatchObject({
        scanned: 2,
        removed: 1,
        graceKept: 1,
        failed: 0,
        storeReportedNoSession: false,
      });
    } finally {
      await server?.close();
      server = undefined;
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000); // A full embedded DB migration can exceed the shared CI timeout.

  it.each(['project', 'control-missing', 'control-unreachable', 'timeout', 'late-binding'])(
    'deletes backend transcripts with runner layout: %s',
    async (layout) => {
      const controlPlaneRunner = layout.startsWith('control-');
      // The glue between the DELETE route and durable cleanup: which runner runtime
      // to look in (the session's project), and which sandbox path claude encoded into its
      // directory name (the worktree, mapped through `hostCloneRoot`). Both are derived in
      // `embedded.ts` from the session row, so neither the route tests nor the resolver
      // tests can catch a wrong derivation — only a delete against a real layout can.
      const root = mkdtempSync(join(tmpdir(), 'verity-purge-wiring-'));
      let supervisor: Server | undefined;
      let fixtureDb: ReturnType<typeof createEmbeddedDb> | undefined;
      const deletionRequests: unknown[] = [];
      try {
        const dataDir = join(root, 'db');
        const dataVolumeRoot = join(root, 'data');
        const hostCloneRoot = join(root, 'clones');
        const worktree = join(hostCloneRoot, 'heey-global-verity', '.verity-sessions', 'agent-p1');
        mkdirSync(worktree, { recursive: true });

        const db = (fixtureDb = createEmbeddedDb());
        await migrateToLatest(db);
        const store = new EventStore(db);
        await store.upsertProject({
          id: 'p-purge',
          kind: controlPlaneRunner ? 'control_plane' : 'github',
          owner: 'Heey-Global',
          repo: 'Verity',
          containerName: 'dev-heey-global--verity',
          state: 'active',
        });
        await store.createSession({
          sessionId: 's-purge',
          worktree,
          model: 'codex/default',
          projectId: 'p-purge',
        });
        await store.upsertSessionBackendState({
          sessionId: 's-purge',
          backend: 'codex',
          backendSessionId: 'thread-purge',
          contextSeq: 0,
        });

        const runtime = join(
          dataVolumeRoot,
          'runners',
          controlPlaneRunner ? 'verity-control' : 'p-purge',
        );
        if (layout === 'control-unreachable')
          await mkdir(join(dataVolumeRoot, 'runners', 'p-purge'), { recursive: true });
        const day = join(runtime, 'codex-sessions', '2026', '08', '18');
        await mkdir(day, { recursive: true });
        const rollout = join(day, 'rollout-2026-08-18T10-00-00-thread-purge.jsonl');
        const strangerRollout = join(day, 'rollout-2026-08-18T10-00-00-thread-other.jsonl');
        await writeFile(rollout, '{"payload":{"id":"thread-purge"}}\n', 'utf8');
        await writeFile(strangerRollout, '{"payload":{"id":"thread-other"}}\n', 'utf8');

        // `/work/.verity-sessions/agent-p1` is what the sandbox sees, and claude encodes
        // exactly that into its directory name. A delete also resolves the VERITY session
        // id, which is what a cold-started thread writes before any binding row lands.
        const claudeDir = join(runtime, 'claude', 'projects', '-work--verity-sessions-agent-p1');
        await mkdir(join(claudeDir, 's-purge', 'subagents'), { recursive: true });
        const transcript = join(claudeDir, 's-purge.jsonl');
        const subagent = join(claudeDir, 's-purge', 'subagents', 'agent-1.jsonl');
        await writeFile(transcript, '{}\n', 'utf8');
        await writeFile(subagent, '{}\n', 'utf8');

        // Deletion must fence launches through the runner even before a home exists.
        supervisor = createServer((peer) => {
          peer.once('data', (data) => {
            deletionRequests.push(JSON.parse(data.toString('utf8').trim()));
            if (layout === 'timeout' && deletionRequests.length === 1) return;
            peer.end(`${JSON.stringify({ ok: true })}\n`);
          });
        });
        await new Promise<void>((resolve) =>
          supervisor!.listen(join(runtime, 'supervisor.sock'), resolve),
        );
        server = await buildTestEmbeddedServer({
          openDatabase: () => db,
          dataDir,
          dataVolumeRoot,
          hostCloneRoot,
          controlPlaneRunner,
          // The withheld reply must expire within this test, not after the
          // production deadline that a slow Sandbox deletion is allowed.
          ...(layout === 'timeout' ? { sessionHomeDeleteTimeoutMs: 2_000 } : {}),
        });
        const lateRollout = join(day, 'rollout-2026-08-18T10-00-00-thread-late.jsonl');
        if (layout === 'late-binding') {
          await writeFile(lateRollout, '{"payload":{"id":"thread-late"}}\n', 'utf8');
          const originalDelete = EventStore.prototype.deleteSession.bind(store);
          vi.spyOn(EventStore.prototype, 'deleteSession').mockImplementationOnce(async function (
            this: EventStore,
            id: string,
          ) {
            // Simulate an already-admitted backend binding committing after the first outbox snapshot.
            await db
              .updateTable('session_backend_state')
              .set({ backend_session_id: 'thread-late' })
              .where('session_id', '=', id)
              .execute();
            return originalDelete(id);
          });
        }
        const deleteStarted = Date.now();
        const res = await server.app.inject({ method: 'DELETE', url: '/sessions/s-purge' });
        expect(res.statusCode).toBe(200);

        expect(
          (await server.app.inject({ method: 'GET', url: '/sessions/s-purge' })).statusCode,
        ).toBe(404);
        if (layout === 'timeout') {
          expect(Date.now() - deleteStarted).toBeLessThan(5_000);
          // The request must finish while the supervisor is still withholding its reply.
          expect(existsSync(rollout)).toBe(true);
          const cleanupRoot = join(dataVolumeRoot, 'pending-session-cleanup');
          await vi.waitFor(
            async () => {
              const pending = await pendingSessionCleanups(cleanupRoot);
              expect(
                pending.find((entry) => entry.sessionId === 's-purge')?.progress?.['p-purge'],
              ).toMatchObject({ failures: 1, retryAt: expect.any(Number) });
            },
            { timeout: 15_000 },
          );
          // Make the durable retry due instead of waiting a full backoff plus
          // worker tick; another deletion exercises the normal rescan trigger.
          const pending = (await pendingSessionCleanups(cleanupRoot)).find(
            (entry) => entry.sessionId === 's-purge',
          )!;
          pending.progress!['p-purge']!.retryAt = 0;
          await queueSessionCleanup(cleanupRoot, pending);
          await store.createSession({
            sessionId: 's-purge-retry',
            worktree: `${worktree}-retry`,
            model: 'codex/default',
            projectId: 'p-purge',
          });
          await server.app.inject({ method: 'DELETE', url: '/sessions/s-purge-retry' });
        }
        await vi.waitFor(
          () => {
            expect(existsSync(rollout)).toBe(false);
            if (layout === 'late-binding') expect(existsSync(lateRollout)).toBe(false);
            expect(existsSync(transcript)).toBe(false);
            expect(existsSync(subagent)).toBe(false);
          },
          { timeout: 5_000 },
        );
        if (layout === 'timeout') {
          expect(deletionRequests.length).toBeGreaterThanOrEqual(2);
          expect(
            (await server.app.inject({ method: 'GET', url: '/sessions/s-purge' })).statusCode,
          ).toBe(404);
        }
        expect(deletionRequests).toContainEqual(
          expect.objectContaining({ kind: 'delete-session-home', sessionId: 's-purge' }),
        );
        expect(existsSync(rollout)).toBe(false);
        expect(existsSync(transcript)).toBe(false);
        // The subagent tree goes with the session directory it sits in — it is the only
        // copy Verity ever has of that conversation.
        expect(existsSync(subagent)).toBe(false);
        // Scoped to this session's own ids: another session's rollout in the same archive
        // is untouched.
        expect(existsSync(strangerRollout)).toBe(true);
      } finally {
        await server?.close();
        if (!server) await fixtureDb?.destroy();
        server = undefined;
        if (supervisor)
          await new Promise<void>((resolve, reject) =>
            supervisor!.close((error) => (error ? reject(error) : resolve())),
          );
        rmSync(root, { recursive: true, force: true });
      }
    },
    60_000,
  ); // A full embedded DB migration can exceed the shared CI timeout.

  it('uses project-scoped PR status when the global repoDir is disabled', async () => {
    const root = mkdtempSync(join(tmpdir(), 'verity-project-pr-'));
    const dataDir = join(root, 'db');
    const hostCloneRoot = join(root, 'clones');
    const projectRoot = join(hostCloneRoot, 'heey-global-verity');
    const worktree = join(root, 'session-worktree');
    mkdirSync(projectRoot, { recursive: true });
    execFileSync('git', ['init', '-b', 'main'], { cwd: projectRoot });
    execFileSync('git', ['config', 'user.name', 'Verity Test'], { cwd: projectRoot });
    execFileSync('git', ['config', 'user.email', 'verity@example.test'], { cwd: projectRoot });
    writeFileSync(join(projectRoot, 'README.md'), 'test\n');
    execFileSync('git', ['add', 'README.md'], { cwd: projectRoot });
    execFileSync('git', ['commit', '-m', 'test: initialize repository'], { cwd: projectRoot });
    execFileSync(
      'git',
      ['remote', 'add', 'origin', 'https://github.com/Example-Org/Example-Repo.git'],
      {
        cwd: projectRoot,
      },
    );
    execFileSync('git', ['worktree', 'add', '-b', 'fix/project-pr', worktree], {
      cwd: projectRoot,
    });

    const db = createEmbeddedDb(dataDir);
    await migrateToLatest(db);
    const store = new EventStore(db);
    await store.upsertProject({
      id: 'p-verity',
      owner: 'Heey-Global',
      repo: 'Verity',
      containerName: 'dev-heey-global--verity',
      state: 'active',
    });
    await store.createSession({
      sessionId: 's-project-pr',
      worktree,
      model: 'codex/default',
      projectId: 'p-verity',
    });
    const scratchWorktree = join(root, 'scratch-session');
    mkdirSync(scratchWorktree);
    await store.createSession({
      sessionId: 's-scratch',
      worktree: scratchWorktree,
      model: 'codex/default',
    });
    await db.destroy();

    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(
          JSON.stringify([
            {
              number: 730,
              title: 'Project PR status',
              html_url: 'https://github.com/heey-global/verity/pull/730',
              state: 'open',
              updated_at: '2026-07-12T00:00:00Z',
            },
          ]),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    );

    try {
      server = await buildTestEmbeddedServer({
        dataDir,
        repoDir: '',
        hostCloneRoot,
        githubProjectTokenMint: async () => 'test-token',
      });
      const branches = await server.app.inject({
        method: 'GET',
        url: '/sessions/s-project-pr/branches',
      });
      expect(branches.statusCode).toBe(200);
      expect(branches.json()).toMatchObject({
        current: 'fix/project-pr',
        currentPr: 730,
        pullRequest: {
          number: 730,
          title: 'Project PR status',
          phase: 'open',
        },
      });
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining(
          '/repos/heey-global/verity/pulls?head=heey-global%3Afix%2Fproject-pr',
        ),
        expect.objectContaining({ headers: expect.any(Object) }),
      );

      // A worktree remote cannot redirect project-scoped cached observations to another repo.
      expect(fetch).not.toHaveBeenCalledWith(
        expect.stringContaining('Example-Org'),
        expect.anything(),
      );

      const scratchBranches = await server.app.inject({
        method: 'GET',
        url: '/sessions/s-scratch/branches',
      });
      expect(scratchBranches.statusCode).toBe(503);
      expect(scratchBranches.json()).toEqual({ error: 'branch switching is not configured' });
    } finally {
      fetch.mockRestore();
      await server?.close();
      server = undefined;
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000); // Git worktree creation + a full embedded DB migration can exceed the shared CI timeout.

  it('rejects :latest default project images because update status needs pinned targets', async () => {
    await expect(
      buildTestEmbeddedServer({
        defaultProjectImage: 'ghcr.io/heey-global/verity/verity-sandbox:latest',
      }),
    ).rejects.toThrow(/VERITY_DEFAULT_PROJECT_IMAGE must be pinned/);
  });

  it('wires local previews and discovery without configuring Uplink', async () => {
    server = await buildTestEmbeddedServer({
      ...testProjectRelayConfig,
      dockerBaseUrl: 'http://127.0.0.1:1',
      hostCloneRoot: '/tmp/verity-projects',
      resolvePreviewConnectorImage: async () => `example@sha256:${'a'.repeat(64)}`,
    });
    // A disabled manager returns 503 before inspecting a session; this catches
    // accidentally restoring the publicPreviews condition in the composition root.
    expect(
      (
        await server.app.inject({
          method: 'POST',
          url: '/sessions/missing/local-shares',
          payload: { targetPort: 5173 },
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await server.app.inject({
          method: 'GET',
          url: '/sessions/missing/dev-servers',
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await server.app.inject({
          method: 'GET',
          url: '/sessions/missing/public-static-directories',
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (await server.app.inject({ method: 'GET', url: '/preview-capabilities' })).json(),
    ).toEqual({ publicSharing: 'premium-required' });
  });

  it('does not launch runner stack reconciliation when listing projects', async () => {
    const reconcile = vi
      .spyOn(ProvisionerImpl.prototype, 'reconcileRunnerSupervisors')
      .mockResolvedValue();
    try {
      server = await buildTestEmbeddedServer({
        ...testProjectRelayConfig,
        dockerBaseUrl: 'http://127.0.0.1:1',
        hostCloneRoot: '/tmp/verity-projects',
      });
      reconcile.mockClear();
      const response = await server.app.inject({ method: 'GET', url: '/projects' });
      expect(response.statusCode).toBe(200);
      await new Promise((resolve) => setImmediate(resolve));
      expect(reconcile).not.toHaveBeenCalled();
    } finally {
      reconcile.mockRestore();
    }
  });

  it('wires /projects without a static GitHub token so DB-backed Apps can list repos', async () => {
    // The first-project onboarding step uses GET /projects after the GitHub App
    // has been configured through the encrypted DB settings. That deployment has
    // construction must not gate the fleet registry on a token being present at startup.
    server = await buildTestEmbeddedServer({
      ...testProjectRelayConfig,
      dockerBaseUrl: 'http://127.0.0.1:1',
      hostCloneRoot: '/tmp/verity-projects',
    });

    const res = await server.app.inject({ method: 'GET', url: '/projects' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it('returns sealed from /projects when DB-backed GitHub App credentials need unlock', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'verity-projects-sealed-'));
    const dataDir = join(dir, 'data');
    try {
      server = await buildTestEmbeddedServer({
        ...testProjectRelayConfig,
        dataDir,
        dockerBaseUrl: 'http://127.0.0.1:1',
        hostCloneRoot: '/tmp/verity-projects',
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
        payload: {
          githubAppId: '123',
          githubAppInstallationId: '456',
          githubAppPrivateKey: '-----BEGIN KEY-----\nabc\n-----END KEY-----',
        },
      });
      expect(settings.statusCode).toBe(200);
      await server.close();

      server = await buildTestEmbeddedServer({
        ...testProjectRelayConfig,
        dataDir,
        dockerBaseUrl: 'http://127.0.0.1:1',
        hostCloneRoot: '/tmp/verity-projects',
      });
      const res = await server.app.inject({
        method: 'GET',
        url: '/projects',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode).toBe(503);
      expect(res.json()).toEqual({ error: 'secret store is sealed', status: 'sealed' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  /**
   * ADR 0008 D8: an update the operator asked for once must not end at a
   * master-password prompt, so a promoted Server that was handed its
   * predecessor's in-memory key comes up serving secrets — but only if that key
   * is the one this store was encrypted with.
   */
  it('comes up unlocked from a handed-off key, and sealed from a wrong one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'verity-key-handoff-'));
    const dataDir = join(dir, 'data');
    try {
      server = await buildTestEmbeddedServer({ dataDir });
      const init = await server.app.inject({
        method: 'POST',
        url: '/secret/init',
        payload: { password: 'correct horse battery staple', deviceLabel: 'test device' },
      });
      expect(init.statusCode).toBe(200);
      await server.close();

      // What the outgoing Server would have had in memory and sealed to its
      // successor — derived from the password the operator actually set.
      const db = createEmbeddedDb(dataDir);
      const meta = await new EventStore(db).getSecretKeyMeta();
      await db.destroy();
      const handedOver = await deriveKeyFromPassword('correct horse battery staple', meta!.salt);

      server = await buildTestEmbeddedServer({ dataDir, adoptedSecretKeyMaterial: handedOver });
      expect((await server.app.inject({ method: 'GET', url: '/secret/status' })).json()).toEqual({
        status: 'unlocked',
      });
      await server.close();

      // A key from anywhere else must not unlock: writing under it would encrypt
      // secrets the operator's password can never reproduce.
      server = await buildTestEmbeddedServer({
        dataDir,
        adoptedSecretKeyMaterial: await deriveKeyFromPassword('another password', meta!.salt),
      });
      expect((await server.app.inject({ method: 'GET', url: '/secret/status' })).json()).toEqual({
        status: 'sealed',
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
