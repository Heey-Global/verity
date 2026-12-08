import { McpOAuthAuthorizationRequired } from './http-mcp-oauth-errors.js';
import { transformMcpResponse } from './mcp-apps-stream.js';
import { lookup as dnsLookup } from 'node:dns';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { IncomingMessage } from 'node:http';
import ipaddr from 'ipaddr.js';

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

import { bearerToken } from './auth.js';
import {
  internalConnectionIdentity,
  internalConnectionGenerationSignal,
} from './internal-listener.js';
import type { McpGatewayCaller } from './mcp-gateway-tokens.js';
import {
  assertProjectTransportAuthority,
  projectTransportSignal,
  withProjectTransportAuthority,
} from './project-transport-authority.js';

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_STREAM_BYTES = 16 * 1024 * 1024;
const MAX_EVENT_STREAM_BYTES = 256 * 1024 * 1024;
const MAX_EVENT_STREAM_LIFETIME_MS = 8 * 60 * 60_000;
const EVENT_STREAM_IDLE_TIMEOUT_MS = 5 * 60_000;
const MCP_TIMEOUT_MS = 60_000;
const BINDING_HEADER = 'x-verity-mcp-binding';
const RESPONSE_HEADERS = ['content-type', 'mcp-session-id'] as const;
const CHALLENGE_ERRORS = ['invalid_token', 'insufficient_scope', 'invalid_request'] as const;
export type HttpMcpChallengeError = (typeof CHALLENGE_ERRORS)[number] | 'other' | 'absent';

/**
 * The RFC 6750 error code of a Bearer challenge, reduced to the known codes so
 * it can be logged: the description and other parameters are upstream text.
 */
export function httpMcpChallengeError(
  header: string | string[] | undefined,
): HttpMcpChallengeError {
  const joined = Array.isArray(header) ? header.join(', ') : header;
  if (joined === undefined) return 'absent';
  // Quoted parameter values may contain commas, "=" and scheme names of their own.
  const value = joined.replace(/"(?:[^"\\]|\\.)*"/gu, (quoted) =>
    /^"[A-Za-z_]+"$/u.test(quoted) ? quoted : '""',
  );
  const start = value.search(/(?:^|,)\s*Bearer(?![\w.~+/-])/iu);
  if (start < 0) return 'absent';
  // A header may list several challenges; read only the Bearer one, which ends
  // where the next scheme starts ("…, Basic realm=…").
  const rest = value.slice(start).replace(/^,/u, '');
  const next = rest.search(/,\s*[A-Za-z][\w.~+/-]*\s+[A-Za-z][\w-]*\s*=/u);
  const bearer = next < 0 ? rest : rest.slice(0, next);
  const code = /(?:^|[\s,])error\s*=\s*"?([A-Za-z_]+)"?/u.exec(bearer)?.[1];
  if (code === undefined) return 'absent';
  return (CHALLENGE_ERRORS as readonly string[]).includes(code)
    ? (code as HttpMcpChallengeError)
    : 'other';
}

class McpUpstreamFailure extends Error {
  constructor(
    readonly stage: 'connect' | 'headers' | 'response',
    readonly reason: 'timeout' | 'transport' | 'protocol',
  ) {
    super('MCP upstream request failed');
  }
}

export interface HttpMcpProxyConnection {
  id: string;
  url: string;
  /** Server-resolved short-lived authorization. Never persisted in a project binding. */
  authorization?: string;
}

export interface HttpMcpProxyDeps {
  intercept?: (input: {
    projectId: string;
    caller: McpGatewayCaller;
    connection: HttpMcpProxyConnection;
    body: unknown;
    protocolSessionId?: string;
    protocolVersion?: string;
  }) => Promise<{ body: unknown; transform: (message: unknown) => Promise<unknown> }>;
  resolveCaller(input: { projectId: string; token: string }): Promise<McpGatewayCaller | undefined>;
  /** The connection as the calling turn may use it; undefined when the turn's
   *  user may not (another person's credentialed connection) or it is unbound. */
  resolveConnection(input: {
    projectId: string;
    connectionId: string;
    /** Whose connection rights apply: the turn calling through the proxy, or the
     *  authenticated person driving an MCP app from the app. */
    principal:
      | { readonly caller: Pick<McpGatewayCaller, 'sessionId' | 'turnId'> }
      | { readonly userId: string | undefined };
  }): Promise<HttpMcpProxyConnection | undefined>;
  /** The upstream refused the credential the proxy attached (HTTP 401 with
   *  `invalid_token`). Lets the connection stop reporting itself as authorized. */
  onAuthorizationRejected?: (connection: HttpMcpProxyConnection) => Promise<void>;
}

export function isForbiddenHttpMcpAddress(address: string): boolean {
  try {
    const parsed = ipaddr.parse(address);
    const normalized =
      parsed.kind() === 'ipv6' && (parsed as ipaddr.IPv6).isIPv4MappedAddress()
        ? (parsed as ipaddr.IPv6).toIPv4Address()
        : parsed;
    return normalized.range() !== 'unicast';
  } catch {
    return true;
  }
}

/**
 * Address ranges a user-configured MCP server may live in besides the public
 * internet: private networks and the Tailscale tailnet (100.64.0.0/10 and
 * fd7a:115c:a1e0::/48, which `uniqueLocal` covers). Loopback, link-local (and
 * with it most cloud metadata), translation and tunnel prefixes stay refused,
 * since they reach the Verity host itself or hide another address behind a
 * public one. Sandbox egress keeps the stricter {@link isForbiddenHttpMcpAddress}.
 *
 * Internal ranges can still contain the Docker gateway or the host's own LAN
 * address; HTTPS with certificate verification is what keeps those out.
 */
const MCP_UPSTREAM_RANGES = new Set(['unicast', 'private', 'carrierGradeNat', 'uniqueLocal']);
const INTERNAL_RANGES = new Set(['private', 'carrierGradeNat', 'uniqueLocal']);

/** Host services inside otherwise allowed ranges. */
const REFUSED_ADDRESSES = new Map([
  ['100.100.100.100', 'tailscaleService'],
  ['fd7a:115c:a1e0::53', 'tailscaleService'],
  ['100.100.100.200', 'cloudMetadata'],
  ['fd00:ec2::254', 'cloudMetadata'],
]);

function normalizedAddress(address: string): ipaddr.IPv4 | ipaddr.IPv6 {
  const parsed = ipaddr.parse(address);
  return parsed.kind() === 'ipv6' && (parsed as ipaddr.IPv6).isIPv4MappedAddress()
    ? (parsed as ipaddr.IPv6).toIPv4Address()
    : parsed;
}

/** The range name of a refused MCP upstream address, or undefined when it is allowed. */
export function refusedMcpUpstreamRange(address: string): string | undefined {
  let normalized: ipaddr.IPv4 | ipaddr.IPv6;
  try {
    normalized = normalizedAddress(address);
  } catch {
    return 'invalid';
  }
  const service = REFUSED_ADDRESSES.get(normalized.toString());
  if (service !== undefined) return service;
  const range = normalized.range();
  // IPv4-compatible IPv6 (::a.b.c.d) is deprecated and may reach the IPv4 address.
  if (
    range === 'unicast' &&
    normalized.kind() === 'ipv6' &&
    (normalized as ipaddr.IPv6).parts.slice(0, 6).every((part) => part === 0)
  )
    return 'ipv4Compatible';
  return MCP_UPSTREAM_RANGES.has(range) ? undefined : range;
}

export function isRefusedMcpUpstreamAddress(address: string): boolean {
  return refusedMcpUpstreamRange(address) !== undefined;
}

/** A private or tailnet address: allowed, but only where an internal MCP server was chosen. */
export function isInternalMcpUpstreamAddress(address: string): boolean {
  try {
    return INTERNAL_RANGES.has(normalizedAddress(address).range());
  } catch {
    return false;
  }
}

export function parseHttpMcpUpstream(value: string): URL {
  const url = new URL(value);
  const literal = url.hostname.replace(/^\[(.*)\]$/u, '$1');
  const validHost =
    isIP(literal) !== 0
      ? !isRefusedMcpUpstreamAddress(literal)
      : url.hostname.length <= 253 &&
        /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/iu.test(
          url.hostname,
        );
  if (
    url.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    url.hash !== '' ||
    !validHost
  ) {
    throw new Error('invalid HTTP MCP upstream');
  }
  return url;
}

export function isHttpMcpEventStream(contentType: string | undefined): boolean {
  return contentType?.split(';', 1)[0]?.trim().toLowerCase() === 'text/event-stream';
}

export async function forwardHttpMcp(
  connection: HttpMcpProxyConnection,
  method: 'POST' | 'GET' | 'DELETE',
  body: Buffer | undefined,
  headers: {
    accept?: string;
    contentType?: string;
    protocolVersion?: string;
    sessionId?: string;
    lastEventId?: string;
  },
  signal?: AbortSignal,
  onTransport?: (stage: 'socket' | 'connected' | 'request-written') => void,
): Promise<{
  status: number;
  headers: Record<string, string>;
  body: IncomingMessage;
  eventStream: boolean;
  challengeError: HttpMcpChallengeError;
}> {
  await assertProjectTransportAuthority();
  signal = projectTransportSignal(signal ?? new AbortController().signal);
  signal.throwIfAborted();
  const url = parseHttpMcpUpstream(connection.url);
  const upstreamHost = url.hostname.replace(/^\[(.*)\]$/u, '$1');
  return new Promise((resolve, reject) => {
    let connected = false;
    const request = httpsRequest(
      {
        protocol: 'https:',
        // URL keeps IPv6 literals bracketed and drops a default port; Node needs
        // the bare address and the explicit port of a self-hosted server.
        hostname: upstreamHost,
        port: url.port === '' ? 443 : Number(url.port),
        method,
        path: `${url.pathname}${url.search}`,
        // SNI carries host names only (RFC 6066); an IP literal sends none.
        ...(isIP(upstreamHost) === 0 ? { servername: upstreamHost } : {}),
        agent: false,
        ...(signal === undefined ? {} : { signal }),
        headers: {
          accept: headers.accept ?? 'application/json, text/event-stream',
          ...(body === undefined
            ? {}
            : {
                'content-type': headers.contentType ?? 'application/json',
                'content-length': String(body.byteLength),
              }),
          ...(headers.protocolVersion === undefined
            ? {}
            : { 'mcp-protocol-version': headers.protocolVersion }),
          ...(headers.sessionId === undefined ? {} : { 'mcp-session-id': headers.sessionId }),
          ...(headers.lastEventId === undefined ? {} : { 'last-event-id': headers.lastEventId }),
          ...(connection.authorization === undefined
            ? {}
            : { authorization: connection.authorization }),
        },
        lookup: (hostname, options, callback) => {
          dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
            if (
              error !== null ||
              addresses.length === 0 ||
              addresses.some((a) => isRefusedMcpUpstreamAddress(a.address))
            ) {
              callback(new Error('HTTP MCP upstream resolution rejected'), []);
              return;
            }
            if (typeof options === 'object' && options.all) {
              callback(null, addresses);
              return;
            }
            const first = addresses[0]!;
            callback(null, first.address, first.family);
          });
        },
      },
      (response) => {
        request.setTimeout(0);
        const abortResponse = () => response.destroy(new Error('Project generation retired'));
        signal?.addEventListener('abort', abortResponse, { once: true });
        response.once('close', () => signal?.removeEventListener('abort', abortResponse));
        if (signal?.aborted) abortResponse();
        const safeHeaders: Record<string, string> = {};
        for (const name of RESPONSE_HEADERS) {
          const value = response.headers[name];
          if (typeof value === 'string') safeHeaders[name] = value;
        }
        const eventStream = isHttpMcpEventStream(response.headers['content-type']);
        response.setTimeout(eventStream ? EVENT_STREAM_IDLE_TIMEOUT_MS : MCP_TIMEOUT_MS, () =>
          response.destroy(new McpUpstreamFailure('response', 'timeout')),
        );
        resolve({
          status: response.statusCode ?? 502,
          headers: safeHeaders,
          body: response,
          eventStream,
          challengeError: httpMcpChallengeError(response.headers['www-authenticate']),
        });
      },
    );
    // finish confirms the local write, not receipt by the upstream application.
    request.once('finish', () => onTransport?.('request-written'));
    request.on('socket', (socket) => {
      onTransport?.('socket');
      socket.once('secureConnect', () => {
        connected = true;
        onTransport?.('connected');
      });
    });
    request.setTimeout(MCP_TIMEOUT_MS, () =>
      request.destroy(new McpUpstreamFailure(connected ? 'headers' : 'connect', 'timeout')),
    );
    request.on('error', (error: Error) =>
      reject(
        error instanceof McpUpstreamFailure
          ? error
          : new McpUpstreamFailure(connected ? 'headers' : 'connect', 'transport'),
      ),
    );
    request.end(body);
  });
}

export function registerHttpMcpProxyRoute(app: FastifyInstance, deps: HttpMcpProxyDeps): void {
  const handle = async (
    method: 'POST' | 'GET' | 'DELETE',
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<unknown> => {
    const identity = internalConnectionIdentity(request);
    const generationSignal = internalConnectionGenerationSignal(request);
    const token = bearerToken(request.headers.authorization);
    const connectionId = request.headers[BINDING_HEADER];
    if (
      generationSignal === undefined ||
      generationSignal.aborted ||
      identity === undefined ||
      token === undefined ||
      typeof connectionId !== 'string' ||
      connectionId.length > 128
    ) {
      reply.code(401);
      return { error: 'unauthorized' };
    }
    const caller = await deps.resolveCaller({ projectId: identity.projectId, token });
    const connection =
      generationSignal?.aborted || caller === undefined
        ? undefined
        : await deps.resolveConnection({
            projectId: identity.projectId,
            connectionId,
            principal: { caller },
          });
    if (generationSignal?.aborted || caller === undefined || connection === undefined) {
      reply.code(401);
      return { error: 'unauthorized' };
    }
    return withProjectTransportAuthority(
      {
        ...identity,
        signal: generationSignal,
        authorize: async () => {
          const activeCaller = await deps.resolveCaller({ projectId: identity.projectId, token });
          const activeConnection =
            activeCaller === undefined
              ? undefined
              : await deps.resolveConnection({
                  projectId: identity.projectId,
                  connectionId,
                  principal: { caller: activeCaller },
                });
          if (
            activeCaller?.sessionId !== caller.sessionId ||
            activeCaller.turnId !== caller.turnId ||
            activeConnection?.id !== connection.id ||
            activeConnection.url !== connection.url ||
            activeConnection.authorization !== connection.authorization
          )
            throw new Error('MCP access changed');
        },
      },
      async () => {
        const requestStarted = performance.now();
        const rpcMethod =
          typeof request.body === 'object' &&
          request.body !== null &&
          'method' in request.body &&
          typeof request.body.method === 'string' &&
          [
            'initialize',
            'notifications/initialized',
            'tools/list',
            'tools/call',
            'resources/read',
            'ping',
          ].includes(request.body.method)
            ? request.body.method
            : 'other';
        const context = {
          connectionId,
          rpcMethod,
          authorizationSent: connection.authorization !== undefined,
        };
        request.log.info({ ...context, stage: 'intercept' }, 'MCP proxy interception started');
        let interception;
        try {
          interception =
            method !== 'DELETE' && deps.intercept !== undefined
              ? await deps.intercept({
                  projectId: identity.projectId,
                  caller,
                  connection,
                  body: request.body,
                  ...(typeof request.headers['mcp-session-id'] === 'string'
                    ? { protocolSessionId: request.headers['mcp-session-id'] }
                    : {}),
                  ...(typeof request.headers['mcp-protocol-version'] === 'string'
                    ? { protocolVersion: request.headers['mcp-protocol-version'] }
                    : {}),
                })
              : undefined;
        } catch {
          request.log.warn(
            { ...context, stage: 'intercept', elapsedMs: performance.now() - requestStarted },
            'MCP proxy request failed',
          );
          return reply.code(502).send({ error: 'MCP request could not be authorized' });
        }
        request.log.info(
          { ...context, stage: 'intercept', elapsedMs: performance.now() - requestStarted },
          'MCP proxy interception completed',
        );
        {
          // Every asynchronous credential/interception lookup can outlive retirement.
          const activeCaller = await deps.resolveCaller({ projectId: identity.projectId, token });
          if (generationSignal?.aborted)
            return reply.code(401).send({ error: 'MCP access changed' });
          const activeConnection =
            activeCaller === undefined
              ? undefined
              : await deps.resolveConnection({
                  projectId: identity.projectId,
                  connectionId,
                  principal: { caller: activeCaller },
                });
          if (
            generationSignal?.aborted ||
            activeCaller?.sessionId !== caller.sessionId ||
            activeCaller.turnId !== caller.turnId ||
            activeConnection?.url !== connection.url ||
            activeConnection.authorization !== connection.authorization
          )
            return reply.code(401).send({ error: 'MCP access changed' });
        }
        const body =
          method === 'POST'
            ? Buffer.from(JSON.stringify(interception?.body ?? request.body))
            : undefined;
        const accept = request.headers.accept ?? 'application/json, text/event-stream';
        const requestContentType = request.headers['content-type']
          ?.split(';', 1)[0]
          ?.trim()
          .toLowerCase();
        const protocolVersion = request.headers['mcp-protocol-version'];
        const requestMetadata = {
          bodyBytes: body?.byteLength ?? 0,
          requestContentType:
            requestContentType === 'application/json' ? requestContentType : 'other',
          acceptsJson: accept
            .split(',')
            .some((part) => part.split(';', 1)[0]?.trim() === 'application/json'),
          acceptsEventStream: accept
            .split(',')
            .some((part) => part.split(';', 1)[0]?.trim() === 'text/event-stream'),
          protocolVersion:
            protocolVersion === undefined
              ? 'absent'
              : typeof protocolVersion === 'string' &&
                  ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'].includes(protocolVersion)
                ? protocolVersion
                : 'other',
          hasProtocolSession: typeof request.headers['mcp-session-id'] === 'string',
        };
        let transportStage: 'socket' | 'connected' | 'request-written' | undefined;
        let connectedMs: number | undefined;
        let requestWrittenMs: number | undefined;
        let hijacked = false;
        let upstreamStatus: number | undefined;
        let contentType: string | undefined;
        let challengeError: HttpMcpChallengeError | undefined;
        let headersMs: number | undefined;
        let firstByteMs: number | undefined;
        let upstreamEndMs: number | undefined;
        let streamed = 0;
        const upstreamStarted = performance.now();
        const diagnostics = () => ({
          ...context,
          ...requestMetadata,
          transportStage,
          connectedMs,
          requestWrittenMs,
          upstreamStatus,
          contentType,
          challengeError,
          headersMs,
          firstByteMs,
          upstreamEndMs,
          bytes: streamed,
          elapsedMs: performance.now() - upstreamStarted,
        });
        request.log.info({ ...diagnostics(), stage: 'forward' }, 'MCP proxy forwarding started');
        try {
          const response = await forwardHttpMcp(
            connection,
            method,
            body,
            {
              ...(typeof request.headers.accept === 'string'
                ? { accept: request.headers.accept }
                : {}),
              ...(typeof request.headers['content-type'] === 'string'
                ? { contentType: request.headers['content-type'] }
                : {}),
              ...(typeof request.headers['mcp-protocol-version'] === 'string'
                ? { protocolVersion: request.headers['mcp-protocol-version'] }
                : {}),
              ...(typeof request.headers['mcp-session-id'] === 'string'
                ? { sessionId: request.headers['mcp-session-id'] }
                : {}),
              ...(typeof request.headers['last-event-id'] === 'string'
                ? { lastEventId: request.headers['last-event-id'] }
                : {}),
            },
            generationSignal,
            (stage) => {
              transportStage = stage;
              if (stage === 'connected') connectedMs = performance.now() - upstreamStarted;
              if (stage === 'request-written')
                requestWrittenMs = performance.now() - upstreamStarted;
              request.log.info(
                { ...diagnostics(), stage },
                'MCP proxy upstream transport progress',
              );
            },
          );
          upstreamStatus = response.status;
          // Log only recognized media types, never arbitrary upstream header values.
          const mediaType = response.headers['content-type']
            ?.split(';', 1)[0]
            ?.trim()
            .toLowerCase();
          contentType =
            mediaType === 'application/json' || mediaType === 'text/event-stream'
              ? mediaType
              : 'other';
          headersMs = performance.now() - upstreamStarted;
          request.log.info(
            { ...diagnostics(), stage: 'headers' },
            'MCP proxy upstream headers received',
          );
          response.body.once('end', () => {
            upstreamEndMs = performance.now() - upstreamStarted;
            request.log.info({ ...diagnostics(), stage: 'end' }, 'MCP proxy upstream body ended');
          });
          challengeError = response.challengeError;
          if (
            response.status === 401 &&
            response.challengeError === 'invalid_token' &&
            connection.authorization !== undefined &&
            deps.onAuthorizationRejected !== undefined
          ) {
            // Not awaited: the store waits for any refresh holding the connection
            // lock, and the agent's reply must not wait for that.
            deps.onAuthorizationRejected(connection).catch((error: unknown) =>
              request.log.warn(
                {
                  ...context,
                  stage: 'headers',
                  errorType: error instanceof Error ? error.name : typeof error,
                },
                'MCP rejected credential could not be invalidated',
              ),
            );
          }
          if (response.status >= 400) {
            request.log.warn(
              {
                stage: 'headers',
                ...diagnostics(),
                reason:
                  response.status === 401 || response.status === 403 ? 'authorization' : 'http',
              },
              'MCP upstream rejected request',
            );
          }
          reply.hijack();
          hijacked = true;
          reply.raw.writeHead(response.status, response.headers);
          const maxBytes = response.eventStream ? MAX_EVENT_STREAM_BYTES : MAX_STREAM_BYTES;

          const limiter = new Transform({
            transform(chunk: Buffer, _encoding, callback) {
              if (firstByteMs === undefined && chunk.byteLength > 0) {
                firstByteMs = performance.now() - upstreamStarted;
                request.log.info(
                  { ...diagnostics(), stage: 'first-byte' },
                  'MCP proxy upstream first body byte received',
                );
              }
              streamed += chunk.byteLength;
              callback(
                streamed > maxBytes ? new Error('HTTP MCP upstream response too large') : null,
                chunk,
              );
            },
          });
          const lifetime = response.eventStream
            ? setTimeout(
                () => response.body.destroy(new Error('HTTP MCP event stream lifetime exceeded')),
                MAX_EVENT_STREAM_LIFETIME_MS,
              )
            : undefined;
          lifetime?.unref();
          try {
            if (interception === undefined || response.status !== 200) {
              await pipeline(response.body, limiter, reply.raw);
            } else {
              await pipeline(
                response.body,
                limiter,
                async function* (source) {
                  try {
                    yield* transformMcpResponse(
                      source,
                      response.eventStream,
                      interception.transform,
                    );
                  } catch (error) {
                    // pipeline destroys the HTTP response with this error before the
                    // outer catch runs. Keep Fastify's own error log credential-free too.
                    throw error instanceof McpUpstreamFailure
                      ? error
                      : new McpUpstreamFailure(
                          'response',
                          error instanceof SyntaxError ? 'protocol' : 'transport',
                        );
                  }
                },
                reply.raw,
              );
            }
          } finally {
            if (lifetime !== undefined) clearTimeout(lifetime);
          }
          request.log.info({ ...diagnostics(), stage: 'complete' }, 'MCP proxy response completed');
          return reply;
        } catch (error) {
          // Error messages and URLs can contain connector credentials or query PINs.
          request.log.warn(
            {
              stage:
                error instanceof McpUpstreamFailure
                  ? error.stage
                  : hijacked
                    ? 'response'
                    : 'connect',
              reason:
                error instanceof McpUpstreamFailure
                  ? error.reason
                  : error instanceof SyntaxError
                    ? 'protocol'
                    : 'transport',
              ...diagnostics(),
            },
            'MCP proxy request failed',
          );
          if (hijacked) {
            reply.raw.destroy();
            return reply;
          }
          if (error instanceof McpOAuthAuthorizationRequired)
            return reply
              .code(401)
              .send({ error: 'mcp_oauth_authorization_required', message: error.message });
          if (error instanceof McpUpstreamFailure && error.reason === 'timeout')
            return reply.code(504).send({ error: `MCP upstream timed out during ${error.stage}` });
          reply.code(502);
          return { error: 'MCP upstream connection failed' };
        }
      },
    );
  };
  const guardedHandle: typeof handle = async (...args) => {
    try {
      return await handle(...args);
    } catch (error) {
      if (error instanceof McpOAuthAuthorizationRequired) {
        return args[2]
          .code(401)
          .send({ error: 'mcp_oauth_authorization_required', message: error.message });
      }
      args[1].log.warn({ stage: 'resolve' }, 'MCP proxy connection resolution failed');
      return args[2].code(502).send({ error: 'MCP connection could not be resolved' });
    }
  };

  app.post('/internal/mcp-proxy', { bodyLimit: MAX_BODY_BYTES }, (request, reply) =>
    guardedHandle('POST', request, reply),
  );
  app.get('/internal/mcp-proxy', (request, reply) => guardedHandle('GET', request, reply));
  app.delete('/internal/mcp-proxy', (request, reply) => guardedHandle('DELETE', request, reply));
}
