import { lookup as dnsLookup } from 'node:dns/promises';
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse,
} from 'node:http';
import {
  createServer as createHttpsServer,
  request as httpsRequest,
  type Server as HttpsServer,
} from 'node:https';
import { isIP, type LookupFunction, type Socket } from 'node:net';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { connect as tlsConnect, TLSSocket } from 'node:tls';

import { normalizeDestinationHost } from '@verity/secret-contracts';

import { closeServerBounded } from './claude-egress-gateway.js';
import {
  claudeEgressMtlsServerOptions,
  normalizeFingerprint,
  type ClaudeEgressMtlsMaterial,
} from './claude-egress-mtls.js';
import { isForbiddenAddress } from './restricted-http-json-connector.js';
import type { PlaceholderLeafIssuer } from './secret-placeholder-leaf.js';
import type { SecretPlaceholderRegistry } from './secret-placeholder-registry.js';
import {
  PlaceholderRequestRefusedError,
  createBodyPrefixWatch,
  createBodyRedactor,
  redactHeaderValue,
  responseNeedles,
  rewriteRequestHeaders,
  rewriteRequestTarget,
} from './secret-placeholder-rewrite.js';

/**
 * The placeholder gateway (ADR 0036). The sandbox egress connector opens a mutually
 * authenticated TLS connection and sends `CONNECT host:443` for a host that matches a
 * destination of one of its live placeholders. The gateway terminates the inner TLS with
 * a certificate of the project egress CA for that host, exchanges placeholders in each
 * request, opens its own TLS connection upstream against the system roots, and redacts
 * every live value of the peer from the response. It never follows redirects; it hands
 * each response back as it came.
 */

const UPSTREAM_IDLE_TIMEOUT_MS = 120_000;
/** Room for every sandbox's own share: 32 sandboxes at their limit fill it. */
const MAX_CONNECTIONS = 1024;
/** A tunnel with no traffic in either direction for this long is closed. */
const TUNNEL_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
/** Between requests on a tunnel; the inner server applies it after each response. */
const KEEP_ALIVE_TIMEOUT_MS = 60_000;
/** How long a tunnel has for its TLS handshake and first request head, and after each
 *  response for the next request head. */
const REQUEST_HEAD_TIMEOUT_MS = 30_000;
/** Most tunnels one sandbox holds at once. */
const MAX_TUNNELS_PER_PEER = 32;
/** Most distinct hosts one sandbox may open tunnels to per minute. A wildcard covers any
 *  number of hosts, each costing a certificate on the shared event loop. */
const MAX_HOSTS_PER_MINUTE = 64;
const SHUTDOWN_GRACE_MS = 10_000;

/** Response headers that describe one hop, or a length redaction may change. */
const DROPPED_RESPONSE_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-connection',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

export interface PlaceholderGatewayOptions {
  port: number;
  host: string;
  /** The gateway's own mTLS identity, as for the model-account listeners. */
  tls: ClaudeEgressMtlsMaterial;
  registry: SecretPlaceholderRegistry;
  issueLeaf: PlaceholderLeafIssuer;
  /** Test seams for the upstream leg; production uses port 443, the system roots and a
   *  DNS lookup that refuses internal addresses. */
  upstream?: { port?: number; ca?: string; lookup?: LookupFunction };
  /** Test seams for {@link REQUEST_HEAD_TIMEOUT_MS} and {@link KEEP_ALIVE_TIMEOUT_MS}. */
  requestHeadTimeoutMs?: number;
  keepAliveTimeoutMs?: number;
  /** Test seam for {@link MAX_HOSTS_PER_MINUTE}. */
  maxHostsPerMinute?: number;
}

export interface PlaceholderGateway {
  readonly port: number;
  /**
   * Takes a `CONNECT` another mTLS listener of the gateway received, such as the
   * model-account one a sandbox already reaches through its relay. The socket must be
   * the authenticated TLS socket of that listener; the peer and every check are the
   * same as for a `CONNECT` to this gateway's own port.
   */
  acceptTunnel(request: IncomingMessage, socket: Socket, head: Buffer): void;
  reloadTls(material: ClaudeEgressMtlsMaterial): void;
  close(): Promise<void>;
}

interface TunnelContext {
  readonly peer: string;
  readonly host: string;
}

/** Resolves only when every address is public, so DNS cannot point a value inward. */
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  void (async () => {
    try {
      const addresses = await dnsLookup(hostname, { all: true, verbatim: true });
      if (addresses.length === 0 || addresses.some(({ address }) => isForbiddenAddress(address))) {
        throw new Error('forbidden upstream address');
      }
      if (options.all === true) callback(null, addresses);
      else callback(null, addresses[0]!.address, addresses[0]!.family);
    } catch (error) {
      callback(error as NodeJS.ErrnoException, '', 4);
    }
  })();
};

function peerFingerprint(socket: Socket): string | undefined {
  if (!(socket instanceof TLSSocket) || !socket.authorized) return undefined;
  const fingerprint = socket.getPeerCertificate().fingerprint256;
  if (fingerprint === undefined) return undefined;
  try {
    return normalizeFingerprint(fingerprint);
  } catch {
    return undefined;
  }
}

/**
 * What a `CONNECT` target is to the gateway: a host a placeholder could cover, one no
 * placeholder ever can (another port, an address, a name no destination takes), or
 * no `host:port` at all.
 */
function connectTarget(target: string | undefined): { host: string } | 'uncoverable' | 'malformed' {
  const match = /^(\[[^\]\s]*\]|[^:[\]\s/@]+):(\d{1,5})$/u.exec(target ?? '');
  if (match === null) return 'malformed';
  const bracketed = match[1]!.startsWith('[');
  const name = bracketed ? match[1]!.slice(1, -1) : match[1]!;
  // Only an IPv6 address is written in brackets.
  if (bracketed && isIP(name) !== 6) return 'malformed';
  // Destinations are never addresses, and Node would skip the guarded lookup for one.
  if (match[2] !== '443' || isIP(name) !== 0) return 'uncoverable';
  const host = normalizeDestinationHost(name);
  return host === undefined ? 'uncoverable' : { host };
}

/**
 * Marks the one refusal after which the sandbox connector may open the tunnel
 * directly: no live placeholder of this peer covers the host. Any other refusal,
 * including a plain 403 from elsewhere, keeps the tunnel closed.
 */
export const PLACEHOLDER_UNCOVERED_HEADER = 'Verity-Placeholder: uncovered';

/** Answers a `CONNECT` with `status` and closes it. */
export function refuseTunnel(socket: Socket, status: string, header?: string): void {
  const extra = header === undefined ? '' : `${header}\r\n`;
  socket.end(`HTTP/1.1 ${status}\r\n${extra}Connection: close\r\nContent-Length: 0\r\n\r\n`);
}

function refuse(response: ServerResponse, status: number, reason: string): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const body = `Verity refused this request: ${reason}.\n`;
  response.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    connection: 'close',
  });
  response.end(body);
}

const HOST_WINDOW_MS = 60_000;

/**
 * The distinct hosts each peer opened tunnels to in its current minute. Windows that have
 * run out are dropped at most once a minute, so a gateway that serves many short-lived
 * sandboxes keeps only the peers of the last two minutes.
 */
export class HostAdmission {
  private readonly windows = new Map<string, { since: number; hosts: Set<string> }>();
  private sweptAt: number;

  constructor(
    private readonly maxPerMinute: number,
    // Monotonic, so a wall clock stepped back cannot pause the sweep.
    private readonly now: () => number = () => performance.now(),
  ) {
    this.sweptAt = now();
  }

  /** Whether `peer` may open a tunnel to `host` now, counting it if so. */
  admit(peer: string, host: string): boolean {
    const now = this.now();
    if (now - this.sweptAt >= HOST_WINDOW_MS) {
      for (const [key, window] of this.windows) {
        if (now - window.since >= HOST_WINDOW_MS) this.windows.delete(key);
      }
      this.sweptAt = now;
    }
    let window = this.windows.get(peer);
    if (window === undefined || now - window.since >= HOST_WINDOW_MS) {
      window = { since: now, hosts: new Set() };
      this.windows.set(peer, window);
    }
    if (window.hosts.has(host)) return true;
    if (window.hosts.size >= this.maxPerMinute) return false;
    window.hosts.add(host);
    return true;
  }

  /** How many peers the admission still remembers. */
  get peers(): number {
    return this.windows.size;
  }
}

export async function startPlaceholderGateway(
  options: PlaceholderGatewayOptions,
): Promise<PlaceholderGateway> {
  const { registry, issueLeaf } = options;
  const tunnels = new WeakMap<Socket, TunnelContext>();
  // The inner server never listens, so Node does not track its connections: these are
  // closed here, and each is ended after a quiet period of its own.
  const open = new Set<Socket>();
  // The connections tunnels arrive on, including those another listener handed over:
  // that listener no longer tracks them, and one still waiting for its certificate is in
  // no tunnel yet, so the gateway ends them itself when it closes.
  const carriers = new Set<Socket>();
  let closed = false;
  // Tunnels each peer holds, so one sandbox cannot take every connection of the gateway.
  const perPeer = new Map<string, number>();
  const hostAdmission = new HostAdmission(options.maxHostsPerMinute ?? MAX_HOSTS_PER_MINUTE);
  // The inner server never listens, so Node enforces no header timeout, and its keep-alive
  // timer is cleared as soon as a request begins: a head sent a byte at a time would hold
  // a tunnel forever. This deadline does not move until a request head is complete.
  const headDeadline = new WeakMap<Socket, ReturnType<typeof setTimeout>>();
  const headTimeoutMs = options.requestHeadTimeoutMs ?? REQUEST_HEAD_TIMEOUT_MS;
  const keepAliveTimeoutMs = options.keepAliveTimeoutMs ?? KEEP_ALIVE_TIMEOUT_MS;
  const armHeadDeadline = (tunnel: Socket, ms: number): void => {
    clearTimeout(headDeadline.get(tunnel));
    if (tunnel.destroyed) return;
    const deadline = setTimeout(() => tunnel.destroy(), ms);
    deadline.unref();
    headDeadline.set(tunnel, deadline);
  };

  const inner = createHttpServer({ keepAliveTimeout: keepAliveTimeoutMs }, (request, response) => {
    const tunnel = request.socket;
    const context = tunnels.get(tunnel);
    clearTimeout(headDeadline.get(tunnel));
    // Node clears the socket timeout when a request begins; a body trickled a byte at a
    // time is bounded again here. The callback was registered once, with the tunnel.
    tunnel.setTimeout(TUNNEL_IDLE_TIMEOUT_MS);
    // The keep-alive window to begin the next request, then the time to complete its head.
    response.once('finish', () => armHeadDeadline(tunnel, keepAliveTimeoutMs + headTimeoutMs));
    if (context === undefined) {
      tunnel.destroy();
      return;
    }
    handleRequest(request, response, context, options).catch((error: unknown) => {
      // A request from a sandbox must never take down the process that also serves the
      // model-account egress and the Safe socket.
      console.error(
        `verity-agent-gateway: a placeholder request to ${context.host} failed (${error instanceof Error ? error.name : 'error'})`,
      );
      refuse(response, 502, 'the gateway failed');
    });
  });

  const outer: HttpsServer = createHttpsServer(claudeEgressMtlsServerOptions(options.tls));
  outer.maxConnections = MAX_CONNECTIONS;
  outer.on('request', (_request, response: ServerResponse) => {
    refuse(response, 405, 'the placeholder gateway accepts CONNECT only');
  });
  const acceptTunnel = (request: IncomingMessage, socket: Socket, head: Buffer): void => {
    // Node drops its own error listener before `connect`; without this one a client
    // reset during certificate issuance would crash the whole gateway process.
    socket.on('error', () => socket.destroy());
    // Another listener keeps accepting after this gateway closed.
    if (closed) return refuseTunnel(socket, '503 Service Unavailable');
    carriers.add(socket);
    socket.once('close', () => carriers.delete(socket));
    void (async () => {
      const peer = peerFingerprint(socket);
      if (peer === undefined) return refuseTunnel(socket, '407 Proxy Authentication Required');
      const target = connectTarget(request.url);
      if (target === 'malformed') return refuseTunnel(socket, '400 Bad Request');
      // Before any limit: the sandbox connector asks here about every HTTPS host, and an
      // ordinary one must never be refused for the tunnels placeholder hosts hold.
      if (target === 'uncoverable' || !registry.coversHost(peer, target.host)) {
        return refuseTunnel(socket, '403 Forbidden', PLACEHOLDER_UNCOVERED_HEADER);
      }
      const { host } = target;
      const held = perPeer.get(peer) ?? 0;
      if (held >= MAX_TUNNELS_PER_PEER) return refuseTunnel(socket, '429 Too Many Requests');
      perPeer.set(peer, held + 1);
      // Released once, by whichever closes first: the raw socket or the TLS tunnel over it.
      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        const left = (perPeer.get(peer) ?? 1) - 1;
        if (left <= 0) perPeer.delete(peer);
        else perPeer.set(peer, left);
      };
      socket.once('close', release);
      if (!hostAdmission.admit(peer, host)) return refuseTunnel(socket, '429 Too Many Requests');
      let leaf;
      try {
        leaf = await issueLeaf(host);
      } catch {
        return refuseTunnel(socket, '502 Bad Gateway');
      }
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) socket.unshift(head);
      const tunnel = new TLSSocket(socket, {
        isServer: true,
        cert: leaf.cert,
        key: leaf.key,
        minVersion: 'TLSv1.2',
        ALPNProtocols: ['http/1.1'],
      });
      tunnel.once('secure', () => {
        // A client that names another host in SNI is not talking to the host admitted.
        const sni = (tunnel as TLSSocket & { servername?: string | false }).servername;
        if (typeof sni === 'string' && normalizeDestinationHost(sni) !== host) {
          tunnel.destroy();
          return;
        }
        tunnels.set(tunnel, { peer, host });
        inner.emit('connection', tunnel);
      });
      open.add(tunnel);
      armHeadDeadline(tunnel, headTimeoutMs);
      tunnel.once('close', () => {
        clearTimeout(headDeadline.get(tunnel));
        open.delete(tunnel);
        release();
      });
      tunnel.setTimeout(TUNNEL_IDLE_TIMEOUT_MS);
      tunnel.on('timeout', () => tunnel.destroy());
      tunnel.on('error', () => tunnel.destroy());
      socket.on('error', () => tunnel.destroy());
    })().catch(() => socket.destroy());
  };
  outer.on('connect', acceptTunnel);
  outer.on('tlsClientError', (_error, socket) => socket.destroy());

  await new Promise<void>((resolve, reject) => {
    outer.once('error', reject);
    outer.listen(options.port, options.host, () => {
      outer.off('error', reject);
      resolve();
    });
  });
  const address = outer.address();
  if (address === null || typeof address === 'string') throw new Error('No gateway address');
  return {
    port: address.port,
    acceptTunnel,
    reloadTls(material) {
      outer.setSecureContext(claudeEgressMtlsServerOptions(material));
    },
    async close() {
      closed = true;
      for (const tunnel of open) tunnel.destroy();
      for (const carrier of carriers) carrier.destroy();
      await closeServerBounded(outer, SHUTDOWN_GRACE_MS);
    },
  };
}

async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  { peer, host }: TunnelContext,
  options: PlaceholderGatewayOptions,
): Promise<void> {
  const { registry } = options;
  const named = /^([^:]+)(?::443)?$/u.exec(request.headers.host ?? '');
  if (named === null || normalizeDestinationHost(named[1]!) !== host) {
    return refuse(response, 421, 'the Host header names another host than the tunnel');
  }
  // The placeholder that admitted the tunnel may have ended since.
  if (!registry.coversHost(peer, host)) {
    return refuse(response, 403, 'no live placeholder covers this host');
  }
  const used = new Set<string>();
  const exchange = (placeholder: string): Buffer | undefined => {
    const value = registry.exchange(peer, host, placeholder);
    if (value !== undefined) used.add(placeholder);
    return value;
  };
  let path: string;
  let headers: [string, string][];
  try {
    path = rewriteRequestTarget(request.url ?? '', exchange);
    headers = rewriteRequestHeaders(request.rawHeaders, exchange);
    const protection = registry.validateProtection(peer, host, used);
    if (protection !== undefined) {
      try {
        await protection;
      } catch {
        return refuse(response, 403, 'the Safe cannot verify placeholder protection');
      }
      // A placeholder may have been revoked or expired while the Safe checked its state.
      path = rewriteRequestTarget(request.url ?? '', exchange);
      headers = rewriteRequestHeaders(request.rawHeaders, exchange);
    }
  } catch (error) {
    if (!(error instanceof PlaceholderRequestRefusedError)) throw error;
    console.warn(
      `verity-agent-gateway: refused a placeholder request to ${host} (${error.reason})`,
    );
    return refuse(response, 403, error.reason);
  }
  // Rewritten Basic credentials carry the value inside another base64 run, which an
  // upstream may echo; they are redacted as sent.
  const sent = headers
    .filter(([name]) => name.toLowerCase() === 'authorization')
    .map(([, value]) => /^basic[ \t]+(\S+)/iu.exec(value)?.[1])
    .filter((value): value is string => value !== undefined);
  const needles = responseNeedles(
    registry.valuesFor(peer).map(({ value }) => value),
    sent.filter((payload) => !request.rawHeaders.some((raw) => raw.includes(payload))),
  );

  const upstreamHeaders: OutgoingHttpHeaders = { host };
  // The client's framing is dropped with the other hop headers; a chunked body keeps
  // chunked framing upstream, which Node would not choose itself for every method.
  if (request.headers['transfer-encoding'] !== undefined) {
    upstreamHeaders['transfer-encoding'] = 'chunked';
  }
  for (const [name, value] of headers) {
    const key = name.toLowerCase();
    const existing = upstreamHeaders[key];
    upstreamHeaders[key] =
      existing === undefined
        ? value
        : Array.isArray(existing)
          ? [...existing, value]
          : [String(existing), value];
  }
  const port = options.upstream?.port ?? 443;
  // Do not give the HTTP client secret-bearing headers until DNS and TLS have completed.
  const connection = tlsConnect({
    host,
    servername: host,
    port,
    lookup: options.upstream?.lookup ?? guardedLookup,
    ...(options.upstream?.ca === undefined ? {} : { ca: options.upstream.ca }),
  });
  const abortConnection = () => connection.destroy();
  response.once('close', abortConnection);
  connection.setTimeout(UPSTREAM_IDLE_TIMEOUT_MS, abortConnection);
  try {
    await new Promise<void>((resolve, reject) => {
      connection.once('secureConnect', resolve);
      connection.once('error', reject);
      connection.once('close', () => reject(new Error('upstream connection closed')));
    });
    const protection = registry.validateProtection(peer, host, used);
    if (protection !== undefined) await protection;
  } catch {
    connection.destroy();
    return refuse(response, 502, 'the upstream connection or protection check failed');
  }
  if (
    response.destroyed ||
    connection.destroyed ||
    !registry.coversHost(peer, host) ||
    !registry.allLive(used, peer, host)
  ) {
    connection.destroy();
    return refuse(response, 403, 'a placeholder is no longer live');
  }
  connection.removeListener('timeout', abortConnection);
  response.removeListener('close', abortConnection);
  const upstream = httpsRequest({
    hostname: host,
    port,
    method: request.method,
    path,
    headers: upstreamHeaders,
    createConnection: () => connection,
    timeout: UPSTREAM_IDLE_TIMEOUT_MS,
  });
  upstream.on('timeout', () => upstream.destroy(new Error('upstream idle')));
  response.on('close', () => {
    if (!response.writableFinished) upstream.destroy();
  });

  upstream.on('response', (upstreamResponse) => {
    const status = upstreamResponse.statusCode ?? 502;
    const bodyless = request.method === 'HEAD' || status === 204 || status === 304;
    const encoding = (upstreamResponse.headers['content-encoding'] ?? 'identity').toLowerCase();
    // Only a body needs reading for redaction; a response without one passes as it is.
    if (!bodyless && encoding !== 'identity' && encoding !== '') {
      upstreamResponse.destroy();
      refuse(response, 502, 'the upstream answered in an encoding the gateway cannot redact');
      return;
    }
    const outgoing: string[] = [];
    const raw = upstreamResponse.rawHeaders;
    // Redaction may change a body's length; a response without a body keeps its own.
    for (let index = 0; index + 1 < raw.length; index += 2) {
      const name = raw[index]!.toLowerCase();
      if (DROPPED_RESPONSE_HEADERS.has(name)) continue;
      if (name === 'content-length' && !bodyless) continue;
      outgoing.push(raw[index]!, redactHeaderValue(raw[index + 1]!, needles));
    }
    response.writeHead(status, outgoing);
    const redactor = createBodyRedactor(needles);
    void pipeline(
      upstreamResponse,
      new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          callback(null, redactor.push(chunk));
        },
        flush(callback) {
          callback(null, redactor.end());
        },
      }),
      response,
    ).catch(() => response.destroy());
  });
  let refused = false;
  upstream.on('error', () => {
    // Destroying the upstream after a refusal raises an error of its own; the refusal
    // already answered.
    if (!refused) refuse(response, 502, 'the upstream request failed');
  });

  // The body streams: a prefix in a later chunk aborts the request after its head and
  // earlier chunks reached the destination. That destination is one the secret may
  // reach, so nothing leaves its scope; the process gets a refusal, not a response.
  const watch = createBodyPrefixWatch();
  try {
    await pipeline(
      request,
      new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          if (watch(chunk)) {
            // Before the pipeline tears the upstream down, whose error must not answer first.
            refused = true;
            callback(new PlaceholderRequestRefusedError('placeholder prefix in body'));
            return;
          }
          callback(null, chunk);
        },
      }),
      upstream,
    );
  } catch (error) {
    refused = error instanceof PlaceholderRequestRefusedError;
    upstream.destroy();
    if (error instanceof PlaceholderRequestRefusedError) {
      console.warn(
        `verity-agent-gateway: refused a placeholder request to ${host} (${error.reason})`,
      );
      refuse(response, 403, error.reason);
    }
  }
}
