import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type Server } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TranscriptStore } from '@verity/store';
import { createTestDb, truncateAll } from '@verity/store/testing';
import {
  FileTailRunnerClient,
  InMemoryEventBus,
  LoopbackRunnerClient,
  RUNNER_SUPERVISOR_BACKENDS,
  SupervisorRunnerClient,
  SupervisorRunnerRecovery,
  type Backend,
} from '@verity/session';

import {
  buildRunnerConductorWiring,
  runnerAuthorizationProjectId,
  runnerSandboxPath,
  RUNNER_CONTAINER_PROJECT_ROOT,
} from './embedded.js';

describe('buildRunnerConductorWiring (Stage 5c runner cutover)', () => {
  type WiringDeps = Parameters<typeof buildRunnerConductorWiring>[0];
  const backend = { runnerSupervisorBackend: 'codex-acp' } as Backend;
  const claudeAcpBackend = { runnerSupervisorBackend: 'claude-acp' } as Backend;
  const codexAcpBackend = { runnerSupervisorBackend: 'codex-acp' } as Backend;
  const openCodeAcpBackend = { runnerSupervisorBackend: 'opencode-acp' } as Backend;
  // Derived from the closed set, not listed: the fail-closed paths below must hold
  // for every supervised backend, and a hand-written list would keep passing while a
  // newly admitted backend went through them unchecked.
  const acpBackends = RUNNER_SUPERVISOR_BACKENDS.map(
    (runnerSupervisorBackend) => ({ runnerSupervisorBackend }) as Backend,
  );
  const nonSupervisorBackend = {} as Backend;
  const store: WiringDeps['store'] = {
    ingestRunnerFrame: async () => ({ outcome: 'accepted' }),
  };

  let dir: string;
  let testDb: Awaited<ReturnType<typeof createTestDb>>;
  let transcript: TranscriptStore;
  const servers: Server[] = [];

  const baseDeps = (): WiringDeps => ({
    runnerSupervisor: false,
    runnerTransport: false,
    dataVolumeRoot: dir,
    store,
    bus: new InMemoryEventBus(),
    transcript,
    allocateEventFile: () => join(dir, 'events.jsonl'),
    allocateControlSocket: () => join(dir, 'control.sock'),
    getSession: async () => ({ projectId: 'proj-1' }),
    // A correctly composed Server always hands the runner factory the per-turn bearer
    // registry (`createMcpGatewayTokens()` in `createEmbeddedServer`), so the fixture
    // that stands for "composed correctly" carries it too. The test below is the one
    // that omits it, and pins that the omission is refused rather than absorbed.
    mcpGatewayTokens: {
      issue: () => 'test-gateway-bearer',
      release: () => undefined,
      resolve: () => undefined,
    },
  });

  it('maps persisted control-plane worktrees into the dedicated Runner mount', () => {
    expect(
      runnerSandboxPath(
        '/srv/verity/workspaces/verity-control/.verity-sessions/control-session',
        '/srv/verity/workspaces',
      ),
    ).toBe('/work/.verity-sessions/control-session');
    expect(
      runnerSandboxPath('/srv/verity/sessions/control-session', '/srv/verity/workspaces'),
    ).toBe('/srv/verity/sessions/control-session');
    expect(runnerAuthorizationProjectId('persisted-control', 'verity-control')).toBe(
      'persisted-control',
    );
    expect(runnerAuthorizationProjectId(null, 'verity-control')).toBe('verity-control');
  });

  it('canonicalizes current project and already sandbox-visible session worktrees', () => {
    expect(
      runnerSandboxPath(
        '/srv/verity/workspaces/heey-global--verity/.verity-sessions/agent-123',
        '/srv/verity/workspaces',
      ),
    ).toBe('/work/.verity-sessions/agent-123');
    expect(runnerSandboxPath('/work/.verity-sessions/agent-legacy', '/srv/verity/workspaces')).toBe(
      '/work/.verity-sessions/agent-legacy',
    );
  });

  it('leaves a worktree the clone-root mapping does not cover unchanged', () => {
    // Worth pinning because two callers depend on this answer being the SAME answer: the
    // runner maps a session's worktree through this function to launch a turn, and the
    // transcript purge and startup sweep map it again to find the files that turn wrote.
    // If an uncovered worktree came back differently for one of them, the sweep's
    // live-worktree guard would match nothing and start collecting `subagents/` trees
    // that no session can rebuild. There is no second expression to drift — the default
    // container root is shared — so the guarantee is that both get the host path back.
    expect(runnerSandboxPath('/srv/verity/sessions/loose', undefined)).toBe(
      '/srv/verity/sessions/loose',
    );
    expect(runnerSandboxPath('/srv/verity/workspaces', '/srv/verity/workspaces')).toBe(
      '/srv/verity/workspaces',
    );
    expect(RUNNER_CONTAINER_PROJECT_ROOT).toBe('/work');
    expect(
      runnerSandboxPath(
        '/srv/verity/workspaces/proj/.verity-sessions/agent-1',
        '/srv/verity/workspaces',
        RUNNER_CONTAINER_PROJECT_ROOT,
      ),
    ).toBe(
      runnerSandboxPath(
        '/srv/verity/workspaces/proj/.verity-sessions/agent-1',
        '/srv/verity/workspaces',
      ),
    );
  });

  // One migrated database for all tests below, truncated between them. Booting a
  // pglite is a WASM Postgres start plus 77 migrations — the dominant cost of these
  // tests, which otherwise do almost no work: paying it per test took 16.9s, paying
  // it once takes 2.7s (measured, `-t buildRunnerConductorWiring`). These tests only
  // ever reach the database through `transcript`, so truncation leaves them the same
  // empty schema a fresh instance did.
  beforeAll(async () => {
    testDb = await createTestDb();
  });

  afterAll(async () => {
    await testDb.close();
  });

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'verity-runner-wiring-'));
    await truncateAll(testDb.db);
    transcript = new TranscriptStore(testDb.db);
  });

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
    await rm(dir, { recursive: true, force: true });
  });

  it('off-flag builds the in-process loopback and keeps opts.transcript (byte-identical)', () => {
    const wiring = buildRunnerConductorWiring(baseDeps());
    // No runner override, no server-managed transcript, no recovery seam — the
    // Conductor keeps its default loopback and passes opts.transcript exactly as today.
    expect(wiring).toEqual({});
    expect(wiring.runner).toBeUndefined();
    expect(wiring.serverManagedTranscript).toBeUndefined();
    expect(wiring.runnerRecovery).toBeUndefined();
  });

  it('runnerTransport builds a FileTailRunnerClient with no supervisor semantics', async () => {
    const wiring = buildRunnerConductorWiring({ ...baseDeps(), runnerTransport: true });
    expect(wiring.serverManagedTranscript).toBeUndefined();
    expect(wiring.runnerRecovery).toBeUndefined();
    const client = await wiring.runner?.(backend, {
      sessionId: 's',
      projectId: 'proj-1',
      worktree: '/wt',
    });
    expect(client).toBeInstanceOf(FileTailRunnerClient);
  });

  it('on-flag manages the transcript server-side and wires reattach recovery', () => {
    const wiring = buildRunnerConductorWiring({ ...baseDeps(), runnerSupervisor: true });
    // Omit opts.transcript (server owns render+tail) and hand recovery the reattach seam.
    expect(wiring.serverManagedTranscript).toBe(true);
    expect(wiring.runnerRecovery).toBeInstanceOf(SupervisorRunnerRecovery);
  });

  it('on-flag builds a supervisor-backed client only when the project socket exists', async () => {
    const projectId = 'proj-1';
    const runtime = join(dir, 'runners', projectId);
    await mkdir(runtime, { recursive: true });
    const server = createServer((peer) => peer.end(`${JSON.stringify({ ok: true })}\n`));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(join(runtime, 'supervisor.sock'), resolve));

    const wiring = buildRunnerConductorWiring({ ...baseDeps(), runnerSupervisor: true });
    const projectClient = await wiring.runner?.(backend, {
      sessionId: 's',
      projectId,
      worktree: '/wt',
    });
    expect(projectClient).toBeInstanceOf(SupervisorRunnerClient);
    await expect(
      wiring.runner?.(codexAcpBackend, {
        sessionId: 'codex-acp-control',
        projectId: null,
        worktree: '/wt',
      }),
    ).rejects.toThrow('ACP control-plane turns require the dedicated control-plane runner');
  });

  it('routes project-less Claude ACP and Codex through the dedicated control-plane supervisor', async () => {
    const runtime = join(dir, 'runners', 'verity-control');
    await mkdir(runtime, { recursive: true });
    let request: Record<string, unknown> | undefined;
    const server = createServer((peer) => {
      peer.on('data', (data) => {
        const frame = JSON.parse(data.toString('utf8').trim()) as Record<string, unknown>;
        if (frame['kind'] === 'status') {
          peer.end(
            `${JSON.stringify({ ok: true, managedAgentConfig: true, persistentSessionHomes: true })}\n`,
          );
          return;
        }
        request = frame;
        peer.end(`${JSON.stringify({ ok: true, outcome: 'ambiguous' })}\n`);
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(join(runtime, 'supervisor.sock'), resolve));

    const wiring = buildRunnerConductorWiring({
      ...baseDeps(),
      runnerSupervisor: true,
      controlPlaneProjectId: 'verity-control',
    });
    const client = await wiring.runner?.(claudeAcpBackend, {
      sessionId: 'control-session',
      projectId: null,
      worktree: '/srv/verity/sessions/control-session',
    });

    expect(client).toBeInstanceOf(SupervisorRunnerClient);

    const codexAcpClient = await wiring.runner?.(codexAcpBackend, {
      sessionId: 'codex-acp-control-session',
      projectId: null,
      worktree: '/srv/verity/sessions/codex-acp-control-session',
    });
    expect(codexAcpClient).toBeInstanceOf(SupervisorRunnerClient);

    const codexClient = await wiring.runner?.(backend, {
      sessionId: 'codex-control-session',
      projectId: null,
      worktree: '/srv/verity/sessions/codex-control-session',
    });
    expect(codexClient).toBeInstanceOf(SupervisorRunnerClient);

    // OpenCode reaches the same runner as the other two. It used to be refused here,
    // because the dedicated container is deployment-launched rather than
    // provisioner-composed and carried none of OpenCode's runtime: the config mount
    // and `XDG_CONFIG_HOME` now come from both Runner specs (`verity-compose.test.ts`
    // holds them equal) and its egress always rode the Codex leg. The assertion is
    // kept pointing at OpenCode specifically — routing it by the closed ACP set is
    // exactly what a per-backend `if` regressing to the old refusal would undo.
    const openCodeClient = await wiring.runner?.(openCodeAcpBackend, {
      sessionId: 'opencode-control-session',
      projectId: null,
      worktree: '/srv/verity/sessions/opencode-control-session',
    });
    expect(openCodeClient).toBeInstanceOf(SupervisorRunnerClient);

    const turn = codexClient!.startTurn(
      {
        store: {} as never,
        worktree: '/srv/verity/sessions/codex-control-session',
        cwd: '/srv/verity/sessions/codex-control-session',
        prompt: 'deliver the service',
        storeSessionId: 'codex-control-session',
        turnId: 'turn-1',
        startCommandId: 'start-1',
      },
      {},
    );
    await expect(turn.result).rejects.toThrow('invalid start outcome');
    expect(request).toMatchObject({
      backend: 'codex-acp',
    });
  });

  it('maps a persisted control-plane project to the dedicated Claude runtime', async () => {
    const runtime = join(dir, 'runners', 'verity-control');
    await mkdir(runtime, { recursive: true });
    const server = createServer((peer) => peer.end(`${JSON.stringify({ ok: true })}\n`));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(join(runtime, 'supervisor.sock'), resolve));

    const wiring = buildRunnerConductorWiring({
      ...baseDeps(),
      runnerSupervisor: true,
      controlPlaneProjectId: 'verity-control',
      isControlPlaneProject: async (projectId) => projectId === 'persisted-control',
    });
    const client = await wiring.runner?.(claudeAcpBackend, {
      sessionId: 'control-session',
      projectId: 'persisted-control',
      worktree: '/srv/verity/workspaces/verity-control/.verity-sessions/control-session',
    });

    expect(client).toBeInstanceOf(SupervisorRunnerClient);

    // The other shape a control-plane turn takes: a session that HAS a project, whose
    // project is the control plane. It reaches the same dedicated container as a
    // project-less one, so it must be admitted on the same terms — the decision used
    // to be written twice, once per shape, and a backend admitted in only one of them
    // would fail for whichever shape the operator happened to open.
    const openCodeClient = await wiring.runner?.(openCodeAcpBackend, {
      sessionId: 'control-session-opencode',
      projectId: 'persisted-control',
      worktree: '/srv/verity/workspaces/verity-control/.verity-sessions/control-session-opencode',
    });
    expect(openCodeClient).toBeInstanceOf(SupervisorRunnerClient);
  });

  it('fails project-less ACP backends closed without the dedicated runner', async () => {
    const wiring = buildRunnerConductorWiring({ ...baseDeps(), runnerSupervisor: true });

    for (const acpBackend of acpBackends) {
      await expect(
        wiring.runner?.(acpBackend, {
          sessionId: 'control-session',
          projectId: null,
          worktree: '/srv/verity/sessions/control-session',
        }),
      ).rejects.toThrow('dedicated control-plane runner');
    }
  });

  it('reports why an ACP project without a supervisor socket fails closed', async () => {
    const onMissingSupervisorSocket = vi.fn();
    const wiring = buildRunnerConductorWiring({
      ...baseDeps(),
      runnerSupervisor: true,
      onMissingSupervisorSocket,
    });
    await expect(
      wiring.runner?.(backend, {
        sessionId: 's',
        projectId: 'proj-1',
        worktree: '/wt',
      }),
    ).rejects.toThrow('ACP requires a reachable project supervisor');
    expect(onMissingSupervisorSocket).toHaveBeenCalledWith({
      projectId: 'proj-1',
      socketPath: join(dir, 'runners', 'proj-1', 'supervisor.sock'),
      reason: expect.stringContaining('supervisor socket is missing'),
    });
  });

  it('fails ACP backends closed when the project supervisor socket is missing', async () => {
    const onMissingSupervisorSocket = vi.fn();
    const wiring = buildRunnerConductorWiring({
      ...baseDeps(),
      runnerSupervisor: true,
      onMissingSupervisorSocket,
    });

    for (const acpBackend of acpBackends) {
      await expect(
        wiring.runner?.(acpBackend, {
          sessionId: 's-acp',
          projectId: 'proj-1',
          worktree: '/wt',
        }),
      ).rejects.toThrow('ACP requires a reachable project supervisor');
    }
    expect(onMissingSupervisorSocket).toHaveBeenCalledWith({
      projectId: 'proj-1',
      socketPath: join(dir, 'runners', 'proj-1', 'supervisor.sock'),
      reason: expect.stringContaining('supervisor socket is missing'),
    });
  });

  it('tracks a supervised start in flight from startTurn to its end', async () => {
    const { MaintenanceLoad } = await import('./maintenance-load.js');
    const probe = new MaintenanceLoad({ builds: () => false });
    const projectId = 'proj-1';
    const runtime = join(dir, 'runners', projectId);
    await mkdir(runtime, { recursive: true });
    const server = createServer((peer) => peer.end(`${JSON.stringify({ ok: true })}\n`));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(join(runtime, 'supervisor.sock'), resolve));
    const wiring = buildRunnerConductorWiring({ ...baseDeps(), runnerSupervisor: true });
    const pending = wiring.runner?.(backend, { sessionId: 's', projectId, worktree: '/wt' });
    expect(probe.busy()).toBe('start');
    const client = await pending;
    expect(probe.busy()).toBeUndefined();
    // A start that throws at once ends at once.
    expect(() => client!.startTurn({ cwd: '/wt' } as never, {})).toThrow(
      'supervisor transcript persistence requires storeSessionId',
    );
    expect(probe.busy()).toBeUndefined();
    // A start in flight is load until it ends; this supervisor answers nothing usable.
    const turn = client!.startTurn(
      {
        cwd: '/wt',
        worktree: '/wt',
        prompt: 'x',
        turnId: 'turn-1',
        storeSessionId: 'store-1',
        store: { append: async () => undefined },
      } as never,
      {},
    );
    expect(probe.busy()).toBe('start');
    await turn.result.catch(() => undefined);
    expect(probe.busy()).toBeUndefined();
  });

  it('fails closed when the supervisor socket is there but nothing listens', async () => {
    // A retired Sandbox generation leaves its socket inode behind, and the Server
    // cannot remove it — the runtime directory belongs to the Runner runtime GID. The
    // presence of the file therefore proves nothing, and routing a turn at it killed
    // every message in the project with `connect ECONNREFUSED`.
    const projectId = 'proj-1';
    const runtime = join(dir, 'runners', projectId);
    await mkdir(runtime, { recursive: true });
    const socketPath = join(runtime, 'supervisor.sock');
    await writeFile(socketPath, '');
    const onMissingSupervisorSocket = vi.fn();
    const wiring = buildRunnerConductorWiring({
      ...baseDeps(),
      runnerSupervisor: true,
      onMissingSupervisorSocket,
    });

    await expect(
      wiring.runner?.(backend, {
        sessionId: 's',
        projectId,
        worktree: '/wt',
      }),
    ).rejects.toThrow('ACP requires a reachable project supervisor');
    expect(onMissingSupervisorSocket).toHaveBeenCalledWith({
      projectId,
      socketPath,
      reason: expect.stringContaining('not accepting connections'),
    });
  });

  it('fails ACP backends closed when a stale supervisor socket accepts no connections', async () => {
    const projectId = 'proj-1';
    const runtime = join(dir, 'runners', projectId);
    await mkdir(runtime, { recursive: true });
    const socketPath = join(runtime, 'supervisor.sock');
    await writeFile(socketPath, '');
    const wiring = buildRunnerConductorWiring({ ...baseDeps(), runnerSupervisor: true });

    for (const acpBackend of acpBackends) {
      await expect(
        wiring.runner?.(acpBackend, {
          sessionId: 's-acp',
          projectId,
          worktree: '/wt',
        }),
      ).rejects.toThrow('ACP requires a reachable project supervisor');
    }
  });

  it('refuses to start a brokered-tool ACP turn on a Server composed without the bearer registry', async () => {
    // The failure this closes: with no registry the supervisor client mints no bearer,
    // the worker offers no MCP server, and the agent starts with an EMPTY `mcpServers`
    // list — no `verity_http_request`, no control-plane session tools — and nothing
    // anywhere says so. `issue` is typed to return a string, so the only way that
    // happens for an ACP backend is a misassembled Server, which no retry fixes.
    const projectId = 'proj-1';
    const runtime = join(dir, 'runners', projectId);
    await mkdir(runtime, { recursive: true });
    const server = createServer((peer) => peer.end(`${JSON.stringify({ ok: true })}\n`));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(join(runtime, 'supervisor.sock'), resolve));

    const wiring = buildRunnerConductorWiring({
      ...baseDeps(),
      runnerSupervisor: true,
      mcpGatewayTokens: undefined,
    });

    // All three, since ADR 0014 Amendment 4 admitted OpenCode to the gateway. Checked
    // per backend rather than once: the gate names its members by hand, so a Server
    // that forgot one would start exactly that backend's turns tool-less and silent.
    for (const acpBackend of [claudeAcpBackend, codexAcpBackend, openCodeAcpBackend]) {
      await expect(
        wiring.runner?.(acpBackend, { sessionId: 's-acp', projectId, worktree: '/wt' }),
      ).rejects.toThrow('composed without mcpGatewayTokens');
    }

    // This refusal is NEW for OpenCode — a Server missing the registry used to start
    // its turns tool-less — and it reads enough like the stale-container refusal to be
    // taken for one. The refresh runbook therefore lists it among the messages that
    // recreating a container does not fix, and that listing is only useful while it
    // quotes what is actually thrown.
    const runbook = await readFile(
      new URL(
        '../../../docs/runbooks/opencode-brokered-tools-container-refresh.md',
        import.meta.url,
      ),
      'utf8',
    );
    // Read out of the source, not restated here. A copy in this file pairs the page
    // with the test rather than with the throw, so rewording the throw leaves both
    // green and the page quoting a message no Server emits — the one drift this
    // pairing exists to catch.
    const embedded = await readFile(
      new URL('./embedded-runner-wiring.ts', import.meta.url),
      'utf8',
    );
    const thrown =
      /deps\.mcpGatewayTokens === undefined &&[\s\S]*?throw new Error\(\s*'([^']+)'/u.exec(
        embedded,
      )?.[1];
    expect(thrown).toBeDefined();
    expect(runbook.replace(/\n/gu, ' ')).toContain(thrown!);

    // A turn with no session to attribute to has no gateway context to begin with, so
    // the missing registry is not its problem — that is the ephemeral/meta-query case,
    // and it must keep starting. Per backend again, and for the same reason the
    // refusal is: the escape is a hand-written condition beside a hand-written member
    // list, so a Server that admitted OpenCode to one and not the other would refuse
    // every OpenCode meta query on a deployment that composes no registry.
    for (const acpBackend of [claudeAcpBackend, codexAcpBackend, openCodeAcpBackend]) {
      await expect(
        wiring.runner?.(acpBackend, { sessionId: null, projectId, worktree: '/wt' }),
      ).resolves.toBeInstanceOf(SupervisorRunnerClient);
    }

    // The other direction, for the same three. Asserting only the refusal would leave
    // a gate that rejects EVERY ACP turn looking correct here, and `opencode-acp` is
    // the member worth naming: its admission is what this branch changed, so the
    // positive case is the one that proves the seam swung rather than just closed.
    const composed = buildRunnerConductorWiring({ ...baseDeps(), runnerSupervisor: true });
    for (const acpBackend of [claudeAcpBackend, codexAcpBackend, openCodeAcpBackend]) {
      await expect(
        composed.runner?.(acpBackend, { sessionId: 's-acp', projectId, worktree: '/wt' }),
      ).resolves.toBeInstanceOf(SupervisorRunnerClient);
    }
  });

  // The gate above is a membership list written by hand next to the one in
  // `SupervisorRunnerClient.acpBackend`, and the two answer the same question from
  // opposite ends: which backends are handed a per-turn gateway bearer. Every other
  // pairing in this decision fails loudly when it drifts — an unadmitted backend is
  // refused — but this one fails QUIETLY in the direction that matters: a backend
  // admitted in `acpBackend` and forgotten here gets a client composed without the
  // registry, mints nothing, and starts its agent tool-less with no composition error
  // to read. The loop above pins today's three; this pins that the two lists are the
  // same list, so a fourth admitted in one is not silently absent from the other.
  // The same helper runs in packages/session/src/runner-supervisor-client.test.ts,
  // over the other end of the same chain. Keep the two in step.
  it('names the same brokered-tool backends the bearer-minting client does', async () => {
    const members = async (url: URL, gate: RegExp): Promise<string[]> => {
      const source = await readFile(url, 'utf8');
      const region = gate.exec(source)?.[0];
      expect(region).toBeDefined();
      // Every quoted literal in the region, not the ones that look like today's
      // backend ids: an admitted backend named without an `-acp` suffix would be
      // invisible to a narrower pattern on BOTH sides at once, and two lists that
      // cannot see the same member still compare equal.
      return [...(region ?? '').matchAll(/'([^'\n]+)'/gu)].map((match) => match[1]!).sort();
    };

    const here = await members(
      new URL('./embedded-runner-wiring.ts', import.meta.url),
      // Anchored on BOTH conditions of the composition check, because the first alone
      // is not unique to it: an earlier `gatewayToolContext !== undefined` elsewhere in
      // the file would silently re-target this region, and a wrong-but-nonempty match
      // passes the emptiness guard below.
      /gatewayToolContext !== undefined &&\s*deps\.mcpGatewayTokens === undefined &&[\s\S]*?\) \{/u,
    );
    const client = await members(
      new URL('../../session/src/runner-supervisor-client.ts', import.meta.url),
      /this\.acpBackend =[\s\S]*?;/u,
    );

    expect(here).toEqual(client);
    // Not a vacuous pass: an empty match on either side would equal an empty match on
    // the other, and the regexes are the fragile part of this guard.
    expect(here.length).toBeGreaterThanOrEqual(3);
  });

  it('falls back to loopback for backends the native supervisor worker cannot run', async () => {
    const projectId = 'proj-1';
    const runtime = join(dir, 'runners', projectId);
    await mkdir(runtime, { recursive: true });
    const server = createServer((peer) => peer.end(`${JSON.stringify({ ok: true })}\n`));
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(join(runtime, 'supervisor.sock'), resolve));

    const wiring = buildRunnerConductorWiring({ ...baseDeps(), runnerSupervisor: true });
    const run = vi.fn<Backend['run']>(() => new Promise(() => {}));
    const projectClient = await wiring.runner?.(
      { ...nonSupervisorBackend, run },
      {
        sessionId: 's',
        projectId,
        worktree: '/wt',
      },
    );

    expect(projectClient).toBeInstanceOf(LoopbackRunnerClient);
    const { MaintenanceLoad } = await import('./maintenance-load.js');
    const probe = new MaintenanceLoad({ builds: () => false });
    const onSession = vi.fn();
    projectClient!.startTurn({} as never, { onSession });
    expect(probe.busy()).toBe('start');
    await run.mock.calls[0]![0].onSession?.('ready');
    expect(onSession).toHaveBeenCalledWith('ready');
    expect(probe.busy()).toBeUndefined();
  });

  it('degrades to the transport/default posture when dataVolumeRoot is absent', () => {
    // Without a data volume there is no `<dataVolumeRoot>/runners/<projectId>` socket to
    // bind, so the supervisor posture must not build a broken client.
    const wiring = buildRunnerConductorWiring({
      ...baseDeps(),
      runnerSupervisor: true,
      dataVolumeRoot: undefined,
    });
    expect(wiring.serverManagedTranscript).toBeUndefined();
    expect(wiring.runnerRecovery).toBeUndefined();
    expect(wiring.runner).toBeUndefined();
  });

  it('binds the project turn to its supervisor socket and accepts the real prod option set', async () => {
    const projectId = 'proj-1';
    const cloneRoot = join(dir, 'workspaces');
    const worktree = join(cloneRoot, 'heey-global-verity', '.verity-sessions', 'agent-x');
    const cwd = join(worktree, 'packages', 'server');
    await mkdir(cwd, { recursive: true });
    const socket = join(dir, 'runners', projectId, 'supervisor.sock');
    await mkdir(join(dir, 'runners', projectId), { recursive: true });
    let request: Record<string, unknown> | undefined;
    const server = createServer((peer) => {
      peer.once('data', (data) => {
        const frame = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
        if (frame['kind'] === 'status') {
          peer.end(
            `${JSON.stringify({ ok: true, managedAgentConfig: true, persistentSessionHomes: true })}\n`,
          );
          return;
        }
        request = frame;
        // A benign non-launching outcome: the client rejects AFTER the guard passes and
        // the request reaches this project socket, so reaching here proves both.
        peer.end(`${JSON.stringify({ ok: true, outcome: 'ambiguous' })}\n`);
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(socket, resolve));

    const wiring = buildRunnerConductorWiring({
      ...baseDeps(),
      runnerSupervisor: true,
      hostCloneRoot: cloneRoot,
    });
    const client = await wiring.runner?.(claudeAcpBackend, {
      sessionId: 'session-1',
      projectId,
      worktree,
    });
    // The exact option set the Conductor builds for a fresh prod turn on the flag path:
    // durable identity + steer/permission/attachments, and — crucially — NONE of the
    // guard's fail-closed fields (command/extraArgs/spawner/claudeHome/env/onSteer/
    // onPermissionRequest) and NO opts.transcript (serverManagedTranscript omits it).
    const turn = client!.startTurn(
      {
        store: {} as never,
        worktree,
        cwd,
        prompt: 'hello',
        appendSystemPrompt: 'policy',
        storeSessionId: 'session-1',
        turnId: 'turn-1',
        startCommandId: 'start-1',
        steerable: true,
        permissionControl: true,
        attachments: [{ kind: 'image', mediaType: 'image/png', data: 'aGk=' }],
      },
      {},
    );
    // The guard did NOT fail closed (that throws 'turn options are not yet supported');
    // the request reached the project socket and the client rejects only on the outcome.
    await expect(turn.result).rejects.toThrow('invalid start outcome');
    expect(request).toMatchObject({
      kind: 'start-turn',
      turnId: 'turn-1',
      startCommandId: 'start-1',
      sessionId: 'session-1',
      backend: 'claude-acp',
      worktree: '/work/.verity-sessions/agent-x',
      cwd: '/work/.verity-sessions/agent-x/packages/server',
      prompt: 'hello',
      steerable: true,
      permissionControl: true,
      attachments: [
        {
          kind: 'image',
          mediaType: 'image/png',
          filePath: expect.stringContaining(
            '/work/.verity-sessions/agent-x/packages/server/.verity-sessions/attachments/turn-turn-1/',
          ),
          byteSize: 2,
          sha256: expect.any(String),
        },
      ],
    });
    const references = request?.attachments as { filePath: string }[];
    const stagedPath = references[0]!.filePath.replace(
      '/work',
      join(cloneRoot, 'heey-global-verity'),
    );
    expect(await readFile(stagedPath, 'utf8')).toBe('hi');
  });
});
