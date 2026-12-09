#!/usr/bin/env node

import { lookup as dnsLookup } from 'node:dns';
import { createServer } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { readFile } from 'node:fs/promises';
import { connect as netConnect, isIP } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { fileURLToPath, URL } from 'node:url';

/** 2: also an HTTPS proxy that hands placeholder destinations to the Safe (ADR 0036). */
export const CONNECTOR_PROTOCOL_VERSION = 2;
export const CONNECTOR_HOST = '127.0.0.1';
const READY_PATH = '/__verity/ready';
const CONSUMED_HEADERS = new Set([
  'connection',
  'content-length',
  'host',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);
const LOGGABLE_METHODS = new Set([
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'OPTIONS',
  'TRACE',
  'CONNECT',
]);
const LOGGABLE_ERROR_NAMES = new Set(['Error', 'AbortError', 'TypeError']);
const LOGGABLE_ERROR_CODES = new Set([
  'ABORT_ERR',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
]);
/** Conservative: ordinary API path characters only, no percent-escapes. */
const LOGGABLE_PATH = /^\/[A-Za-z0-9/_.-]{0,127}$/u;
const MAX_LOGGED_REASON = 200;

function validPort(value) {
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new Error('Claude connector requires a valid port');
  }
  return port;
}

export function validateEgressConnectorOptions(options) {
  const port = validPort(options.port);
  const egressUrl = new URL(options.egressUrl);
  if (
    egressUrl.protocol !== 'https:' ||
    egressUrl.username !== '' ||
    egressUrl.password !== '' ||
    egressUrl.search !== '' ||
    egressUrl.hash !== '' ||
    (egressUrl.pathname !== '/' && egressUrl.pathname !== '')
  ) {
    throw new Error('Claude connector requires an HTTPS egress origin');
  }
  let authorityUrl;
  try {
    authorityUrl = new URL(`https://${options.egressAuthority}`);
  } catch {
    throw new Error('Claude connector requires a valid egress authority');
  }
  if (
    authorityUrl.host !== options.egressAuthority ||
    authorityUrl.username !== '' ||
    authorityUrl.password !== '' ||
    authorityUrl.pathname !== '/' ||
    authorityUrl.search !== '' ||
    authorityUrl.hash !== ''
  ) {
    throw new Error('Claude connector requires a valid egress authority');
  }
  if (!options.ca || !options.cert || !options.key) {
    throw new Error('Claude connector requires mTLS material');
  }
  let codexEgressUrl;
  if (options.codexEgressUrl !== undefined || options.codexEgressAuthority !== undefined) {
    if (!options.codexEgressUrl || !options.codexEgressAuthority) {
      throw new Error('Codex connector configuration is incomplete');
    }
    codexEgressUrl = new URL(options.codexEgressUrl);
    if (
      codexEgressUrl.protocol !== 'https:' ||
      codexEgressUrl.username !== '' ||
      codexEgressUrl.password !== '' ||
      codexEgressUrl.search !== '' ||
      codexEgressUrl.hash !== '' ||
      (codexEgressUrl.pathname !== '/' && codexEgressUrl.pathname !== '')
    )
      throw new Error('Codex connector requires an HTTPS egress origin');
    let codexAuthorityUrl;
    try {
      codexAuthorityUrl = new URL(`https://${options.codexEgressAuthority}`);
    } catch {
      throw new Error('Codex connector requires a valid egress authority');
    }
    if (
      codexAuthorityUrl.host !== options.codexEgressAuthority ||
      codexAuthorityUrl.username !== '' ||
      codexAuthorityUrl.password !== '' ||
      codexAuthorityUrl.pathname !== '/' ||
      codexAuthorityUrl.search !== '' ||
      codexAuthorityUrl.hash !== ''
    )
      throw new Error('Codex connector requires a valid egress authority');
  }
  return { port, egressUrl, codexEgressUrl };
}

export function createEgressConnectorHandler(options) {
  const { egressUrl, codexEgressUrl } = validateEgressConnectorOptions(options);
  const forward = options.forward ?? forwardRequest;
  return (request, response) => {
    void handle(request, response, options, egressUrl, codexEgressUrl, forward);
  };
}

const TUNNEL_TARGET =
  /^(?<host>[A-Za-z0-9](?:[A-Za-z0-9.-]{0,252}[A-Za-z0-9])?):(?<port>\d{1,5})$/u;
const MAX_SAFE_HEAD_BYTES = 16 * 1024;
/** The Safe's own mark on "no live placeholder covers this host" (ADR 0036). */
const UNCOVERED_HEADER = /\r\nverity-placeholder:[ \t]*uncovered[ \t]*\r\n/iu;
const SAFE_HEAD_TIMEOUT_MS = 30_000;

/**
 * The HTTPS proxy role (ADR 0036). A process given `HTTPS_PROXY` sends every
 * `CONNECT` here. The connector asks the Safe first, over the same mutually
 * authenticated leg the model egress uses: the Safe tunnels a host a live
 * placeholder of this sandbox covers and answers 403 for any other. Only that
 * 403 sends the tunnel direct, where the project's egress admission applies as
 * to any connection from the sandbox. Every other answer, a 403 without the
 * Safe's mark included, or a Safe that cannot be reached, fails the tunnel: a
 * placeholder destination must never go direct. Destinations are HTTPS on port
 * 443 only, so another port goes direct without asking.
 */
export function createEgressConnectorTunnelHandler(options) {
  const { egressUrl } = validateEgressConnectorOptions(options);
  const connectEgress =
    options.connectEgress ??
    (() =>
      tlsConnect({
        host: egressUrl.hostname.replace(/^\[(.*)\]$/u, '$1'),
        port: Number(egressUrl.port || 443),
        ca: options.ca,
        cert: options.cert,
        key: options.key,
        // SNI names a host, never an address.
        ...(options.servername !== undefined
          ? { servername: options.servername }
          : isIP(egressUrl.hostname.replace(/^\[(.*)\]$/u, '$1')) === 0
            ? { servername: egressUrl.hostname }
            : {}),
        minVersion: 'TLSv1.3',
        rejectUnauthorized: true,
      }));
  const connectDirect = options.connectDirect ?? connectPublic;
  return (request, client, head) => {
    client.on('error', () => client.destroy());
    const startedAt = Date.now();
    let finished = false;
    const finish = (route, status) => {
      if (finished) return;
      finished = true;
      logTunnelEnd({ route, status, durationMs: Date.now() - startedAt });
    };
    const target = TUNNEL_TARGET.exec(request.url ?? '');
    const port = Number(target?.groups?.port);
    if (target === null || !Number.isInteger(port) || port < 1 || port > 65535) {
      answerTunnel(client, '400 Bad Request');
      finish('refused', 400);
      return;
    }
    const host = target.groups.host.toLowerCase();
    if (port !== 443) {
      openDirect(client, head, connectDirect, host, port, finish);
      return;
    }
    let safe;
    try {
      safe = connectEgress();
    } catch {
      // Unusable mTLS material: this tunnel fails closed, the connector keeps serving.
      answerTunnel(client, '502 Bad Gateway');
      finish('safe-unreachable', 502);
      return;
    }
    let answered = false;
    safe.on('error', () => {
      if (answered) {
        client.destroy();
        return;
      }
      answered = true;
      if (!client.destroyed) answerTunnel(client, '502 Bad Gateway');
      finish('safe-unreachable', 502);
    });
    const deadline = setTimeout(
      () => safe.destroy(new Error('Safe answer timed out')),
      SAFE_HEAD_TIMEOUT_MS,
    );
    deadline.unref();
    // A Safe that ends without an answer leaves the client waiting no longer.
    safe.once('close', () => {
      clearTimeout(deadline);
      if (answered) return;
      answered = true;
      if (!client.destroyed) answerTunnel(client, '502 Bad Gateway');
      finish('safe-unreachable', 502);
    });
    client.once('close', () => {
      clearTimeout(deadline);
      if (!answered) finish('client-closed', 0);
      answered = true;
      if (!safe.readableEnded) safe.destroy();
    });
    // Held until the handshake completes; the Safe sees it only from an authenticated peer.
    safe.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`);
    let buffered = Buffer.alloc(0);
    const onData = (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.indexOf('\r\n\r\n');
      if (end < 0) {
        if (buffered.length > MAX_SAFE_HEAD_BYTES) safe.destroy(new Error('Safe answer too large'));
        return;
      }
      safe.off('data', onData);
      clearTimeout(deadline);
      answered = true;
      const statusLine = buffered.subarray(0, buffered.indexOf('\r\n')).toString('latin1');
      const status = Number(/^HTTP\/1\.[01] (\d{3})(?: |$)/u.exec(statusLine)?.[1]);
      const rest = buffered.subarray(end + 4);
      if (status === 200) {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (rest.length > 0) client.write(rest);
        if (head.length > 0) safe.write(head);
        splice(client, safe);
        safe.once('close', () => finish('safe', 200));
        return;
      }
      safe.destroy();
      if (
        status === 403 &&
        UNCOVERED_HEADER.test(buffered.subarray(0, end + 2).toString('latin1'))
      ) {
        // No live placeholder of this sandbox covers the host: an ordinary connection.
        openDirect(client, head, connectDirect, host, port, finish);
        return;
      }
      // 407 would ask the client for proxy credentials it cannot have: the Safe refused
      // this sandbox's identity, which is the gateway's fault, not the client's.
      const relayed =
        Number.isInteger(status) && status >= 400 && status < 600 && status !== 407 ? status : 502;
      answerTunnel(client, `${String(relayed)} ${relayed === 502 ? 'Bad Gateway' : 'Refused'}`);
      finish('safe-refused', relayed);
    };
    safe.on('data', onData);
  };
}

function openDirect(client, head, connectDirect, host, port, finish) {
  let upstream;
  try {
    upstream = connectDirect(host, port);
  } catch {
    answerTunnel(client, '502 Bad Gateway');
    finish('direct-failed', 502);
    return;
  }
  let connected = false;
  upstream.once('connect', () => {
    connected = true;
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    if (head.length > 0) upstream.write(head);
    splice(client, upstream);
  });
  upstream.on('error', () => {
    if (!connected && !client.destroyed) answerTunnel(client, '502 Bad Gateway');
    else client.destroy();
  });
  upstream.once('close', () =>
    finish(connected ? 'direct' : 'direct-failed', connected ? 200 : 502),
  );
  client.once('close', () => upstream.destroy());
}

function splice(client, upstream) {
  client.pipe(upstream);
  upstream.pipe(client);
  client.once('close', () => upstream.destroy());
  upstream.once('close', () => client.destroy());
}

function answerTunnel(client, status) {
  client.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

/** True for an address only the sandbox itself, or nothing, answers on. */
function isLocalAddress(address) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/iu.exec(address)?.[1];
  const value = (mapped ?? address).toLowerCase();
  if (isIP(value) === 4) return value.startsWith('127.') || value.startsWith('0.');
  return value === '::1' || value === '::';
}

/**
 * A direct connection, never to the sandbox's own loopback: a tunnel is egress, and
 * loopback is no egress destination; it is also where this connector listens, so a
 * tunnel could otherwise point back at it. The project's egress admission decides
 * everything else, as it does for a connection the caller opens itself.
 */
function connectPublic(host, port) {
  if (host === 'localhost' || host.endsWith('.localhost') || isLocalAddress(host)) {
    throw new Error('loopback target');
  }
  return netConnect({
    host,
    port,
    lookup: (name, lookupOptions, callback) => {
      dnsLookup(name, { ...lookupOptions, all: true }, (error, addresses) => {
        if (error) return callback(error, '', 4);
        if (addresses.length === 0 || addresses.some(({ address }) => isLocalAddress(address))) {
          return callback(Object.assign(new Error('loopback target'), { code: 'EACCES' }), '', 4);
        }
        if (lookupOptions.all === true) return callback(null, addresses);
        return callback(null, addresses[0].address, addresses[0].family);
      });
    },
  });
}

/** One JSON line per tunnel, naming neither host nor bytes: only how it was routed. */
function logTunnelEnd(input) {
  process.stderr.write(`${JSON.stringify({ event: 'egress-connector-tunnel', ...input })}\n`);
}

export async function runEgressConnector(options) {
  const { port } = validateEgressConnectorOptions(options);
  const server = createServer();
  await new Promise((resolve, reject) => {
    const onError = (error) => reject(error);
    server.once('error', onError);
    server.listen(port, CONNECTOR_HOST, () => {
      server.removeListener('error', onError);
      resolve();
    });
  });
  const address = server.address();
  const boundPort = typeof address === 'object' && address !== null ? address.port : port;
  const effectiveOptions =
    port === 0 && options.localAuthority === `${CONNECTOR_HOST}:0`
      ? { ...options, localAuthority: `${CONNECTOR_HOST}:${boundPort}` }
      : options;
  server.on('request', createEgressConnectorHandler(effectiveOptions));
  // The HTTP server lets go of a socket once it becomes a tunnel, so shutdown ends
  // tunnels itself, after the same grace an ordinary request gets.
  const tunnels = new Set();
  const acceptTunnel = createEgressConnectorTunnelHandler(effectiveOptions);
  server.on('connect', (request, client, head) => {
    tunnels.add(client);
    client.once('close', () => tunnels.delete(client));
    acceptTunnel(request, client, head);
  });
  return {
    host: CONNECTOR_HOST,
    port: boundPort,
    close: () => {
      const graceMs = options.shutdownGraceMs ?? 5_000;
      const ending = setTimeout(() => {
        for (const client of tunnels) client.destroy();
      }, graceMs);
      ending.unref();
      return closeServerBounded(server, graceMs).finally(() => {
        clearTimeout(ending);
        for (const client of tunnels) client.destroy();
      });
    },
  };
}

export function closeServerBounded(server, graceMs) {
  if (!Number.isSafeInteger(graceMs) || graceMs < 0) {
    return Promise.reject(new Error('Claude connector shutdown grace must be non-negative'));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(() => {
      server.closeAllConnections();
      finish();
    }, graceMs);
    timer.unref();
    server.close((error) => finish(error));
  });
}

async function handle(request, response, options, egressUrl, codexEgressUrl, forward) {
  const startedAt = Date.now();
  let sentStatus = 0;
  let bytesForwarded = 0;
  let reported = false;
  // Which gateway the request ended up depending on: "Claude connector" named
  // the wrong one for every Codex turn. Anything the connector settles before
  // forwarding — a wrong local authority, its own readiness probe, a target it
  // refuses — depended on neither gateway and reads `unrouted`, whichever leg
  // routing had picked. It is deliberately not "the side at fault": a turn the
  // agent abandons mid-stream still names the gateway it was streaming from,
  // and `outcome` is what says whose doing the ending was.
  let leg = 'unrouted';
  let attempted = false;
  // The body and the record read this, so they cannot name different legs.
  // `codex-unconfigured` is the exception: the connector's verdict ABOUT a
  // gateway rather than a fault of one.
  const reportedLeg = () => (attempted || leg === 'codex-unconfigured' ? leg : 'unrouted');
  // Report the FIRST terminal outcome only: a broken stream produces an error
  // and a close, and the error is the one that explains anything.
  const report = (outcome, reason) => {
    if (reported) return;
    reported = true;
    logRequestEnd({
      outcome,
      reason,
      leg: reportedLeg(),
      status: sentStatus,
      method: request.method,
      target: request.url,
      bytesForwarded,
      durationMs: Date.now() - startedAt,
    });
  };
  const requestPath = request.url ?? '/';
  const codex =
    requestPath === '/codex' ||
    requestPath.startsWith('/codex/') ||
    requestPath === '/opencode' ||
    requestPath.startsWith('/opencode/');
  try {
    const hostValues = request.headersDistinct.host;
    if (!hostValues || hostValues.length !== 1 || hostValues[0] !== options.localAuthority) {
      throw new Error('local authority mismatch');
    }
    if (requestPath === READY_PATH && request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ protocolVersion: CONNECTOR_PROTOCOL_VERSION, ready: true }));
      return;
    }
    leg = codex ? (codexEgressUrl === undefined ? 'codex-unconfigured' : 'codex') : 'claude';
    if (codex && codexEgressUrl === undefined) throw new Error('Codex egress is unavailable');
    const selectedEgress = codex ? codexEgressUrl : egressUrl;
    const target = new URL(requestPath, selectedEgress);
    if (target.origin !== selectedEgress.origin) throw new Error('egress origin escape');
    const headers = normalizedHeaders(request);
    headers.host = codex ? options.codexEgressAuthority : options.egressAuthority;
    const abort = new globalThis.AbortController();
    request.once('aborted', () => abort.abort());
    response.once('close', () => {
      if (!response.writableFinished) {
        abort.abort();
        // A close before headers is a cancelled request, not a broken response.
        // Once a status was written, distinguish the agent hanging up from the
        // gateway breaking the stream.
        report(sentStatus === 0 ? 'cancelled' : 'aborted', 'agent-closed');
      }
    });
    // From here on a failure before headers is the gateway's: either the
    // forward itself, or the one thing the connector refuses about a reply it
    // did get (a redirect). Everything rejected above this line is the
    // connector's own doing, whichever leg routing had already selected.
    attempted = true;
    const upstream = await forward({
      url: target,
      method: request.method ?? 'GET',
      headers,
      body: request,
      signal: abort.signal,
      tls: {
        ca: options.ca,
        cert: options.cert,
        key: options.key,
        servername: codex
          ? new URL(`https://${options.codexEgressAuthority}`).hostname
          : (options.servername ?? selectedEgress.hostname),
      },
    });
    if (upstream.status >= 300 && upstream.status < 400) {
      abort.abort();
      upstream.body.destroy();
      throw new Error('upstream redirect rejected');
    }
    sentStatus = upstream.status;
    response.writeHead(upstream.status, responseHeaders(upstream.headers));
    response.once('finish', () => report('completed', 'ok'));
    const suppressesBody =
      request.method === 'HEAD' || upstream.status === 204 || upstream.status === 304;
    await forwardBody(upstream.body, response, (bytes) => {
      if (!suppressesBody) bytesForwarded += bytes;
    });
  } catch (error) {
    if (response.headersSent) {
      report('aborted', errorLabel(error));
      response.destroy();
    } else {
      sentStatus = 502;
      response.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
      response.end(unavailableBody(reportedLeg(), error));
      report('rejected', errorLabel(error));
    }
  }
}

async function forwardBody(body, response, forwarded) {
  for await (const chunk of body) {
    const bytes = typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
    await new Promise((resolve, reject) => {
      response.write(chunk, (error) => (error == null ? resolve() : reject(error)));
    });
    forwarded(bytes);
  }
  response.end();
}

/**
 * One JSON line per finished request, on stderr.
 *
 * This runs INSIDE the sandbox, so it may only state what the sandbox already
 * knows about its own request: never a header, a body, a query value or a
 * credential — the connector never sees the real token anyway. Together with
 * the gateway's record it answers the only question a mid-response break
 * raises: which side closed the stream, and after how many bytes.
 */
function logRequestEnd(input) {
  const path = String(input.target ?? '').split(/[?#]/u, 1)[0] ?? '';
  process.stderr.write(
    `${JSON.stringify({
      event: 'egress-connector',
      outcome: input.outcome,
      reason: loggableReason(input.reason),
      // Which gateway the request ended up depending on — `unrouted` when the
      // connector settled it itself — so the record answers the same question
      // its failure body does. Read it with `outcome`: this names the gateway
      // involved, not the side that ended the request.
      leg: input.leg,
      status: input.status,
      method: LOGGABLE_METHODS.has(input.method) ? input.method : '<other>',
      path: LOGGABLE_PATH.test(path) ? path : '<other>',
      bytesForwarded: input.bytesForwarded,
      durationMs: input.durationMs,
    })}\n`,
  );
}

/** Classify rather than quote: `code` is what separates a peer reset from a TLS
 *  fault, and unlike the message it cannot carry upstream response text. */
function errorLabel(error) {
  if (!(error instanceof Error) || !LOGGABLE_ERROR_NAMES.has(error.name)) return '<other>';
  if (error.code === undefined) return error.name;
  return LOGGABLE_ERROR_CODES.has(error.code) ? `${error.name}/${error.code}` : '<other>';
}

/** Where the syscall code sits depends on how the connection was attempted, and
 *  the message that offers the repair must not hinge on that. `https.request`
 *  puts it on the error itself, but a dual-stack connect rejects with an
 *  `AggregateError` carrying one error per address, and a fetch-shaped forward
 *  wraps it in `cause` — miss those and a refused Codex gateway silently loses
 *  the one line that says what to fix. Depth-bounded: the chain is walked, not
 *  trusted to end. */
function hasErrorCode(error, code, depth = 0) {
  if (!(error instanceof Error) || depth > 4) return false;
  if (error.code === code) return true;
  if (Array.isArray(error.errors)) {
    if (error.errors.some((nested) => hasErrorCode(nested, code, depth + 1))) return true;
  }
  return hasErrorCode(error.cause, code, depth + 1);
}

/** The only thing the agent gets to see when a forward fails before headers, so
 *  it names the leg that broke and what is actually known about it. Codex has two
 *  distinct states: no codex egress in this Sandbox's environment at all, because
 *  it was provisioned before the Codex gateway existed, versus a configured
 *  egress the forward could not reach.
 *
 *  A refused connection says only that nothing listened at the next hop. In a
 *  relay deployment that hop is the project relay, which refuses while it is
 *  still starting after a wake or recreate; elsewhere it may be the gateway. The
 *  connector cannot tell which, nor why, so it states the refusal and that the
 *  request was not sent, without a remedy it cannot vouch for. It never names
 *  missing credentials: that guess sent operators to the credential settings while the
 *  gateway was healthy and the relay had simply not finished starting. A
 *  rejected credential is visible on its own, as the gateway's 401/403 that this
 *  connector forwards unchanged. A timeout, a DNS or a TLS fault gets the bare
 *  fact. A request the connector rejected itself, before the forward was
 *  attempted, names no gateway at all. Every case stays 502: codex treats it as
 *  terminal, and a 503 would send it round its reconnect loop before the text is
 *  ever read. */
function unavailableBody(leg, error) {
  if (leg === 'codex') {
    return hasErrorCode(error, 'ECONNREFUSED')
      ? 'Codex egress unavailable: nothing accepted the connection at the Codex egress, so the request was not sent.'
      : 'Codex egress unavailable: the Verity agent gateway did not serve the Codex request.';
  }
  if (leg === 'codex-unconfigured') {
    return 'Codex egress is not configured for this Sandbox: it was provisioned without a Codex gateway.';
  }
  if (leg === 'claude') {
    return 'Claude connector upstream unavailable';
  }
  // `unrouted` and anything a later leg introduces. Naming Claude here is how
  // every Codex turn came to blame the Claude gateway in the first place, so an
  // unrecognised leg says nothing about which gateway rather than guessing one.
  return 'Verity sandbox connector rejected the request before any gateway was reached.';
}

function loggableReason(reason) {
  const safe = String(reason).replace(/[^A-Za-z0-9 :,._/-]/gu, '');
  return safe.length > MAX_LOGGED_REASON ? `${safe.slice(0, MAX_LOGGED_REASON)}…` : safe;
}

function normalizedHeaders(request) {
  const headers = {};
  const connectionValues = request.headersDistinct.connection ?? [];
  if (connectionValues.length > 1) throw new Error('ambiguous connection header');
  const nominated = new Set(
    (connectionValues[0] ?? '')
      .split(',')
      .map((name) => name.trim().toLowerCase())
      .filter((name) => name !== ''),
  );
  for (const [name, values] of Object.entries(request.headersDistinct)) {
    if (CONSUMED_HEADERS.has(name) || nominated.has(name)) continue;
    if (!values || values.length !== 1) throw new Error('ambiguous request header');
    headers[name] = values[0];
  }
  return headers;
}

function responseHeaders(headers) {
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name, value]) => value !== undefined && !CONSUMED_HEADERS.has(name),
    ),
  );
}

function forwardRequest(request) {
  return new Promise((resolve, reject) => {
    const upstream = httpsRequest(
      request.url,
      {
        method: request.method,
        headers: request.headers,
        signal: request.signal,
        ...request.tls,
        minVersion: 'TLSv1.3',
        rejectUnauthorized: true,
      },
      (response) =>
        resolve({
          status: response.statusCode ?? 502,
          headers: response.headers,
          body: response,
        }),
    );
    upstream.once('error', reject);
    request.body.pipe(upstream);
  });
}

async function main() {
  const required = (name) => {
    const value = process.env[name];
    if (!value) throw new Error(`missing ${name}`);
    return value;
  };
  const [ca, cert, key] = await Promise.all([
    readFile(required('VERITY_CLAUDE_EGRESS_CA'), 'utf8'),
    readFile(required('VERITY_CLAUDE_EGRESS_CERT'), 'utf8'),
    readFile(required('VERITY_AGENT_GATEWAY_CLIENT_KEY_FILE'), 'utf8'),
  ]);
  const connector = await runEgressConnector({
    port: required('VERITY_CLAUDE_CONNECTOR_PORT'),
    localAuthority: required('VERITY_CLAUDE_CONNECTOR_AUTHORITY'),
    egressUrl: required('VERITY_CLAUDE_EGRESS_URL'),
    egressAuthority: required('VERITY_CLAUDE_EGRESS_AUTHORITY'),
    ca,
    cert,
    key,
    servername: process.env.VERITY_CLAUDE_EGRESS_SERVERNAME,
    codexEgressUrl: process.env.VERITY_CODEX_EGRESS_URL,
    codexEgressAuthority: process.env.VERITY_CODEX_EGRESS_AUTHORITY,
  });
  process.stdout.write(`verity-egress-connector ready on ${connector.host}:${connector.port}\n`);
  const close = () => void connector.close().finally(() => process.exit(0));
  process.once('SIGTERM', close);
  process.once('SIGINT', close);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    process.stderr.write(`verity-egress-connector: ${String(error)}\n`);
    process.exitCode = 1;
  });
}
