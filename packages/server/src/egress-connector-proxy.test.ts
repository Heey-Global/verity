import { once } from 'node:events';
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import { PLACEHOLDER_UNCOVERED_HEADER } from '@verity/vault';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { runEgressConnector } from '../../../features/verity-sandbox-toolkit/bin/verity-egress-connector.mjs';

const EGRESS_URL = 'https://claude-gateway.internal:9443';
const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (closers.length > 0) await closers.pop()!();
  vi.restoreAllMocks();
});

async function listen(server: Server): Promise<number> {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const sockets = new Set<Socket>();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  closers.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return (server.address() as { port: number }).port;
}

/** A stand-in Safe: records the CONNECT line, answers `status`, then echoes as `safe:`. */
async function fakeSafe(
  status: string,
  header?: string,
): Promise<{ port: number; seen: string[] }> {
  const seen: string[] = [];
  const port = await listen(
    createServer((socket) => {
      let head = '';
      const onData = (chunk: Buffer): void => {
        head += chunk.toString('latin1');
        if (!head.includes('\r\n\r\n')) return;
        socket.off('data', onData);
        seen.push(head.split('\r\n')[0]!);
        const extra = header === undefined ? '' : `${header}\r\n`;
        socket.write(`HTTP/1.1 ${status}\r\n${extra}Content-Length: 0\r\n\r\n`);
        if (!status.startsWith('200')) {
          socket.end();
          return;
        }
        socket.on('data', (data: Buffer) => socket.write(`safe:${data.toString()}`));
      };
      socket.on('data', onData);
    }),
  );
  return { port, seen };
}

/** A stand-in destination reached directly: echoes as `direct:`. */
async function fakeDirect(): Promise<number> {
  return listen(
    createServer((socket) => {
      socket.on('data', (data: Buffer) => socket.write(`direct:${data.toString()}`));
    }),
  );
}

async function connector(options: {
  safePort?: number;
  directPort?: number;
  connectDirect?: (host: string, port: number) => Socket;
}) {
  const connectDirect = vi.fn(
    options.connectDirect ??
      ((): Socket => createConnection({ host: '127.0.0.1', port: options.directPort! })),
  );
  const started = await runEgressConnector({
    port: 0,
    localAuthority: '127.0.0.1:0',
    egressUrl: EGRESS_URL,
    egressAuthority: 'claude-gateway.internal:9443',
    ca: 'ca',
    cert: 'cert',
    key: 'key',
    ...(options.safePort === undefined
      ? {}
      : {
          connectEgress: () => createConnection({ host: '127.0.0.1', port: options.safePort! }),
        }),
    connectDirect,
  });
  closers.push(() => started.close());
  return { port: started.port, connectDirect };
}

/** Opens a tunnel through the connector; resolves with its status line and the socket. */
function tunnel(port: number, target: string): Promise<{ status: string; socket: Socket }> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port }, () => {
      socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`);
    });
    closers.push(async () => {
      socket.destroy();
    });
    let buffered = '';
    const onData = (chunk: Buffer): void => {
      buffered += chunk.toString('latin1');
      const end = buffered.indexOf('\r\n\r\n');
      if (end < 0) return;
      socket.off('data', onData);
      resolve({ status: buffered.split('\r\n')[0]!, socket });
    };
    socket.on('data', onData);
    socket.once('error', reject);
    socket.once('close', () => resolve({ status: buffered.split('\r\n')[0] ?? '', socket }));
  });
}

async function roundTrip(socket: Socket, payload: string): Promise<string> {
  socket.write(payload);
  const [chunk] = (await once(socket, 'data')) as [Buffer];
  return chunk.toString();
}

describe('Sandbox egress connector as HTTPS proxy (ADR 0036)', () => {
  // The Safe is asked first, as the sandbox's authenticated peer; a covered host must
  // go to it and nowhere else, or the placeholder would leave the sandbox unexchanged.
  it('tunnels a host the Safe covers through the Safe', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const safe = await fakeSafe('200 Connection Established');
    const { port, connectDirect } = await connector({ safePort: safe.port });
    const { status, socket } = await tunnel(port, 'API.Example.com:443');
    expect(status).toBe('HTTP/1.1 200 Connection Established');
    expect(safe.seen).toEqual(['CONNECT api.example.com:443 HTTP/1.1']);
    expect(await roundTrip(socket, 'hello')).toBe('safe:hello');
    expect(connectDirect).not.toHaveBeenCalled();
  });

  // Only the Safe's "no placeholder covers this host" sends a tunnel direct, where the
  // project's egress admission applies as to any connection from the sandbox. The mark
  // is the gateway's own, so the two sides cannot drift apart.
  it('goes direct only when the Safe answers that no placeholder covers the host', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const safe = await fakeSafe('403 Forbidden', PLACEHOLDER_UNCOVERED_HEADER);
    const directPort = await fakeDirect();
    const { port, connectDirect } = await connector({ safePort: safe.port, directPort });
    const { status, socket } = await tunnel(port, 'registry.npmjs.org:443');
    expect(status).toBe('HTTP/1.1 200 Connection Established');
    expect(connectDirect).toHaveBeenCalledExactlyOnceWith('registry.npmjs.org', 443);
    expect(await roundTrip(socket, 'hello')).toBe('direct:hello');
  });

  // A destination the Safe cannot serve right now may still be a placeholder's: going
  // direct would send the placeholder to the provider instead of failing closed.
  it('fails the tunnel on any other Safe answer or an unreachable Safe', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const directPort = await fakeDirect();
    for (const [answer, expected] of [
      // A 403 without the Safe's mark says nothing about placeholders.
      ['403 Forbidden', 'HTTP/1.1 403 Refused'],
      ['503 Service Unavailable', 'HTTP/1.1 503 Refused'],
      ['429 Too Many Requests', 'HTTP/1.1 429 Refused'],
      // The Safe refusing the sandbox's identity is no credential the client could send.
      ['407 Proxy Authentication Required', 'HTTP/1.1 502 Bad Gateway'],
      ['302 Found', 'HTTP/1.1 502 Bad Gateway'],
    ] as const) {
      const safe = await fakeSafe(answer);
      const { port, connectDirect } = await connector({ safePort: safe.port, directPort });
      expect((await tunnel(port, 'api.example.com:443')).status).toBe(expected);
      expect(connectDirect).not.toHaveBeenCalled();
    }
    // A Safe that ends the connection without any answer.
    const silent = await listen(createServer((socket) => socket.end()));
    const quiet = await connector({ safePort: silent, directPort });
    expect((await tunnel(quiet.port, 'api.example.com:443')).status).toBe(
      'HTTP/1.1 502 Bad Gateway',
    );
    expect(quiet.connectDirect).not.toHaveBeenCalled();
    const closed = await listen(createServer());
    await closers.pop()!();
    const { port, connectDirect } = await connector({ safePort: closed, directPort });
    expect((await tunnel(port, 'api.example.com:443')).status).toBe('HTTP/1.1 502 Bad Gateway');
    expect(connectDirect).not.toHaveBeenCalled();
  });

  it('sends a port other than 443 direct without asking the Safe', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const safe = await fakeSafe('200 Connection Established');
    const directPort = await fakeDirect();
    const { port, connectDirect } = await connector({ safePort: safe.port, directPort });
    expect((await tunnel(port, 'git.example.com:8443')).status).toBe(
      'HTTP/1.1 200 Connection Established',
    );
    expect(connectDirect).toHaveBeenCalledExactlyOnceWith('git.example.com', 8443);
    expect(safe.seen).toEqual([]);
  });

  // The same process serves model egress: unusable mTLS material must fail the one
  // tunnel, not take the connector down.
  it('fails a tunnel closed when the Safe connection cannot be created', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const directPort = await fakeDirect();
    const connectDirect = vi.fn(() => createConnection({ host: '127.0.0.1', port: directPort }));
    const started = await runEgressConnector({
      port: 0,
      localAuthority: '127.0.0.1:0',
      egressUrl: EGRESS_URL,
      egressAuthority: 'claude-gateway.internal:9443',
      ca: 'ca',
      cert: 'cert',
      key: 'key',
      connectEgress: () => {
        throw new Error('bad secure context');
      },
      connectDirect,
    });
    closers.push(() => started.close());
    expect((await tunnel(started.port, 'api.example.com:443')).status).toBe(
      'HTTP/1.1 502 Bad Gateway',
    );
    expect(connectDirect).not.toHaveBeenCalled();
    expect((await tunnel(started.port, 'git.example.com:8443')).status).toBe(
      'HTTP/1.1 200 Connection Established',
    );
  });

  // Node's HTTP server no longer tracks a socket that became a tunnel; without the
  // connector ending them, one open tunnel would keep a stopping connector alive, and
  // ending them at once would cut a download that the grace exists for.
  it('ends open tunnels when it stops', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const directPort = await fakeDirect();
    const started = await runEgressConnector({
      port: 0,
      localAuthority: '127.0.0.1:0',
      egressUrl: EGRESS_URL,
      egressAuthority: 'claude-gateway.internal:9443',
      ca: 'ca',
      cert: 'cert',
      key: 'key',
      shutdownGraceMs: 400,
      connectDirect: () => createConnection({ host: '127.0.0.1', port: directPort }),
    });
    const { status, socket } = await tunnel(started.port, 'git.example.com:8443');
    expect(status).toBe('HTTP/1.1 200 Connection Established');
    const ended = once(socket, 'close').then(() => Date.now());
    const stoppedAt = Date.now();
    await started.close();
    const endedAt = await ended;
    // A tunnel still at work keeps its grace, as an ordinary request does.
    expect(endedAt - stoppedAt).toBeGreaterThanOrEqual(300);
  });

  it('refuses a malformed tunnel target', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const safe = await fakeSafe('200 Connection Established');
    const { port } = await connector({ safePort: safe.port, directPort: 1 });
    for (const target of ['api.example.com', 'user@api.example.com:443', '[::1]:443', ':443']) {
      expect((await tunnel(port, target)).status).toBe('HTTP/1.1 400 Bad Request');
    }
    expect(safe.seen).toEqual([]);
  });

  // The connector runs as the Runner identity: a direct tunnel must not let a caller
  // reach the sandbox's own loopback under that identity.
  it('never opens a direct tunnel to the sandbox loopback', async () => {
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const local = await fakeDirect();
    const started = await runEgressConnector({
      port: 0,
      localAuthority: '127.0.0.1:0',
      egressUrl: EGRESS_URL,
      egressAuthority: 'claude-gateway.internal:9443',
      ca: 'ca',
      cert: 'cert',
      key: 'key',
    });
    closers.push(() => started.close());
    // `127.1` is no address to the name check and reaches loopback only once resolved.
    for (const target of [
      `127.0.0.1:${String(local)}`,
      `localhost:${String(local)}`,
      `127.1:${String(local)}`,
    ]) {
      expect((await tunnel(started.port, target)).status).toBe('HTTP/1.1 502 Bad Gateway');
    }
  });
});
