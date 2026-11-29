import Fastify, { type FastifyInstance } from 'fastify';
import { Writable } from 'node:stream';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, expect, it, vi } from 'vitest';

import { registerMcpGatewayRoutes } from './mcp-gateway-route.js';
import type { McpGateway } from './mcp-gateway.js';
import { noteGatewayFailure } from './mcp-gateway-failure.js';

vi.mock('./internal-listener.js', () => ({
  internalConnectionIdentity: (request: { url: string }) =>
    request.url === '/internal/mcp' ? { projectId: 'p1', containerGeneration: 'g1' } : undefined,
  internalConnectionGenerationSignal: () => undefined,
  requestArrivedInternally: () => true,
}));

type Handle = McpGateway['handle'];
const STREAM_AFTER_MS = 40;
/** Stands in for the client's 60 s first-byte deadline, scaled to the test. */
const FIRST_BYTE_DEADLINE_MS = 400;

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function serve(handle: Handle, logLines?: Record<string, unknown>[]): Promise<string> {
  app = Fastify(
    logLines === undefined
      ? {}
      : {
          logger: {
            level: 'info',
            stream: new Writable({
              write(chunk: Buffer, _encoding, done) {
                for (const line of chunk.toString().split('\n').filter(Boolean))
                  logLines.push(JSON.parse(line) as Record<string, unknown>);
                done();
              },
            }),
          },
        },
  );
  registerMcpGatewayRoutes(app, {
    controlProjectId: 'control',
    gateway: { handle },
    streamTiming: { streamAfterMs: STREAM_AFTER_MS, heartbeatMs: 30 },
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  return `http://127.0.0.1:${String((app.server.address() as AddressInfo).port)}`;
}

/** A fetch that, like Claude Code's MCP transport, aborts a POST whose headers are late. */
const firstByteBoundFetch: typeof fetch = async (input, init) => {
  const deadline = AbortSignal.timeout(FIRST_BYTE_DEADLINE_MS);
  const controller = new AbortController();
  const abort = (): void => controller.abort(deadline.reason);
  deadline.addEventListener('abort', abort, { once: true });
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    deadline.removeEventListener('abort', abort);
  }
};

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const toolCall = { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'verity_x' } };
const answer = (id: number | string, text: string) => ({
  status: 200,
  body: { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } },
});

function post(base: string, accept: string, body: unknown = toolCall): Promise<Response> {
  return fetch(`${base}/internal/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept },
    body: JSON.stringify(body),
  });
}

it.each(['/internal/mcp', '/internal/control-plane/mcp'])(
  'answers a card decided after the client first-byte deadline on %s',
  async (path) => {
    const base = await serve(async ({ body }) => {
      const call = body as { method: string; id: number };
      if (call.method === 'initialize')
        return {
          status: 200,
          body: {
            jsonrpc: '2.0',
            id: call.id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'verity', version: '0' },
            },
          },
        };
      if (call.method !== 'tools/call') return { status: 202 };
      // The operator decides well after the client would have given up on the headers.
      await new Promise((resolve) => setTimeout(resolve, FIRST_BYTE_DEADLINE_MS * 2));
      return answer(call.id, 'published');
    });
    const client = new Client({ name: 'agent', version: '0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${base}${path}`), { fetch: firstByteBoundFetch }),
    );
    const progress: number[] = [];
    try {
      const result = await client.callTool({ name: 'verity_x', arguments: {} }, undefined, {
        timeout: 10_000,
        onprogress: ({ progress: value }) => progress.push(value),
      });
      expect(result.content).toEqual([{ type: 'text', text: 'published' }]);
      // Progress keeps a client's own tool idle timer from firing during a long wait.
      expect(progress.length).toBeGreaterThan(0);
      expect(progress).toEqual([...progress].sort((a, b) => a - b));
    } finally {
      await client.close();
    }
  },
);

it('keeps a quick answer as plain JSON with its own status', async () => {
  const base = await serve(async () => ({ status: 401, body: { error: 'unauthorized' } }));
  const response = await post(base, 'application/json, text/event-stream');
  expect(response.status).toBe(401);
  expect(response.headers.get('content-type')).toMatch(/^application\/json/);
  expect(await response.json()).toEqual({ error: 'unauthorized' });
});

it('does not stream to a caller that cannot read an event stream', async () => {
  const base = await serve(async () => {
    await new Promise((resolve) => setTimeout(resolve, STREAM_AFTER_MS * 3));
    return answer(9, 'done');
  });
  const response = await post(base, 'application/json');
  expect(response.headers.get('content-type')).toMatch(/^application\/json/);
  expect(await response.json()).toEqual(answer(9, 'done').body);
});

it('sends the headers while the call is still pending and the answer when it ends', async () => {
  const decision = deferred<void>();
  const base = await serve(async () => {
    await decision.promise;
    return answer(9, 'done');
  });
  const response = await post(base, 'application/json, text/event-stream');
  // Headers arrived although the gateway has not answered yet.
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('text/event-stream');
  decision.resolve();
  const text = await response.text();
  expect(text.startsWith(': waiting')).toBe(true);
  expect(text.endsWith(`event: message\ndata: ${JSON.stringify(answer(9, 'done').body)}\n\n`)).toBe(
    true,
  );
});

it('carries a late HTTP refusal as a JSON-RPC error once the stream is committed', async () => {
  const base = await serve(async () => {
    await new Promise((resolve) => setTimeout(resolve, STREAM_AFTER_MS * 3));
    return { status: 401, body: { error: 'unauthorized' } };
  });
  const text = await (await post(base, 'text/event-stream, application/json')).text();
  const data = text.split('\n').find((line) => line.startsWith('data: '));
  expect(JSON.parse(data!.slice('data: '.length))).toEqual({
    jsonrpc: '2.0',
    id: 9,
    error: { code: -32001, message: 'Request refused (HTTP 401: unauthorized).' },
  });
});

it('answers a thrown call with an internal error instead of a cut stream', async () => {
  const base = await serve(async () => {
    await new Promise((resolve) => setTimeout(resolve, STREAM_AFTER_MS * 3));
    throw new Error('boom');
  });
  const text = await (await post(base, 'text/event-stream')).text();
  expect(text).toContain('"error":{"code":-32603,"message":"Internal error"}');
});

// A streamed call must still withdraw its card when the agent goes away, or a late
// approval would run a call whose result nobody can receive.
it('still cancels the held call when the caller leaves a committed stream', async () => {
  const cancelled = deferred<void>();
  const base = await serve(async ({ signal }) => {
    await new Promise<void>((resolve) =>
      signal!.addEventListener('abort', () => resolve(), { once: true }),
    );
    cancelled.resolve();
    return answer(9, 'never delivered');
  });
  const controller = new AbortController();
  const response = await fetch(`${base}/internal/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: JSON.stringify(toolCall),
    signal: controller.signal,
  });
  expect(response.headers.get('content-type')).toBe('text/event-stream');
  controller.abort();
  await expect(cancelled.promise).resolves.toBeUndefined();
});

// The note rides on the response object; a wrapper between the gateway and the call log
// that rebuilt the response would drop it and leave the log naming no cause again.
it('logs the failure noted by the gateway through the real route', async () => {
  const lines: Record<string, unknown>[] = [];
  const base = await serve(
    async () =>
      noteGatewayFailure(
        { status: 200, body: { jsonrpc: '2.0', id: 9, result: { isError: true, content: [] } } },
        { rejection: 'denied' },
      ),
    lines,
  );
  await (await post(base, 'application/json')).text();
  await vi.waitFor(() =>
    expect(lines.find((line) => line.msg === 'mcp gateway tool call finished')).toMatchObject({
      outcome: 'error',
      failure: { rejection: 'denied' },
    }),
  );
});
