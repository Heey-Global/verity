import { describe, expect, it, vi } from 'vitest';
import { VERITY_CONTROL_PROJECT_ID } from './server.js';
import {
  build,
  postTcp,
  useGatewayRouteDb,
  withInternalTcpListener,
} from './mcp-gateway-route.test-helper.js';

useGatewayRouteDb();

function call(id: number, args: unknown) {
  return {
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: { name: 'verity_docker', arguments: args },
  };
}

// `verity_docker` replaces the control-plane Runner's Docker socket (ADR 0006 Amendment 2).
// Its only gate is the card, so a wiring change that served it without one would hand the
// agent the daemon reads the socket removal is meant to take away, and stay green otherwise.
describe('verity_docker through the control-plane gateway', () => {
  it('runs only after a card, on the Server side, and is audited', async () => {
    const dockerTool = vi.fn(async () => ({ containers: { items: [], truncated: false } }));
    const harness = build({ sessionTools: true, dockerTool });
    await harness.store.createSession({
      sessionId: 'control-docker',
      worktree: process.cwd(),
      model: 'claude-opus-5',
    });
    const token = harness.tokens.issue({
      projectId: VERITY_CONTROL_PROJECT_ID,
      sessionId: 'control-docker',
      turnId: 'docker-turn',
    });
    await withInternalTcpListener(harness, async (port) => {
      const response = await postTcp(
        port,
        '/internal/control-plane/mcp',
        `Bearer ${token}`,
        call(1, { operation: 'list_containers', all: true }),
      );
      const result = JSON.parse(response.body) as {
        result: { isError?: boolean; content: Array<{ text: string }> };
      };
      expect(result.result.isError).toBeUndefined();
      expect(JSON.parse(result.result.content[0]!.text)).toEqual({
        containers: { items: [], truncated: false },
      });
      expect(dockerTool).toHaveBeenCalledWith({ operation: 'list_containers', all: true });
      expect(harness.approvals).toEqual([
        expect.objectContaining({ toolName: 'verity_docker', allowStandingGrant: false }),
      ]);
      expect(harness.invocations).toEqual([]);
      expect(harness.records).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'gateway_call_served', toolName: 'verity_docker' }),
        ]),
      );
    });
  });

  it.each([
    { operation: 'exec', container: 'runner', command: ['df', '-h'] },
    { operation: 'stop_container', container: 'runner' },
  ])('asks for a card before every change ($operation)', async (request) => {
    const dockerTool = vi.fn(async () => ({ outcome: 'done' }));
    const harness = build({ sessionTools: true, dockerTool });
    await harness.store.createSession({
      sessionId: 'control-change',
      worktree: process.cwd(),
      model: 'claude-opus-5',
    });
    const token = harness.tokens.issue({
      projectId: VERITY_CONTROL_PROJECT_ID,
      sessionId: 'control-change',
      turnId: 'change-turn',
    });
    await withInternalTcpListener(harness, async (port) => {
      await postTcp(port, '/internal/control-plane/mcp', `Bearer ${token}`, call(1, request));
      await postTcp(port, '/internal/control-plane/mcp', `Bearer ${token}`, call(2, request));
      expect(dockerTool).toHaveBeenCalledTimes(2);
      expect(harness.approvals).toEqual([
        expect.objectContaining({ toolName: 'verity_docker', allowStandingGrant: false }),
        expect.objectContaining({ toolName: 'verity_docker', allowStandingGrant: false }),
      ]);
    });
  });

  it('refuses a caller without a Control session before any card', async () => {
    const dockerTool = vi.fn(async () => ({}));
    const harness = build({ sessionTools: true, dockerTool });
    const token = harness.tokens.issue({
      projectId: VERITY_CONTROL_PROJECT_ID,
      sessionId: 'missing-session',
      turnId: 'missing',
    });
    await withInternalTcpListener(harness, async (port) => {
      const refused = await postTcp(
        port,
        '/internal/control-plane/mcp',
        `Bearer ${token}`,
        call(1, { operation: 'list_images' }),
      );
      expect(refused.body).toContain('no longer exists');
      expect(harness.approvals).toEqual([]);
      expect(dockerTool).not.toHaveBeenCalled();
    });
  });
});
