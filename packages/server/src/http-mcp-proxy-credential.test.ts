import Fastify from 'fastify';
import { EventEmitter } from 'node:events';
import type { RequestOptions } from 'node:https';
import { PassThrough, Writable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  httpMcpChallengeError,
  registerHttpMcpProxyRoute,
  type HttpMcpProxyConnection,
} from './http-mcp-proxy.js';

const upstream = vi.hoisted(() => ({
  request: vi.fn(),
  sent: [] as RequestOptions[],
}));
vi.mock('node:https', async (original) => ({
  ...(await original<typeof import('node:https')>()),
  request: upstream.request,
}));
vi.mock('./internal-listener.js', () => ({
  internalConnectionGenerationSignal: () => new AbortController().signal,
  internalConnectionIdentity: () => ({ projectId: 'project', containerGeneration: 'generation' }),
}));

/** Answers every upstream request with one fixed response. */
function answer(status: number, headers: Record<string, string>, body: string) {
  upstream.request.mockImplementation(
    (options: RequestOptions, callback: (response: PassThrough) => void) => {
      upstream.sent.push(options);
      const request = Object.assign(new EventEmitter(), {
        setTimeout: vi.fn(),
        destroy: vi.fn(),
        end: () => {
          const response = Object.assign(new PassThrough(), {
            statusCode: status,
            headers,
            setTimeout: vi.fn(),
          });
          callback(response);
          response.end(body);
        },
      });
      return request;
    },
  );
}

const oauthConnection: HttpMcpProxyConnection = {
  id: 'peloton',
  url: 'https://mcp.example.com/',
  authorization: 'Bearer stored-access-token',
};

async function callTool(
  logs: Record<string, unknown>[] = [],
  connection: HttpMcpProxyConnection = oauthConnection,
) {
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      logs.push(JSON.parse(chunk.toString()) as Record<string, unknown>);
      done();
    },
  });
  const app = Fastify({ logger: { level: 'info', stream } });
  registerHttpMcpProxyRoute(app, {
    resolveCaller: async () => ({ sessionId: 'session', turnId: 'turn' }),
    resolveConnection: async () => connection,
  });
  try {
    return await app.inject({
      method: 'POST',
      url: '/internal/mcp-proxy',
      headers: {
        authorization: 'Bearer turn-token',
        'x-verity-mcp-binding': 'peloton',
        'content-type': 'application/json',
        'mcp-session-id': 'protocol-session',
      },
      payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'schedule' } },
    });
  } finally {
    await app.close();
  }
}

beforeEach(() => {
  upstream.request.mockReset();
  upstream.sent = [];
});

describe('HTTP MCP proxy credentials', () => {
  // Servers such as Peloton's answer initialize and tools/list without a token,
  // so a credential dropped on tools/call only shows up on the one tool that needs it.
  it('sends the connection credential upstream on tools/call, never the turn token', async () => {
    answer(200, { 'content-type': 'application/json' }, '{"jsonrpc":"2.0","id":1,"result":{}}');
    const response = await callTool();
    expect(response.statusCode).toBe(200);
    expect(upstream.sent).toHaveLength(1);
    expect(upstream.sent[0]!.headers).toMatchObject({
      authorization: 'Bearer stored-access-token',
      'mcp-session-id': 'protocol-session',
    });
    expect(JSON.stringify(upstream.sent)).not.toContain('turn-token');
  });

  it('logs that no credential was sent for a connection without one', async () => {
    const logs: Record<string, unknown>[] = [];
    answer(200, { 'content-type': 'application/json' }, '{"jsonrpc":"2.0","id":1,"result":{}}');
    await callTool(logs, { id: 'public', url: 'https://mcp.example.com/' });
    expect(upstream.sent[0]!.headers).not.toHaveProperty('authorization');
    expect(logs.find((entry) => entry.stage === 'headers')).toMatchObject({
      authorizationSent: false,
      challengeError: 'absent',
    });
  });

  // A refused token looked exactly like a missing one in the logs; the refusal
  // must say whether a credential went out and which RFC 6750 code came back,
  // without the credential or the server's free-text description.
  it('logs a refused credential without its value and passes the refusal through', async () => {
    const logs: Record<string, unknown>[] = [];
    answer(
      401,
      {
        'content-type': 'application/json',
        'www-authenticate':
          'Bearer, realm="Peloton MCP", error="invalid_token", error_description="Peloton token cache miss"',
      },
      '{"jsonrpc":"2.0","id":1,"error":{"code":-32001,"message":"Authentication required"}}',
    );
    const response = await callTool(logs);
    expect(response.statusCode).toBe(401);
    expect(response.body).toContain('Authentication required');
    const headers = logs.find((entry) => entry.stage === 'headers');
    expect(headers).toMatchObject({
      connectionId: 'peloton',
      rpcMethod: 'tools/call',
      authorizationSent: true,
      upstreamStatus: 401,
      challengeError: 'invalid_token',
    });
    const written = JSON.stringify(logs);
    expect(written).not.toContain('stored-access-token');
    expect(written).not.toContain('token cache miss');
  });
});

describe('httpMcpChallengeError', () => {
  it.each([
    ['Bearer, realm="Peloton MCP", error="invalid_token"', 'invalid_token'],
    ['Bearer error=invalid_token', 'invalid_token'],
    ['Bearer realm="x", error="insufficient_scope", scope="a"', 'insufficient_scope'],
    ['Bearer error="something_new"', 'other'],
    // A refusal whose code is unknown must not read as "no refusal".
    ['Bearer error="invalid-token"', 'other'],
    ['Bearer error=err2', 'other'],
    ['Bearer error=""', 'other'],
    ['Bearer Error="invalid_token"', 'invalid_token'],
    ['Bearer realm="x"', 'absent'],
    ['Basic realm="x", error="invalid_token"', 'absent'],
    // Several challenges in one header or in repeated headers.
    ['Basic realm="x", Bearer realm="y", error="invalid_token"', 'invalid_token'],
    [['Basic realm="x"', 'Bearer error="invalid_token"'], 'invalid_token'],
    ['Bearer realm="y", Basic realm="x", error="invalid_token"', 'absent'],
    ['Basic realm="a, Bearer error=invalid_token"', 'absent'],
    ['Bearer error_description="miss, Peloton token=x", error="invalid_token"', 'invalid_token'],
    [undefined, 'absent'],
  ])('reads %s as %s', (header, expected) => {
    expect(httpMcpChallengeError(header)).toBe(expected);
  });
});
