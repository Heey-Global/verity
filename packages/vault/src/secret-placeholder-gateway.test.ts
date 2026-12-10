import { execFileSync } from 'node:child_process';
import { X509Certificate, createHash, createPrivateKey, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import {
  createServer as createHttpsServer,
  request as httpsRequest,
  type Server,
} from 'node:https';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import type { LookupFunction } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect as tlsConnect, type TLSSocket } from 'node:tls';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { normalizeFingerprint, startClaudeEgressMtlsGateway } from './claude-egress-mtls.js';
import {
  guardedLookup,
  HostAdmission,
  PLACEHOLDER_UNCOVERED_HEADER,
  startPlaceholderGateway,
  type PlaceholderGateway,
} from './secret-placeholder-gateway.js';
import { createPlaceholderLeafIssuer } from './secret-placeholder-leaf.js';
import { SecretPlaceholderRegistry } from './secret-placeholder-registry.js';
import { issueHostCertificate, signatureAlgorithm } from './secret-placeholder-x509.js';

const VALUE = 'sk_live_gateway_value';
const CA_EXTENSIONS = [
  '-addext',
  'basicConstraints=critical,CA:TRUE,pathlen:0',
  '-addext',
  'keyUsage=critical,keyCertSign,cRLSign',
];
const HOST = 'api.example.com';

let dir: string;
const pem = (name: string): string => readFileSync(join(dir, name), 'utf8');
let peer: string;
let otherPeer: string;

/** What the upstream saw of the last request this test began. */
let seen: { url: string; headers: IncomingHttpHeaders; body: string } | undefined;
/** Advances with each test, so a request an earlier test left unfinished cannot
 *  complete into this one's `seen` and fail a test that expects none. */
let generation = 0;
let answer: (request: IncomingMessage, response: ServerResponse) => void;
let upstream: Server;
let upstreamPort: number;
let gateway: PlaceholderGateway | undefined;
let registry: SecretPlaceholderRegistry;

const loopback: LookupFunction = (_host, options, callback) => {
  if (options.all === true) callback(null, [{ address: '127.0.0.1', family: 4 }]);
  else callback(null, '127.0.0.1', 4);
};

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'vph-'));
  const openssl = (...args: string[]): void => {
    execFileSync('openssl', args, { cwd: dir, stdio: 'ignore' });
  };
  const ecKey = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];
  const ca = (name: string): void =>
    openssl(
      'req',
      '-x509',
      ...ecKey,
      '-days',
      '1',
      '-subj',
      `/CN=${name}`,
      // As the Server's egress CA is made (claude-egress-ca.ts).
      ...CA_EXTENSIONS,
      '-keyout',
      `${name}.key`,
      '-out',
      `${name}.crt`,
    );
  const leaf = (name: string, issuer: string, ext: string): void => {
    openssl(
      'req',
      ...ecKey,
      '-subj',
      `/CN=${name}`,
      '-keyout',
      `${name}.key`,
      '-out',
      `${name}.csr`,
    );
    writeFileSync(join(dir, `${name}.ext`), `${ext}\n`);
    openssl(
      'x509',
      '-req',
      '-days',
      '1',
      '-in',
      `${name}.csr`,
      '-CA',
      `${issuer}.crt`,
      '-CAkey',
      `${issuer}.key`,
      '-CAcreateserial',
      '-extfile',
      `${name}.ext`,
      '-out',
      `${name}.crt`,
    );
  };
  ca('egress');
  ca('upstream-ca');
  leaf('gateway', 'egress', 'subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth');
  leaf('project', 'egress', 'extendedKeyUsage=clientAuth');
  leaf('other', 'egress', 'extendedKeyUsage=clientAuth');
  leaf('upstream', 'upstream-ca', `subjectAltName=DNS:${HOST}\nextendedKeyUsage=serverAuth`);
  peer = normalizeFingerprint(new X509Certificate(pem('project.crt')).fingerprint256);
  otherPeer = normalizeFingerprint(new X509Certificate(pem('other.crt')).fingerprint256);
});

beforeEach(async () => {
  // A connection started by the preceding gateway must not be observed as a request
  // in this test, even if its TLS handshake finishes after teardown starts.
  const began = generation;
  upstream = createHttpsServer(
    { cert: pem('upstream.crt'), key: pem('upstream.key') },
    (request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        if (began === generation) {
          seen = {
            url: request.url ?? '',
            headers: request.headers,
            body: Buffer.concat(chunks).toString(),
          };
        }
        answer(request, response);
      });
    },
  );
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  upstreamPort = (upstream.address() as { port: number }).port;
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

afterEach(async () => {
  await gateway?.close();
  gateway = undefined;
  upstream.closeAllConnections();
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
  generation += 1;
  seen = undefined;
});

async function start(
  options: {
    requestHeadTimeoutMs?: number;
    keepAliveTimeoutMs?: number;
    maxHostsPerMinute?: number;
    lookup?: LookupFunction;
  } = {},
): Promise<string> {
  const { lookup = loopback, ...gatewayOptions } = options;
  registry = new SecretPlaceholderRegistry();
  gateway = await startPlaceholderGateway({
    ...gatewayOptions,
    port: 0,
    host: '127.0.0.1',
    tls: { ca: pem('egress.crt'), cert: pem('gateway.crt'), key: pem('gateway.key') },
    registry,
    issueLeaf: createPlaceholderLeafIssuer({ cert: pem('egress.crt'), key: pem('egress.key') }),
    upstream: { port: upstreamPort, ca: pem('upstream-ca.crt'), lookup },
  });
  answer = (_request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('ok');
  };
  return registry.issue(
    {
      purpose: 'cli',
      projectId: 'project-1',
      peerFingerprint: peer,
      destinations: [HOST],
      ttlSeconds: 60,
    },
    Buffer.from(VALUE),
  ).placeholder;
}

/** Opens a tunnel as the sandbox connector would and answers the CONNECT status line. */
function tunnel(
  options: { client?: string; target?: string; port?: number } = {},
): Promise<{ status: string; head: string; socket: TLSSocket }> {
  const client = options.client ?? 'project';
  return new Promise((resolve, reject) => {
    const socket = tlsConnect({
      host: '127.0.0.1',
      port: options.port ?? gateway!.port,
      servername: 'localhost',
      ca: pem('egress.crt'),
      cert: pem(`${client}.crt`),
      key: pem(`${client}.key`),
    });
    socket.once('error', reject);
    socket.once('secureConnect', () => {
      socket.write(
        `CONNECT ${options.target ?? `${HOST}:443`} HTTP/1.1\r\nHost: ${HOST}:443\r\n\r\n`,
      );
      let buffered = '';
      const onData = (chunk: Buffer): void => {
        buffered += chunk.toString('latin1');
        const end = buffered.indexOf('\r\n\r\n');
        if (end < 0) return;
        socket.off('data', onData);
        resolve({
          status: buffered.slice(0, buffered.indexOf('\r\n')),
          head: buffered.slice(0, end + 4),
          socket,
        });
      };
      socket.on('data', onData);
      socket.once('end', () =>
        resolve({ status: buffered.split('\r\n')[0] ?? '', head: buffered, socket }),
      );
    });
  });
}

interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

/** One HTTPS request through an open tunnel, trusting only the egress CA. */
async function send(
  request: {
    path?: string;
    headers?: Record<string, string>;
    body?: string;
    method?: string;
    servername?: string;
  },
  options: { client?: string; port?: number } = {},
): Promise<Reply> {
  const { status, socket } = await tunnel(options);
  expect(status).toBe('HTTP/1.1 200 Connection Established');
  return await new Promise<Reply>((resolve, reject) => {
    const outgoing = httpsRequest(
      {
        host: HOST,
        port: 443,
        path: request.path ?? '/v1/items',
        method: request.method ?? (request.body === undefined ? 'GET' : 'POST'),
        headers: request.headers ?? {},
        createConnection: () =>
          tlsConnect({ socket, servername: request.servername ?? HOST, ca: pem('egress.crt') }),
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString(),
          }),
        );
      },
    );
    outgoing.on('error', reject);
    outgoing.end(request.body);
  });
}

describe('upstream lookup', () => {
  // Every gateway test injects a loopback lookup; this is the guard production uses.
  it('refuses a name that resolves to an internal address', async () => {
    for (const all of [false, true]) {
      const error = await new Promise<unknown>((resolve) =>
        guardedLookup('localhost', { all }, (failure) => resolve(failure)),
      );
      expect(error).toBeInstanceOf(Error);
    }
  });
});

describe('placeholder leaf issuer', () => {
  // Otherwise `status` reports a gateway ready whose every tunnel fails.
  it('refuses a CA key of another certificate and a leaf as CA', () => {
    expect(() =>
      createPlaceholderLeafIssuer({ cert: pem('egress.crt'), key: pem('upstream-ca.key') }),
    ).toThrow('does not belong');
    expect(() =>
      createPlaceholderLeafIssuer({ cert: pem('gateway.crt'), key: pem('gateway.key') }),
    ).toThrow('not a CA');
  });

  // The instance egress CA is RSA (claude-egress-ca.ts); the leaf must verify under it.
  it('issues under an RSA CA too, and the leaf serves TLS', async () => {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=RSA CA',
        ...CA_EXTENSIONS,
        '-keyout',
        'rsa.key',
        '-out',
        'rsa.crt',
      ],
      { cwd: dir, stdio: 'ignore' },
    );
    const issue = createPlaceholderLeafIssuer({ cert: pem('rsa.crt'), key: pem('rsa.key') });
    const leaf = await issue(HOST);
    const certificate = new X509Certificate(leaf.cert);
    expect(certificate.checkIssued(new X509Certificate(pem('rsa.crt')))).toBe(true);
    expect(certificate.verify(new X509Certificate(pem('rsa.crt')).publicKey)).toBe(true);
    expect(certificate.checkHost(HOST)).toBe(HOST);
    expect(certificate.checkHost('other.example.com')).toBeUndefined();
    expect(certificate.ca).toBe(false);
  });

  it('encodes key usage strictly and leaves a long host to the SAN', async () => {
    const issue = createPlaceholderLeafIssuer({ cert: pem('egress.crt'), key: pem('egress.key') });
    const long = `${'a'.repeat(60)}.example.com`;
    const certificate = new X509Certificate((await issue(long)).cert);
    expect(certificate.checkHost(long)).toBe(long);
    expect(certificate.subject).toBe('');
    // KeyUsage digitalSignature: a BIT STRING with seven unused bits, as DER requires.
    expect(certificate.raw.includes(Buffer.from([0x03, 0x02, 0x07, 0x80]))).toBe(true);
    const short = new X509Certificate((await issue(HOST)).cert);
    expect(short.subject).toBe(`CN=${HOST}`);
  });

  it('signs only plain host names and refuses a key type it cannot sign with', async () => {
    const ca = {
      certificate: new X509Certificate(pem('egress.crt')),
      key: createPrivateKey(pem('egress.key')),
    };
    const options = { now: new Date(), validityMs: 60_000 };
    for (const host of ['*.example.com', '10.0.0.5', 'Api.example.com', 'bad\nhost.example.com'])
      expect(() => issueHostCertificate(ca, host, options)).toThrow('Not a host name');
    const ed = generateKeyPairSync('ed25519');
    expect(() => signatureAlgorithm(ed.privateKey)).toThrow('RSA or EC');
  });

  // Node verifies leniently; OpenSSL's strict mode is what Python 3.13 clients use and
  // refuses a leaf without an Authority Key Identifier matching its CA.
  it('issues leaves that pass strict OpenSSL verification', async () => {
    for (const name of ['egress', 'rsa']) {
      if (name === 'rsa')
        execFileSync(
          'openssl',
          [
            'req',
            '-x509',
            '-newkey',
            'rsa:2048',
            '-nodes',
            '-days',
            '1',
            '-subj',
            '/CN=RSA CA',
            ...CA_EXTENSIONS,
            '-keyout',
            'rsa.key',
            '-out',
            'rsa.crt',
          ],
          { cwd: dir, stdio: 'ignore' },
        );
      const issue = createPlaceholderLeafIssuer({
        cert: pem(`${name}.crt`),
        key: pem(`${name}.key`),
      });
      writeFileSync(join(dir, 'strict-leaf.crt'), (await issue(HOST)).cert);
      const out = execFileSync(
        'openssl',
        [
          'verify',
          '-x509_strict',
          '-purpose',
          'sslserver',
          '-verify_hostname',
          HOST,
          '-CAfile',
          `${name}.crt`,
          'strict-leaf.crt',
        ],
        { cwd: dir, encoding: 'utf8' },
      );
      expect(out.trim()).toBe('strict-leaf.crt: OK');
    }
  });

  // Strict verifiers refuse such a CA itself (the Server's CA always has an identifier);
  // the leaf still chains to it and never outlives it.
  it('issues valid leaves under a CA without a key identifier, clamped to it', async () => {
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        ...['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
        '-days',
        '1',
        '-subj',
        '/CN=No SKI CA',
        ...CA_EXTENSIONS,
        '-addext',
        'subjectKeyIdentifier=none',
        '-addext',
        'authorityKeyIdentifier=none',
        '-keyout',
        'noski.key',
        '-out',
        'noski.crt',
      ],
      { cwd: dir, stdio: 'ignore' },
    );
    const issue = createPlaceholderLeafIssuer({ cert: pem('noski.crt'), key: pem('noski.key') });
    const leaf = new X509Certificate((await issue(HOST)).cert);
    writeFileSync(join(dir, 'noski-leaf.crt'), leaf.toString());
    const out = execFileSync(
      'openssl',
      ['verify', '-purpose', 'sslserver', '-CAfile', 'noski.crt', 'noski-leaf.crt'],
      { cwd: dir, encoding: 'utf8' },
    );
    expect(out.trim()).toBe('noski-leaf.crt: OK');
    // The CA lives a day; a leaf asked for ten days ends with it.
    const ca = new X509Certificate(pem('noski.crt'));
    const long = new X509Certificate(
      issueHostCertificate({ certificate: ca, key: createPrivateKey(pem('noski.key')) }, HOST, {
        now: new Date(),
        validityMs: 10 * 86_400_000,
      }).cert,
    );
    expect(long.validTo).toBe(ca.validTo);
    // Nor does it begin before the CA, made moments ago.
    expect(Date.parse(long.validFrom)).toBeGreaterThanOrEqual(Date.parse(ca.validFrom));
    // Its AKI is the leftmost 160 bits of the SHA-256 of the CA's key bits (RFC 7093).
    const keyBits = ca.publicKey.export({ type: 'spki', format: 'der' }).subarray(-65);
    const expected = createHash('sha256')
      .update(keyBits)
      .digest('hex')
      .slice(0, 40)
      .toUpperCase()
      .match(/../gu)!
      .join(':');
    const text = execFileSync('openssl', ['x509', '-noout', '-text', '-in', 'noski-leaf.crt'], {
      cwd: dir,
      encoding: 'utf8',
    });
    expect(text).toMatch(new RegExp(`Authority Key Identifier: *\\n *(?:keyid:)?${expected}`, 'u'));
  });

  // A CA minted before identifiers moved to SHA-256 keeps its SHA-1 SKI. Recomputing
  // the AKI instead of copying it would break every chain under such a CA after an
  // upgrade (OpenSSL rejects an AKI that does not match the issuer's SKI).
  it("copies a CA's own key identifier into the leaf's AKI", async () => {
    const legacy = '0123456789abcdef0123456789abcdef01234567';
    execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        ...['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'],
        '-days',
        '1',
        '-subj',
        '/CN=Legacy SKI CA',
        ...CA_EXTENSIONS,
        '-addext',
        `subjectKeyIdentifier=${legacy}`,
        '-addext',
        'authorityKeyIdentifier=none',
        '-keyout',
        'legacy.key',
        '-out',
        'legacy.crt',
      ],
      { cwd: dir, stdio: 'ignore' },
    );
    const issue = createPlaceholderLeafIssuer({ cert: pem('legacy.crt'), key: pem('legacy.key') });
    writeFileSync(join(dir, 'legacy-leaf.crt'), (await issue(HOST)).cert);
    const text = execFileSync('openssl', ['x509', '-noout', '-text', '-in', 'legacy-leaf.crt'], {
      cwd: dir,
      encoding: 'utf8',
    });
    const expected = legacy.toUpperCase().match(/../gu)!.join(':');
    expect(text).toMatch(new RegExp(`Authority Key Identifier: *\\n *(?:keyid:)?${expected}`, 'u'));
    const out = execFileSync(
      'openssl',
      [
        'verify',
        '-x509_strict',
        '-purpose',
        'sslserver',
        '-CAfile',
        'legacy.crt',
        'legacy-leaf.crt',
      ],
      { cwd: dir, encoding: 'utf8' },
    );
    expect(out.trim()).toBe('legacy-leaf.crt: OK');
  });

  it('refuses to issue under a CA that expires within the hour', () => {
    const ca = new X509Certificate(pem('egress.crt'));
    const late = new Date(Date.parse(ca.validTo) - 30 * 60 * 1000);
    expect(() =>
      issueHostCertificate({ certificate: ca, key: createPrivateKey(pem('egress.key')) }, HOST, {
        now: late,
        validityMs: 86_400_000,
      }),
    ).toThrow('expires within the hour');
  });

  it('does not serve a cached leaf that is about to expire', async () => {
    const ca = new X509Certificate(pem('egress.crt'));
    let now = Date.parse(ca.validTo) - 3 * 60 * 60 * 1000;
    const issue = createPlaceholderLeafIssuer(
      { cert: pem('egress.crt'), key: pem('egress.key') },
      { now: () => now },
    );
    await issue(HOST);
    now += 2.5 * 60 * 60 * 1000;
    await expect(issue(HOST)).rejects.toThrow('expires within the hour');
  });

  it('issues a leaf for exactly the host, signed by the CA', async () => {
    const issue = createPlaceholderLeafIssuer({ cert: pem('egress.crt'), key: pem('egress.key') });
    const leaf = new X509Certificate((await issue('API.example.com.')).cert);
    expect(leaf.subjectAltName).toBe('DNS:api.example.com');
    expect(leaf.verify(new X509Certificate(pem('egress.crt')).publicKey)).toBe(true);
    await expect(issue('bad host/x')).rejects.toThrow();
  });
});

describe('placeholder gateway', () => {
  it('exchanges a placeholder in a header on the way to a destination', async () => {
    const placeholder = await start();
    const reply = await send({ headers: { authorization: `Bearer ${placeholder}` } });
    expect(reply.status).toBe(200);
    expect(seen?.headers.authorization).toBe(`Bearer ${VALUE}`);
    expect(seen?.headers['accept-encoding']).toBeUndefined();
  });

  it('exchanges inside Basic credentials and query values', async () => {
    const placeholder = await start();
    await send({
      path: `/v1/items?key=${placeholder}`,
      headers: { authorization: `Basic ${Buffer.from(`${placeholder}:`).toString('base64')}` },
    });
    expect(seen?.url).toBe(`/v1/items?key=${VALUE}`);
    expect(Buffer.from(seen!.headers.authorization!.slice(6), 'base64').toString()).toBe(
      `${VALUE}:`,
    );
  });

  // An upstream that echoes the credential must not hand it to the process.
  it('redacts the value from response headers and body', async () => {
    const placeholder = await start();
    answer = (request, response) => {
      response.writeHead(401, { 'x-echo': String(request.headers.authorization) });
      response.end(
        JSON.stringify({
          got: request.headers.authorization,
          b64: Buffer.from(VALUE).toString('base64'),
        }),
      );
    };
    const reply = await send({ headers: { authorization: `Bearer ${placeholder}` } });
    expect(reply.status).toBe(401);
    expect(JSON.stringify(reply)).not.toContain(VALUE);
    expect(JSON.stringify(reply)).not.toContain(Buffer.from(VALUE).toString('base64'));
    expect(reply.headers['x-echo']).toBe('Bearer [REDACTED]');
  });

  it('redacts an echoed Basic header as it was sent', async () => {
    const placeholder = await start();
    answer = (request, response) => {
      response.writeHead(400, { 'content-type': 'text/plain' });
      response.end(`bad credentials: ${String(request.headers.authorization)}`);
    };
    const reply = await send({
      headers: { authorization: `Basic ${Buffer.from(`user:${placeholder}`).toString('base64')}` },
    });
    expect(reply.body).toBe('bad credentials: Basic [REDACTED]');
  });

  it('survives a client that leaves during certificate issuance', async () => {
    const placeholder = await start();
    for (let attempt = 0; attempt < 5; attempt++) {
      await new Promise<void>((resolve) => {
        const socket = tlsConnect({
          host: '127.0.0.1',
          port: gateway!.port,
          servername: 'localhost',
          ca: pem('egress.crt'),
          cert: pem('project.crt'),
          key: pem('project.key'),
        });
        socket.on('error', () => resolve());
        socket.once('secureConnect', () => {
          socket.write(`CONNECT ${HOST}:443 HTTP/1.1\r\n\r\n`, () => socket.destroy());
          resolve();
        });
      });
    }
    expect((await send({ headers: { authorization: `Bearer ${placeholder}` } })).status).toBe(200);
  });

  it('passes an encoded response without a body', async () => {
    const placeholder = await start();
    answer = (_request, response) => {
      response.writeHead(200, { 'content-encoding': 'gzip', 'content-length': '20' });
      response.end();
    };
    const reply = await send({
      method: 'HEAD',
      headers: { authorization: `Bearer ${placeholder}` },
    });
    expect(reply.status).toBe(200);
  });

  it('keeps the length of a response without a body', async () => {
    const placeholder = await start();
    answer = (_request, response) => {
      response.writeHead(200, { 'content-length': '123' });
      response.end();
    };
    const reply = await send({
      method: 'HEAD',
      headers: { authorization: `Bearer ${placeholder}` },
    });
    expect(reply.headers['content-length']).toBe('123');
  });

  // A wildcard covers any number of hosts; each new one costs a certificate.
  it('limits how many distinct hosts one sandbox opens tunnels to per minute', async () => {
    await start({ maxHostsPerMinute: 2 });
    registry.issue(
      {
        purpose: 'cli',
        projectId: 'project-1',
        peerFingerprint: peer,
        destinations: [`*.${HOST}`],
        ttlSeconds: 60,
      },
      Buffer.from(VALUE),
    );
    const statuses: string[] = [];
    for (const target of [`a.${HOST}:443`, `b.${HOST}:443`, `a.${HOST}:443`, `c.${HOST}:443`]) {
      const { status, socket } = await tunnel({ target });
      statuses.push(status);
      socket.destroy();
    }
    expect(statuses).toEqual([
      'HTTP/1.1 200 Connection Established',
      'HTTP/1.1 200 Connection Established',
      'HTTP/1.1 200 Connection Established',
      'HTTP/1.1 429 Too Many Requests',
    ]);
  });

  it('limits the tunnels one sandbox holds', async () => {
    await start();
    const opened = await Promise.all(Array.from({ length: 32 }, () => tunnel()));
    expect(opened.every(({ status }) => status === 'HTTP/1.1 200 Connection Established')).toBe(
      true,
    );
    expect((await tunnel()).status).toBe('HTTP/1.1 429 Too Many Requests');
    // The connector asks about every HTTPS host: an ordinary one is still answered
    // "uncovered", so the sandbox's other connections never wait on placeholder tunnels.
    const ordinary = await tunnel({ target: 'registry.npmjs.org:443' });
    expect(ordinary.status).toBe('HTTP/1.1 403 Forbidden');
    expect(ordinary.head).toContain(PLACEHOLDER_UNCOVERED_HEADER);
    // Closing tunnels hands their slots back, whichever way they end.
    for (const { socket } of opened) socket.destroy();
    for (let attempt = 0; attempt < 50; attempt++) {
      const next = await tunnel();
      if (next.status === 'HTTP/1.1 200 Connection Established') {
        next.socket.destroy();
        return;
      }
      next.socket.destroy();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error('slots were never released');
  });

  it('does not follow a redirect', async () => {
    const placeholder = await start();
    answer = (_request, response) => {
      response.writeHead(302, { location: 'https://elsewhere.example.net/' });
      response.end();
    };
    const reply = await send({ headers: { authorization: `Bearer ${placeholder}` } });
    expect(reply.status).toBe(302);
    expect(reply.headers.location).toBe('https://elsewhere.example.net/');
  });

  it('refuses a compressed response it cannot redact', async () => {
    const placeholder = await start();
    answer = (_request, response) => {
      response.writeHead(200, { 'content-encoding': 'gzip' });
      response.end(Buffer.from([0x1f, 0x8b]));
    };
    const reply = await send({ headers: { authorization: `Bearer ${placeholder}` } });
    expect(reply.status).toBe(502);
  });

  // A sandbox reaches the gateway only through its relay's model-account leg, so a
  // CONNECT there must arrive here with the same peer and the same checks; without
  // the hand-over the connector would get a closed connection and no placeholder works.
  it('serves a CONNECT the model-account listener hands over', async () => {
    const placeholder = await start();
    const claude = await startClaudeEgressMtlsGateway({
      port: 0,
      host: '127.0.0.1',
      listenerAuthority: 'localhost',
      tls: { ca: pem('egress.crt'), cert: pem('gateway.crt'), key: pem('gateway.key') },
      peerBindings: [{ projectId: 'project-1', fingerprint256: peer }],
      accessToken: () => Promise.resolve('model-token'),
      onRequestEnd: () => undefined,
      onConnect: (request, socket, head) => gateway!.acceptTunnel(request, socket, head),
    });
    try {
      const reply = await send(
        { headers: { authorization: `Bearer ${placeholder}` } },
        { port: claude.port },
      );
      expect(reply.status).toBe(200);
      expect(seen?.headers.authorization).toBe(`Bearer ${VALUE}`);
      expect((await tunnel({ port: claude.port, target: 'other.example.com:443' })).status).toBe(
        'HTTP/1.1 403 Forbidden',
      );
      expect((await tunnel({ port: claude.port, client: 'other' })).status).toBe(
        'HTTP/1.1 403 Forbidden',
      );
    } finally {
      await claude.close();
    }
  });

  // The model-account listener stops tracking a socket it hands over. A tunnel the
  // gateway does not end itself would outlive it, its CA and every revocation, and
  // would hold that listener's shutdown for its whole grace period.
  it('ends handed-over tunnels when it closes', async () => {
    await start();
    const claude = await startClaudeEgressMtlsGateway({
      port: 0,
      host: '127.0.0.1',
      listenerAuthority: 'localhost',
      tls: { ca: pem('egress.crt'), cert: pem('gateway.crt'), key: pem('gateway.key') },
      peerBindings: [{ projectId: 'project-1', fingerprint256: peer }],
      accessToken: () => Promise.resolve('model-token'),
      onRequestEnd: () => undefined,
      onConnect: (request, socket, head) => gateway!.acceptTunnel(request, socket, head),
    });
    try {
      const { status, socket } = await tunnel({ port: claude.port });
      expect(status).toBe('HTTP/1.1 200 Connection Established');
      const ended = new Promise<void>((resolve) => socket.once('close', () => resolve()));
      const closed = gateway!;
      await closed.close();
      await ended;
      // The model-account listener still accepts; a closed gateway opens nothing more.
      gateway = { ...closed, close: () => Promise.resolve() };
      expect((await tunnel({ port: claude.port })).status).toBe('HTTP/1.1 503 Service Unavailable');
      gateway = undefined;
      const closing = claude.close();
      const late = Symbol('late');
      const raced = await Promise.race([
        closing.then(() => 'closed'),
        new Promise((resolve) => setTimeout(() => resolve(late), 2_000)),
      ]);
      expect(raced).toBe('closed');
    } finally {
      await claude.close().catch(() => undefined);
    }
  });

  // A CONNECT still waiting for its host certificate is in no tunnel yet; closing must
  // end it too, or it would open a tunnel on a gateway that no longer exists.
  it('ends a connection still waiting for its certificate when it closes', async () => {
    await start();
    await gateway!.close();
    let issuing!: () => void;
    const issued = new Promise<void>((resolve) => {
      issuing = resolve;
    });
    gateway = await startPlaceholderGateway({
      port: 0,
      host: '127.0.0.1',
      tls: { ca: pem('egress.crt'), cert: pem('gateway.crt'), key: pem('gateway.key') },
      registry,
      issueLeaf: () => {
        issuing();
        return new Promise(() => undefined);
      },
      upstream: { port: upstreamPort, ca: pem('upstream-ca.crt'), lookup: loopback },
    });
    const socket = tlsConnect({
      host: '127.0.0.1',
      port: gateway.port,
      servername: 'localhost',
      ca: pem('egress.crt'),
      cert: pem('project.crt'),
      key: pem('project.key'),
    });
    socket.on('error', () => undefined);
    const ended = new Promise<void>((resolve) => socket.once('close', () => resolve()));
    socket.once('secureConnect', () =>
      socket.write(`CONNECT ${HOST}:443 HTTP/1.1\r\nHost: ${HOST}:443\r\n\r\n`),
    );
    await issued;
    await gateway.close();
    gateway = undefined;
    await ended;
  });

  // The sandbox connector opens a tunnel directly only after this mark; on any other
  // refusal it must stay closed, so the mark belongs to "uncovered" alone.
  it('marks only the refusal of a host no placeholder covers', async () => {
    await start({ maxHostsPerMinute: 1 });
    for (const target of ['other.example.com:443', '203.0.113.7:443', `${HOST}:8443`]) {
      const uncovered = await tunnel({ target });
      expect(uncovered.status).toBe('HTTP/1.1 403 Forbidden');
      expect(uncovered.head).toContain(`\r\n${PLACEHOLDER_UNCOVERED_HEADER}\r\n`);
    }
    // A target that is no host and port at all says nothing about coverage.
    for (const target of [HOST, `[${HOST}]:443`]) {
      const malformed = await tunnel({ target });
      expect(malformed.status).toBe('HTTP/1.1 400 Bad Request');
      expect(malformed.head).not.toContain(PLACEHOLDER_UNCOVERED_HEADER);
    }
    // A covered host refused for another reason carries no mark.
    registry.issue(
      {
        purpose: 'cli',
        projectId: 'project-1',
        peerFingerprint: peer,
        destinations: ['second.example.com'],
        ttlSeconds: 60,
      },
      Buffer.from(VALUE),
    );
    expect((await tunnel()).status).toBe('HTTP/1.1 200 Connection Established');
    const limited = await tunnel({ target: 'second.example.com:443' });
    expect(limited.status).toBe('HTTP/1.1 429 Too Many Requests');
    expect(limited.head).not.toContain(PLACEHOLDER_UNCOVERED_HEADER);
  });

  it('admits CONNECT only to a host a live placeholder of the peer covers', async () => {
    await start();
    expect((await tunnel({ target: 'other.example.com:443' })).status).toBe(
      'HTTP/1.1 403 Forbidden',
    );
    expect((await tunnel({ target: `${HOST}:8443` })).status).toBe('HTTP/1.1 403 Forbidden');
    expect((await tunnel({ client: 'other' })).status).toBe('HTTP/1.1 403 Forbidden');
    expect(otherPeer).not.toBe(peer);
  });

  it('refuses a request once its placeholder ended', async () => {
    const placeholder = await start();
    const { status, socket } = await tunnel();
    expect(status).toBe('HTTP/1.1 200 Connection Established');
    registry.revoke(placeholder);
    const reply = await new Promise<number>((resolve, reject) => {
      httpsRequest(
        {
          host: HOST,
          port: 443,
          path: '/',
          createConnection: () => tlsConnect({ socket, servername: HOST, ca: pem('egress.crt') }),
        },
        (response) => {
          response.resume();
          resolve(response.statusCode ?? 0);
        },
      )
        .on('error', reject)
        .end();
    });
    expect(reply).toBe(403);
    expect(seen).toBeUndefined();
  });

  it('refuses a placeholder in the body before the upstream request completes', async () => {
    const placeholder = await start();
    const reply = await send({ body: JSON.stringify({ key: placeholder }) });
    expect(reply.status).toBe(403);
    expect(seen).toBeUndefined();
  });

  it('refuses a placeholder for another peer or that it does not know', async () => {
    await start();
    const foreign = registry.issue(
      {
        purpose: 'cli',
        projectId: 'project-2',
        peerFingerprint: otherPeer,
        destinations: [HOST],
        ttlSeconds: 60,
      },
      Buffer.from('other-value'),
    ).placeholder;
    const reply = await send({ headers: { authorization: `Bearer ${foreign}` } });
    expect(reply.status).toBe(403);
    expect(seen).toBeUndefined();
  });

  it('does not send credentials revoked while the upstream connection opens', async () => {
    const placeholder = await start({
      lookup: (hostname, options, callback) => {
        registry.revoke(placeholder);
        loopback(hostname, options, callback);
      },
    });
    const reply = await send({ headers: { authorization: `Bearer ${placeholder}` } });
    expect(reply.status).toBe(403);
    expect(seen).toBeUndefined();
  });

  it('does not send credentials to a destination removed during TLS setup', async () => {
    const otherHost = 'other.example.com';
    await start({
      lookup: (hostname, options, callback) => {
        registry.renew({ placeholder, destinations: [otherHost], ttlSeconds: 60 });
        loopback(hostname, options, callback);
      },
    });
    const placeholder = registry.issue(
      {
        purpose: 'cli',
        projectId: 'project-1',
        peerFingerprint: peer,
        destinations: [HOST, otherHost],
        ttlSeconds: 60,
      },
      Buffer.from(VALUE),
    ).placeholder;
    const reply = await send({ headers: { authorization: `Bearer ${placeholder}` } });
    expect(reply.status).toBe(403);
    expect(seen).toBeUndefined();
    expect(registry.coversHost(peer, otherHost)).toBe(true);
  });

  it('does not send an unsubstituted request after the last covering token is revoked', async () => {
    const placeholder = await start({
      lookup: (hostname, options, callback) => {
        registry.revoke(placeholder);
        loopback(hostname, options, callback);
      },
    });
    expect((await send({})).status).toBe(403);
    expect(seen).toBeUndefined();
  });

  it('checks protection only for the placeholders the request uses', async () => {
    const doppler = await start();
    const builtin = registry.issue(
      {
        purpose: 'cli',
        projectId: 'project-1',
        peerFingerprint: peer,
        destinations: [HOST],
        ttlSeconds: 60,
      },
      Buffer.from('protected-value'),
      {
        secret: { id: 'secret-1', projectId: 'project-1' },
        protectionRevision: registry.protectionRevision,
        checkProtectionState: () => Promise.reject(new Error('damaged protection state')),
      },
    ).placeholder;
    expect((await send({ headers: { authorization: `Bearer ${builtin}` } })).status).toBe(403);
    expect(seen).toBeUndefined();
    expect((await send({ headers: { authorization: `Bearer ${doppler}` } })).status).toBe(200);
    expect(seen?.headers.authorization).toBe(`Bearer ${VALUE}`);
  });

  it('refuses a Host header that names another host than the tunnel', async () => {
    const placeholder = await start();
    const reply = await send({
      headers: { host: 'evil.example.net', authorization: `Bearer ${placeholder}` },
    });
    expect(reply.status).toBe(421);
    expect(seen).toBeUndefined();
  });

  // The client below skips its own name check, as a hostile one would; only the
  // gateway's SNI check then stands between the tunnel and another host's name.
  it('drops a tunnel whose TLS names another host', async () => {
    await start();
    const { socket } = await tunnel();
    const failed = await new Promise<boolean>((resolve) => {
      const inner = tlsConnect({
        socket,
        servername: 'evil.example.net',
        ca: pem('egress.crt'),
        checkServerIdentity: () => undefined,
      });
      inner.once('secureConnect', () => {
        inner.write(`GET / HTTP/1.1\r\nHost: ${HOST}\r\n\r\n`);
        inner.once('data', () => resolve(false));
      });
      inner.once('error', () => resolve(true));
      inner.once('close', () => resolve(true));
    });
    expect(failed).toBe(true);
    expect(seen).toBeUndefined();
  });

  it('ends a tunnel that sends no request in time', async () => {
    await start({ requestHeadTimeoutMs: 200 });
    const { socket } = await tunnel();
    const inner = tlsConnect({ socket, servername: HOST, ca: pem('egress.crt') });
    inner.on('error', () => undefined);
    await new Promise<void>((resolve) => inner.once('close', () => resolve()));
    expect(seen).toBeUndefined();
  });

  it('keeps a tunnel that carried a request past the first-request deadline', async () => {
    const placeholder = await start({ requestHeadTimeoutMs: 200 });
    const { socket } = await tunnel();
    const inner = tlsConnect({ socket, servername: HOST, ca: pem('egress.crt') });
    let received = '';
    inner.on('data', (chunk: Buffer) => (received += chunk.toString()));
    const request = `GET / HTTP/1.1\r\nHost: ${HOST}\r\nAuthorization: Bearer ${placeholder}\r\n\r\n`;
    const answered = async (count: number): Promise<void> => {
      while ((received.match(/HTTP\/1\.1 200/gu) ?? []).length < count) {
        if (inner.destroyed) throw new Error('tunnel closed');
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    await new Promise<void>((resolve) => inner.once('secureConnect', () => resolve()));
    inner.write(request);
    await answered(1);
    await new Promise((resolve) => setTimeout(resolve, 400));
    inner.write(request);
    await answered(2);
    inner.destroy();
  });

  it('ends a tunnel whose next request head does not complete in time', async () => {
    const placeholder = await start({ requestHeadTimeoutMs: 300, keepAliveTimeoutMs: 100 });
    const { socket } = await tunnel();
    const inner = tlsConnect({ socket, servername: HOST, ca: pem('egress.crt') });
    inner.on('error', () => undefined);
    let received = '';
    inner.on('data', (chunk: Buffer) => (received += chunk.toString()));
    await new Promise<void>((resolve) => inner.once('secureConnect', () => resolve()));
    inner.write(`GET / HTTP/1.1\r\nHost: ${HOST}\r\nAuthorization: Bearer ${placeholder}\r\n\r\n`);
    while (!received.includes('HTTP/1.1 200')) await new Promise((r) => setTimeout(r, 20));
    // A head trickled a byte every 100 ms never completes; the deadline does not move.
    const closed = new Promise<void>((resolve) => inner.once('close', () => resolve()));
    const trickle = setInterval(() => inner.write('X'), 100);
    inner.write('GET / HTTP/1.1\r\nX-Slow: ');
    await closed;
    clearInterval(trickle);
  });

  it('refuses a client without a certificate of the egress CA', async () => {
    await start();
    const failed = await new Promise<boolean>((resolve) => {
      const socket = tlsConnect({
        host: '127.0.0.1',
        port: gateway!.port,
        servername: 'localhost',
        ca: pem('egress.crt'),
      });
      socket.once('secureConnect', () => {
        socket.write(`CONNECT ${HOST}:443 HTTP/1.1\r\n\r\n`);
        socket.once('data', (chunk: Buffer) => resolve(!chunk.toString().includes(' 200 ')));
      });
      socket.once('error', () => resolve(true));
      socket.once('close', () => resolve(true));
    });
    expect(failed).toBe(true);
  });
});

describe('HostAdmission', () => {
  // A gateway serves sandboxes for months; without dropping run-out windows, every peer
  // it ever saw would stay in memory.
  it('forgets peers whose minute has run out', () => {
    let now = 0;
    const admission = new HostAdmission(2, () => now);
    for (let peer = 0; peer < 50; peer++) admission.admit(`peer-${peer}`, 'api.example.com');
    expect(admission.peers).toBe(50);
    now = 60_000;
    admission.admit('fresh', 'api.example.com');
    expect(admission.peers).toBe(1);
  });

  it('keeps counting a peer within its minute and starts afresh after it', () => {
    let now = 0;
    const admission = new HostAdmission(2, () => now);
    now = 30_000;
    expect(admission.admit('peer', 'a.example.com')).toBe(true);
    expect(admission.admit('peer', 'b.example.com')).toBe(true);
    now = 60_000;
    // This admission sweeps; the peer's window, opened at 30 s, is still running.
    admission.admit('other', 'a.example.com');
    now = 89_999;
    expect(admission.admit('peer', 'c.example.com')).toBe(false);
    expect(admission.admit('peer', 'a.example.com')).toBe(true);
    now = 90_000;
    expect(admission.admit('peer', 'c.example.com')).toBe(true);
  });
});
