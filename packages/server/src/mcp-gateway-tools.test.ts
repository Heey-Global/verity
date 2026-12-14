import { createLocalSecretAccess } from './secret-access.js';
import { NO_SECRET_PLACEHOLDERS } from './trusted-cli-placeholders.js';
import { NO_SECRET_DESTINATIONS } from './secret-destination-policy.js';
import { createHash } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TRUSTED_CLI_TOOL_DESCRIPTION } from '@verity/secret-contracts';
import { AGENT_CAPABILITIES } from './mcp-gateway.js';
import { createMcpGatewayToolExecutor } from './mcp-gateway-tools.js';
import { createTrustedCliTool } from './trusted-cli-tool.js';

let dir: string;
const servers: Server[] = [];
const sockets = new Set<Socket>();

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'verity-mcp-cli-integration-'));
});

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  sockets.clear();
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  );
  await rm(dir, { recursive: true, force: true });
});

describe('MCP gateway trusted CLI integration', () => {
  it('consumes the approval and resolves the secret before the live-turn supervisor executes', async () => {
    const runtime = join(dir, 'project-1');
    const socketPath = join(runtime, 'supervisor.sock');
    await mkdir(runtime, { recursive: true });
    let supervisorRequest: Record<string, unknown> | undefined;
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      socket.once('data', (data) => {
        supervisorRequest = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
        socket.end(`${JSON.stringify({ ok: true, exitCode: 0, stdout: 'pod-1\n', stderr: '' })}\n`);
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(socketPath, resolve));

    const order: string[] = [];
    const trustedCli = createTrustedCliTool({
      placeholders: NO_SECRET_PLACEHOLDERS,
      destinations: NO_SECRET_DESTINATIONS,
      getProjectBindings: async () => [
        {
          id: 'default',
          connectionId: 'conn',
          isDefault: true,
          dopplerProject: 'project',
          dopplerConfig: 'prod',
        },
      ],
      consumeApproval: async (input) => {
        order.push('consume');
        expect(input).toEqual({
          projectId: 'project-1',
          sessionId: 'session-1',
          turnId: 'turn-1',
          callId: `doppler-v2:${createHash('sha256').update('invocation-1').digest('hex')}`,
          requestHash: expect.stringMatching(/^[a-f0-9]{64}$/u),
        });
        return true;
      },
      secretAccess: createLocalSecretAccess(async ({ secretName }) => {
        order.push('resolve');
        expect(secretName).toBe('KUBECONFIG_PROD');
        return Buffer.from('kubeconfig-marker');
      }),
    });
    const invoke = createMcpGatewayToolExecutor({
      brokeredHttpTool: vi.fn(async () => ({ status: 200, body: null })),
      trustedCliTool: trustedCli,
      runnerRoot: dir,
    });

    await expect(
      invoke({
        projectId: 'project-1',
        sessionId: 'session-1',
        turnId: 'turn-1',
        callId: 'call-1',
        invocationId: 'invocation-1',
        toolName: 'verity_secret_run',
        request: {
          command: ['/usr/bin/kubectl', 'get', 'pods'],
          secrets: [{ secretAlias: 'KUBECONFIG_PROD', env: 'KUBECONFIG', injection: 'file' }],
        },
      }),
    ).resolves.toEqual({ exitCode: 0, stdout: 'pod-1\n', stderr: '' });

    expect(order).toEqual(['consume', 'resolve']);
    expect(supervisorRequest).toEqual({
      protocolVersion: 1,
      kind: 'run-trusted-cli',
      turnId: 'turn-1',
      correlationId: 'call-1',
      secrets: [
        {
          secretAlias: 'KUBECONFIG_PROD',
          env: 'KUBECONFIG',
          injection: 'file',
          secret: Buffer.from('kubeconfig-marker').toString('base64'),
          encoding: 'base64',
        },
      ],
      command: ['/usr/bin/kubectl', 'get', 'pods'],
    });
  });

  // A placeholder run that loses `egressProxy` on its way to the supervisor starts without
  // the connector and sends the placeholder straight to the provider (ADR 0036).
  it('sends a placeholder run to the supervisor with egressProxy and no value', async () => {
    const runtime = join(dir, 'project-1');
    await mkdir(runtime, { recursive: true });
    let supervisorRequest: Record<string, unknown> | undefined;
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
      socket.once('data', (data) => {
        supervisorRequest = JSON.parse(data.toString('utf8')) as Record<string, unknown>;
        socket.end(`${JSON.stringify({ ok: true, exitCode: 0, stdout: '', stderr: '' })}\n`);
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(join(runtime, 'supervisor.sock'), resolve));
    const placeholder = `verity-ph-${'p'.repeat(43)}`;
    const release = vi.fn(async () => undefined);
    const resolveSecret = vi.fn(async () => Buffer.from('never-released'));
    const invoke = createMcpGatewayToolExecutor({
      brokeredHttpTool: vi.fn(async () => ({ status: 200, body: null })),
      trustedCliTool: createTrustedCliTool({
        placeholders: {
          deliver: async () => ({
            placeholders: new Map([['STRIPE_KEY', placeholder]]),
            delivered: [{ reference: 'STRIPE_KEY', destinations: ['api.stripe.com'] }],
            release,
          }),
        },
        destinations: {
          destinationsOf: async () => new Map([['STRIPE_KEY', ['api.stripe.com']]]),
        },
        getProjectBindings: async () => [
          {
            id: 'default',
            connectionId: 'conn',
            isDefault: true,
            dopplerProject: 'project',
            dopplerConfig: 'prod',
          },
        ],
        consumeApproval: async () => true,
        secretAccess: createLocalSecretAccess(resolveSecret),
      }),
      runnerRoot: dir,
    });

    await invoke({
      projectId: 'project-1',
      sessionId: 'session-1',
      turnId: 'turn-1',
      callId: 'call-1',
      invocationId: 'invocation-1',
      toolName: 'verity_secret_run',
      request: {
        command: ['/usr/bin/curl', 'https://api.stripe.com/v1/charges'],
        secrets: [{ secretAlias: 'STRIPE_KEY', env: 'STRIPE_KEY' }],
      },
    });

    expect(supervisorRequest).toMatchObject({
      kind: 'run-trusted-cli',
      egressProxy: true,
      secrets: [{ secretAlias: 'STRIPE_KEY', env: 'STRIPE_KEY', secret: placeholder }],
    });
    expect(resolveSecret).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });
});

describe('MCP signed trusted CLI run', () => {
  // Dropped here, a signed command would reach the Safe unsigned and every protected
  // secret in it would be refused, with nothing on the Server saying why (ADR 0038).
  it('hands the device-signed statement to the trusted CLI tool', async () => {
    const trustedCliTool = vi.fn(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
    const deviceApproval = { statement: { kind: 'cli' }, signature: 'A' };
    const invoke = createMcpGatewayToolExecutor({
      brokeredHttpTool: vi.fn(),
      trustedCliTool,
      runnerRoot: '/nonexistent',
    });
    await invoke({
      projectId: 'project-1',
      sessionId: 'session-1',
      turnId: 'turn-1',
      callId: 'call-1',
      invocationId: 'invocation-1',
      toolName: 'verity_secret_run',
      request: { command: ['/usr/bin/true'], secrets: [{ secretAlias: 'A', env: 'A' }] },
      deviceApproval: deviceApproval as never,
    });
    expect(trustedCliTool).toHaveBeenCalledWith(
      'project-1',
      'session-1',
      'turn-1',
      expect.objectContaining({ name: 'verity_secret_run', deviceApproval }),
      expect.any(Function),
    );
  });
});

describe('MCP trusted output retrieval', () => {
  it('uses authenticated owner scope without rerunning the command or resolving secrets', async () => {
    const trustedCliTool = vi.fn();
    const read = vi.fn(async () => ({ frames: [], nextCursor: 4, hasMore: false }));
    const invoke = createMcpGatewayToolExecutor({
      brokeredHttpTool: vi.fn(),
      trustedCliTool,
      trustedCliOutput: {
        begin: vi.fn(),
        append: vi.fn(),
        finish: vi.fn(),
        remove: vi.fn(),
        cleanup: vi.fn(),
        read,
        list: vi.fn(),
      },
    });
    await invoke({
      projectId: 'project',
      sessionId: 'session',
      turnId: 'later-turn',
      callId: 'read',
      invocationId: 'read-invocation',
      toolName: 'verity_secret_output',
      request: { invocationId: 'stored-output', cursor: 4 },
    });
    expect(read).toHaveBeenCalledWith(
      { projectId: 'project', sessionId: 'session' },
      'stored-output',
      4,
    );
    expect(trustedCliTool).not.toHaveBeenCalled();
  });

  // A caller whose verity_secret_run wait was cut off never received an invocationId; without
  // an owner-scoped listing the only way back to the run's output would be running it again.
  it("lists the calling session's runs when no invocationId is given", async () => {
    const trustedCliTool = vi.fn();
    const read = vi.fn();
    const listing = { invocations: [{ invocationId: 'run', startedAt: 'now', complete: false }] };
    const list = vi.fn(async () => listing);
    const invoke = createMcpGatewayToolExecutor({
      brokeredHttpTool: vi.fn(),
      trustedCliTool,
      trustedCliOutput: {
        begin: vi.fn(),
        append: vi.fn(),
        finish: vi.fn(),
        remove: vi.fn(),
        cleanup: vi.fn(),
        read,
        list,
      },
    });
    await expect(
      invoke({
        projectId: 'project',
        sessionId: 'session',
        turnId: 'later-turn',
        callId: 'list',
        invocationId: 'list-invocation',
        toolName: 'verity_secret_output',
        request: {},
      }),
    ).resolves.toBe(listing);
    expect(list).toHaveBeenCalledWith({ projectId: 'project', sessionId: 'session' });
    await expect(
      invoke({
        projectId: 'project',
        sessionId: 'session',
        turnId: 'later-turn',
        callId: 'page',
        invocationId: 'page-invocation',
        toolName: 'verity_secret_output',
        request: { cursor: 3 },
      }),
    ).rejects.toThrow('cursor requires invocationId');
    expect(list).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
    expect(trustedCliTool).not.toHaveBeenCalled();
  });
});

// The recovery hint is the only way a cut-off caller learns about the listing. Agents see
// capability names (verity_secret_read_output), not the gateway's internal tool names, so
// the hint must name an advertised capability or the caller re-runs the command instead.
it('names an advertised capability in the secret-run recovery hint', () => {
  const named = TRUSTED_CLI_TOOL_DESCRIPTION.match(/verity_[a-z_]+/gu) ?? [];
  const advertised = new Set(AGENT_CAPABILITIES.map((capability) => capability.name));
  expect(named).toContain('verity_secret_read_output');
  for (const name of named) expect(advertised).toContain(name);
});

describe('MCP gateway Google Slides integration', () => {
  it('passes the authenticated identity and replay key to the Slides executor', async () => {
    const googleSlides = vi.fn(async () => ({ revisionId: 'rev-2' }));
    const invoke = createMcpGatewayToolExecutor({
      brokeredHttpTool: vi.fn(async () => ({ status: 200, body: null })),
      trustedCliTool: vi.fn(),
      googleSlides,
    });
    const request = { action: 'inspect_deck' };
    await expect(
      invoke({
        projectId: 'project-1',
        sessionId: 'session-1',
        turnId: 'turn-1',
        callId: 'call-1',
        invocationId: 'invocation-1',
        toolName: 'verity_google_slides',
        request,
      }),
    ).resolves.toEqual({ revisionId: 'rev-2' });
    expect(googleSlides).toHaveBeenCalledWith({
      projectId: 'project-1',
      sessionId: 'session-1',
      turnId: 'turn-1',
      invocationId: 'invocation-1',
      request,
    });
  });

  it.each([
    ['verity_google_docs', 'googleDocs', { action: 'inspect_document' }],
    ['verity_google_sheets', 'googleSheets', { action: 'inspect_spreadsheet' }],
  ] as const)(
    'dispatches %s with the authenticated identity',
    async (toolName, option, request) => {
      const executor = vi.fn(async () => ({ ok: true }));
      const invoke = createMcpGatewayToolExecutor({
        brokeredHttpTool: vi.fn(async () => ({ status: 200, body: null })),
        trustedCliTool: vi.fn(),
        [option]: executor,
      });

      await expect(
        invoke({
          projectId: 'project-1',
          sessionId: 'session-1',
          turnId: 'turn-1',
          callId: 'call-1',
          invocationId: 'invocation-1',
          toolName,
          request,
        }),
      ).resolves.toEqual({ ok: true });
      expect(executor).toHaveBeenCalledWith({
        projectId: 'project-1',
        sessionId: 'session-1',
        turnId: 'turn-1',
        invocationId: 'invocation-1',
        request,
      });
    },
  );
});

describe('MCP gateway control-plane session tools', () => {
  it('refuses to serve them from this executor, which has no conductor to dispatch through', async () => {
    const invoke = createMcpGatewayToolExecutor({
      brokeredHttpTool: vi.fn(async () => ({ status: 200, body: null })),
      trustedCliTool: vi.fn(),
    });
    for (const toolName of ['verity_list_sessions', 'verity_session_handoff'] as const) {
      await expect(
        invoke({
          projectId: 'verity-control',
          sessionId: 'session-1',
          turnId: 'turn-1',
          callId: 'call-1',
          invocationId: 'invocation-1',
          toolName,
          request: {},
        }),
      ).rejects.toThrow('control-plane session tools are unavailable');
    }
  });
});

it('forwards trusted approval provenance to the Matrix executor without exposing it as tool input', async () => {
  const matrix = vi.fn(async () => ({ state: 'queued' }));
  const invoke = createMcpGatewayToolExecutor({
    matrix,
    brokeredHttpTool: async () => {
      throw new Error('unexpected HTTP');
    },
    trustedCliTool: async () => {
      throw new Error('unexpected CLI');
    },
  });
  const request = { action: 'send', body: 'Exact message' };
  await invoke({
    toolName: 'verity_matrix',
    projectId: 'project',
    sessionId: 'session',
    turnId: 'turn',
    invocationId: 'invocation',
    callId: 'call',
    request,
    approvedByCard: true,
  });
  expect(matrix).toHaveBeenCalledWith({
    projectId: 'project',
    sessionId: 'session',
    turnId: 'turn',
    invocationId: 'invocation',
    request,
    approvedByCard: true,
  });
});

it.each(['verity_http_request', 'verity_secret_run'] as const)(
  'keeps the %s consumption identity stable across transport retries',
  async (toolName) => {
    const brokeredHttpTool = vi.fn<
      Parameters<typeof createMcpGatewayToolExecutor>[0]['brokeredHttpTool']
    >(async () => ({ status: 200, body: null }));
    const trustedCliTool = vi.fn<
      Parameters<typeof createMcpGatewayToolExecutor>[0]['trustedCliTool']
    >(async () => ({ exitCode: 0, stdout: '', stderr: '' }));
    const invoke = createMcpGatewayToolExecutor({
      brokeredHttpTool,
      trustedCliTool,
      runnerRoot: dir,
    });
    const invocationId = 'same-invocation'.repeat(1_000);
    const consumptionId = `doppler-v2:${createHash('sha256').update(invocationId).digest('hex')}`;
    for (const callId of ['first-attempt', 'retry']) {
      await invoke({
        projectId: 'project-1',
        sessionId: 'session-1',
        turnId: 'turn-1',
        invocationId,
        callId,
        toolName,
        request: {},
        approvedByCard: false,
      });
      const executor = toolName === 'verity_http_request' ? brokeredHttpTool : trustedCliTool;
      expect(executor.mock.lastCall?.[3]).toEqual(
        expect.objectContaining({ id: callId, consumptionId }),
      );
    }
  },
);
