import { createBrokerRelayServer } from '../../project-relay/src/relay.js';
import { secretAuditEventInputSchema } from '@verity/secret-contracts';
import type { Backend, Conductor } from '@verity/session';
import { InMemoryEventBus } from '@verity/session';
import { EventStore, createSealableSecretCipher } from '@verity/store';
import { createTestDb, truncateAll, type TestDb } from '@verity/store/testing';
import type { FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { buildServer } from './server.js';
import { createRuntimeDiagnostics } from './runtime-diagnostics.js';
import {
  requestArrivedInternally,
  startInternalListener,
  startProjectInternalUnixListener,
} from './internal-listener.js';
import { createMcpGatewayTokens } from './mcp-gateway-tokens.js';
import type { McpGatewayAuditRecord, McpGatewayDeps } from './mcp-gateway.js';
import type { ServerDeps } from './server-deps.js';

export const SANDBOX_USER = '00000000-0000-4000-8000-000000000001';

export const TEST_UID = process.getuid?.() ?? 1000;

export const TEST_GID = process.getgid?.() ?? 1000;

export let ctx: TestDb;

export let projectRoot: string;

/** Registers the shared database lifecycle in the calling test file. */
export function useGatewayRouteDb(): void {
  beforeAll(async () => {
    ctx = await createTestDb();
    projectRoot = mkdtempSync(join(tmpdir(), 'verity-mcp-projects-'));
  });

  afterAll(async () => {
    await ctx.close();
    rmSync(projectRoot, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await truncateAll(ctx.db);
  });
}

interface Harness {
  app: FastifyInstance;
  store: EventStore;
  tokens: ReturnType<typeof createMcpGatewayTokens>;
  records: McpGatewayAuditRecord[];
  invocations: Array<{ sessionId: string; turnId: string; toolName: string; request: unknown }>;
  approvals: Array<{
    sessionId: string;
    callId: string;
    toolName: string;
    allowStandingGrant?: boolean;
  }>;
  /** Turns the handoff tool delivered through the conductor, in the argument shape it used. */
  dispatches: Array<{
    sessionId: string;
    prompt: string;
    turnOpts: unknown;
    dispatchOpts: {
      displayPrompt?: string;
      clientReplyId?: string;
      queueBehindActiveTurn?: boolean;
    };
  }>;
}

export function build(
  options: {
    qaAnalysisRead?: Parameters<typeof buildServer>[0]['qaAnalysisRead'];
    wire?: boolean;
    allow?: boolean;
    trustedCli?: boolean;
    /** Compose the deployment's network-origin gate, so `/internal/*` behaves on the
     *  operator-facing listener the way a real deployment makes it behave. */
    internalGuard?: boolean;
    /** Enforce the operator bearer gate, as any onboarded deployment does. A gateway
     *  bearer is not an operator token, so a route that is not pre-auth allowlisted is
     *  refused before its handler runs. */
    enforceAuth?: boolean;
    /** Advertise the control-plane session tools, as `embedded.ts` does for that project. */
    sessionTools?: boolean;
    projectSpawns?: boolean;
    runtimeDiagnostics?: ReturnType<typeof createRuntimeDiagnostics>;
    dockerTool?: ServerDeps['dockerTool'];
    linkedTools?: boolean;
    planningTools?: boolean;
    vulnerabilityTools?: boolean;
    unlocked?: boolean;
    deferLinkedApproval?: boolean;
    /** The composition's own pre-card refusal, as `embedded.ts` supplies it. */
    authorizeCall?: McpGatewayDeps['authorizeCall'];
    standing?: boolean;
    planningOnApproval?: boolean;
    revisePlanOnApproval?: boolean;
    planningTurn?: boolean;
    /** A returned promise holds the card open until it settles, as a person answering would. */
    onApprovalInput?: (input: { sessionId: string; toolUseId: string }) => void | Promise<unknown>;
    /** Answers the decision route; without it no live prompt is found. */
    decidePermission?: () => Promise<boolean>;
  } = {},
): Harness {
  const cipher = createSealableSecretCipher();
  if (options.projectSpawns || options.unlocked) cipher.unlock('31'.repeat(32));
  const store = new EventStore(ctx.db, cipher);
  const tokens = createMcpGatewayTokens();
  const records: McpGatewayAuditRecord[] = [];
  const invocations: Harness['invocations'] = [];
  const approvals: Harness['approvals'] = [];
  const dispatches: Harness['dispatches'] = [];
  const gateway: Omit<McpGatewayDeps, 'requestApproval'> = {
    authorizationSnapshot: async ({ toolName }) =>
      toolName === 'verity_http_request' || toolName === 'verity_secret_run'
        ? '{"bindings":[{"bindingId":"b","connectionId":"c","dopplerProject":"test-project","dopplerConfig":"test"}]}'
        : undefined,
    ...(options.deferLinkedApproval === true ? { approvalTimeoutMs: 25 } : {}),
    servedTools:
      options.vulnerabilityTools === true
        ? ['verity_vulnerabilities']
        : options.trustedCli === true
          ? ['verity_http_request', 'verity_secret_run']
          : options.linkedTools === true
            ? ['verity_send_session_message', 'verity_list_linked_sessions']
            : options.planningTools === true
              ? [
                  'verity_start_planning',
                  'verity_present_plan',
                  'verity_present_mockups',
                  'verity_complete_mockups',
                  'verity_end_planning',
                  'verity_tasks',
                  'verity_repairs',
                  'verity_qa_analysis',
                  'verity_app_help',
                  'verity_project_inquiry',
                  'verity_http_request',
                ]
              : ['verity_http_request'],
    ...(options.sessionTools === true
      ? {
          extraToolsForProject: () =>
            [
              'verity_diagnostics',
              'verity_docker',
              'verity_list_sessions',
              'verity_session_handoff',
              'verity_session_progress',
              'verity_recent_session_messages',
            ] as const,
        }
      : {}),
    resolveCaller: (input) => Promise.resolve(tokens.resolve(input)),
    ...(options.standing ? { hasStandingAuthorization: async () => true } : {}),
    ...(options.authorizeCall === undefined ? {} : { authorizeCall: options.authorizeCall }),
    invokeTool: ({ sessionId, turnId, toolName, request: toolRequest }) => {
      invocations.push({ sessionId, turnId, toolName, request: toolRequest });
      return Promise.resolve({ status: 200, body: 'ok' });
    },
    recordCall: ({ projectId, kind, ...gateway }) => {
      // Parsed, not just collected. The audit event schema carries invariants no assertion in
      // this file restates — a rejection that must or must not be keyed, must or must not name
      // a tool — and a record violating one would otherwise fail first on a production append,
      // long after the branch that wrote it. This is the same mapping `embedded.ts` performs,
      // so every record any test here provokes is held to the shape that will be persisted.
      secretAuditEventInputSchema.parse({
        projectId,
        kind,
        aliases: [],
        providerBindings: [],
        gateway,
        recordedAt: new Date().toISOString(),
      });
      records.push({ projectId, kind, ...gateway });
      return Promise.resolve();
    },
    // Shaped like a real one — the audit schema requires 64 hex characters, and the parse in
    // `recordCall` above is only worth anything if the fields around the branch under test
    // are the ones production supplies. Derived from the request rather than constant, because
    // the MAC is the only part of the gateway's `invocationId` that varies with what was
    // actually asked for; a constant would let a test claim two different calls key apart when
    // only their JSON-RPC id said so. Unkeyed and so not the real MAC, but a digest over the
    // WHOLE request, which is the property the idempotency test leans on — a stub that hashed
    // a prefix would agree on two calls that differ only in their briefing.
    requestMac: ({ request }) =>
      Promise.resolve({
        requestMac: createHash('sha256').update(JSON.stringify(request)).digest('hex'),
        macKeyId: 'key-1',
      }),
  };
  // Keep the conductor stub limited to the route's permission seams.
  const conductor = {
    isCoveredByBrokeredGrant: async () => false,
    isPlanningTurn: () => options.planningTurn === true,
    requestExternalPermission: (input: {
      sessionId: string;
      toolUseId: string;
      toolName: string;
      allowStandingGrant?: boolean;
      signal?: AbortSignal;
    }) => {
      const held = options.onApprovalInput?.(input);
      approvals.push({
        sessionId: input.sessionId,
        callId: input.toolUseId,
        toolName: input.toolName,
        ...(input.allowStandingGrant === undefined
          ? {}
          : { allowStandingGrant: input.allowStandingGrant }),
      });
      if (
        options.deferLinkedApproval === true &&
        input.toolName === 'verity_send_session_message'
      ) {
        return new Promise<{
          decision: { behavior: 'deny'; message: string };
          decidedBy: 'card';
        }>((resolve) => {
          const deny = () =>
            resolve({
              decision: { behavior: 'deny', message: 'approval timed out' },
              decidedBy: 'card',
            });
          if (input.signal?.aborted) deny();
          else input.signal?.addEventListener('abort', deny, { once: true });
        });
      }
      if (options.revisePlanOnApproval && input.toolName === 'verity_end_planning') {
        return store
          .presentSessionPlan(input.sessionId, 'Revised while awaiting approval')
          .then(() => ({
            decision: { behavior: 'allow' },
            decidedBy: 'card',
          }));
      }
      if (options.planningOnApproval) {
        return store.setSessionPlanning(input.sessionId, 'active').then(() => ({
          decision: { behavior: 'allow' },
          decidedBy: 'card',
        }));
      }
      if (held instanceof Promise)
        return held.then(() => ({ decision: { behavior: 'allow' }, decidedBy: 'card' }));
      // `'card'`, not a free-form word: `decidedBy` is a `PermissionDecisionSource` and
      // reaches the audit record as its `decision`, where the schema admits `card` or `grant`
      // and nothing else. The stub is cast to `Conductor` below, so only the parse in
      // `recordCall` holds this honest.
      return Promise.resolve(
        options.allow === false
          ? { decision: { behavior: 'deny', message: 'no' }, decidedBy: 'card' }
          : { decision: { behavior: 'allow' }, decidedBy: 'card' },
      );
    },
    // `verity_list_sessions` answers through the route's own session summarizer, which reads
    // live permission state, and `verity_session_handoff` delivers through the conductor.
    // Wired only when those tools are advertised, so every other test keeps the
    // absent-surface property above.
    ...(options.sessionTools === true ||
    options.linkedTools === true ||
    options.planningTools === true
      ? {
          pendingPermissions: () => [],
          isBusy: () => false,
          decidePermission: options.decidePermission ?? (async () => false),
          secretApprovalSnapshot: () => undefined,
          // Typed as the real method, so the four-argument call the route makes is checked
          // against `Conductor` at compile time rather than only at run time — the cast
          // below would otherwise let an arity change through silently.
          dispatchTurn: (async (sessionId, prompt, turnOpts, dispatchOpts) => {
            dispatches.push({ sessionId, prompt, turnOpts, dispatchOpts: dispatchOpts ?? {} });
            if (dispatchOpts?.planningRevision !== undefined) {
              return {
                queued: true,
                accepted: await store.enqueuePlanImplementation(
                  { id: crypto.randomUUID(), sessionId, prompt, opts: {} },
                  dispatchOpts.planningRevision,
                ),
              };
            }
            return { queued: true };
          }) satisfies Conductor['dispatchTurn'],
        }
      : {}),
  } as unknown as Conductor;
  const app = buildServer({
    ...(options.qaAnalysisRead ? { qaAnalysisRead: options.qaAnalysisRead } : {}),
    eventStore: store,
    runtimeDiagnostics: options.runtimeDiagnostics,
    dockerTool: options.dockerTool,
    bus: new InMemoryEventBus(),
    conductor,
    secretCipher: cipher,
    ...(options.projectSpawns
      ? {
          dataRoot: join(projectRoot, 'data'),
          projectCloneRoot: join(projectRoot, 'projects'),
          projectBackend: (_project: unknown, selected: Backend) => selected,
          projectWorktrees: () => ({
            add: async () => `/wt/new-handoff-${crypto.randomUUID()}`,
            remove: async () => undefined,
          }),
          listModels: async (): Promise<string[]> => {
            throw new Error('Catalog unavailable');
          },
        }
      : {}),
    ...(options.wire === false ? {} : { mcpGateway: gateway }),
    ...(options.internalGuard === true ? { internalPathGuard: requestArrivedInternally } : {}),
    ...(options.enforceAuth === true
      ? {
          authRegistry: {
            isEnabled: () => true,
            verify: () => false,
            onRevoke: () => () => undefined,
          } as unknown as Parameters<typeof buildServer>[0]['authRegistry'],
        }
      : {}),
  });
  return { app, store, tokens, records, invocations, approvals, dispatches };
}

const relayPorts = new Map<string, number>();

export function postUnix(
  socketPath: string,
  authorization: string | undefined,
  payload: unknown,
  extraHeaders: Record<string, string> = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = request(
      {
        ...(relayPorts.has(socketPath)
          ? { host: '127.0.0.1', port: relayPorts.get(socketPath)! }
          : { socketPath }),
        method: 'POST',
        path: '/internal/mcp',
        headers: {
          ...(authorization !== undefined ? { authorization } : {}),
          ...extraHeaders,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
        );
      },
    );
    req.once('error', reject);
    req.end(body);
  });
}

export function getUnix(
  socketPath: string,
): Promise<{ status: number; allow: string | undefined; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        ...(relayPorts.has(socketPath)
          ? { host: '127.0.0.1', port: relayPorts.get(socketPath)! }
          : { socketPath }),
        method: 'GET',
        path: '/internal/mcp',
        headers: { accept: 'text/event-stream' },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            allow: res.headers.allow,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.once('error', reject);
    req.end();
  });
}

export async function withListener(
  harness: Harness,
  run: (socketPath: string) => Promise<void>,
  throughRelay = true,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'verity-mcp-route-'));
  await harness.app.ready();
  const listener = await startProjectInternalUnixListener(harness.app, {
    socketRoot: dir,
    identity: {
      projectId: 'p1',
      userId: SANDBOX_USER,
      projectDefault: true,
      containerGeneration: 'generation-1',
    },
    ownerUid: TEST_UID,
    relayGid: TEST_GID,
  });
  const relay = createBrokerRelayServer({ socketPath: listener.socketPath });
  await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
  if (throughRelay) relayPorts.set(listener.socketPath, (relay.address() as AddressInfo).port);
  try {
    await run(listener.socketPath);
  } finally {
    relayPorts.delete(listener.socketPath);
    relay.closeAllConnections();
    await new Promise<void>((resolve) => relay.close(() => resolve()));
    await listener.close();
    await harness.app.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export function postTcp(
  port: number,
  path: string,
  authorization: string | undefined,
  payload: unknown,
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = request(
      {
        host: '127.0.0.1',
        port,
        method: 'POST',
        path,
        headers: {
          ...(authorization !== undefined ? { authorization } : {}),
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () =>
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }),
        );
      },
    );
    req.once('error', reject);
    req.end(body);
  });
}

export function getTcp(
  port: number,
  path: string,
): Promise<{ status: number; allow: string | undefined }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, method: 'GET', path, headers: { accept: 'text/event-stream' } },
      (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode ?? 0, allow: res.headers.allow }));
      },
    );
    req.once('error', reject);
    req.end();
  });
}

/** The shared, non-published TCP listener the control-plane Runner actually reaches: it
 *  stamps "internal" and carries no project identity, which is the whole reason the
 *  project-socket route cannot serve it. */
export async function withInternalTcpListener(
  harness: Harness,
  run: (port: number) => Promise<void>,
): Promise<void> {
  await harness.app.ready();
  const listener = await startInternalListener(harness.app, 0, '127.0.0.1');
  try {
    await run(listener.port);
  } finally {
    await listener.close();
    await harness.app.close();
  }
}

/** Adds `u1` as an executing `p1` member with a personal Claude login, so approval turns resolve a usable model. */
export async function addExecutingMemberWithClaude(
  harness: ReturnType<typeof build>,
): Promise<void> {
  await sql`insert into users (id, role, status) values ('u1', 'member', 'active')`.execute(ctx.db);
  await sql`insert into project_memberships (project_id, user_id, can_read, can_execute, can_manage) values ('p1', 'u1', true, true, false)`.execute(
    ctx.db,
  );
  await harness.store.userProviderConnections.set('u1', 'claude', { credential: '{}' });
}
