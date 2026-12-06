import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDockerChanges,
  createDockerChangeTransport,
  createFrameTail,
  type DockerChangeTransport,
} from './docker-tool-changes.js';
import { createDockerTool } from './docker-tool.js';
import type { DockerRead } from './runtime-diagnostics.js';

const ID = 'a'.repeat(64);
const EXEC = 'e'.repeat(64);
const TOKEN = `ghp_${'a1B2'.repeat(9)}`;

function frame(text: string, stream: 1 | 2 = 1): Buffer {
  const body = Buffer.from(text);
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}

function reader(container: Record<string, unknown>, exec: Record<string, unknown> = {}) {
  const read = vi.fn<DockerRead>(async (path) => ({
    bytes: Buffer.from(
      JSON.stringify(path.startsWith('/exec/') ? exec : { Id: ID, Name: '/runner', ...container }),
    ),
    truncated: false,
  }));
  return read;
}

function transport(overrides: Partial<DockerChangeTransport> = {}) {
  return {
    post: vi.fn<DockerChangeTransport['post']>(async (path) =>
      path.endsWith('/exec')
        ? { status: 201, bytes: Buffer.from(JSON.stringify({ Id: EXEC })) }
        : { status: 204, bytes: Buffer.alloc(0) },
    ),
    execStart: vi.fn<DockerChangeTransport['execStart']>(async (_id, _signal, onChunk) => {
      onChunk(frame(`token ${TOKEN}\n`));
      onChunk(frame('done\n', 2));
      return { ended: true };
    }),
    ...overrides,
  };
}

const running = { State: { Running: true }, Mounts: [] };

describe('verity_docker changing operations', () => {
  it('changes the container the daemon identified, not whatever the name means later', async () => {
    const write = transport();
    const result = await createDockerChanges({ read: reader(running), transport: write })({
      operation: 'restart_container',
      container: 'runner',
    });
    expect(write.post).toHaveBeenCalledWith(`/containers/${ID}/restart?t=10`, undefined, 60_000);
    expect(result).toEqual({ container: 'runner', id: ID, outcome: 'restarted' });
  });

  it('reports a container that was already stopped', async () => {
    const write = transport({ post: vi.fn(async () => ({ status: 304, bytes: Buffer.alloc(0) })) });
    await expect(
      createDockerChanges({ read: reader(running), transport: write })({
        operation: 'stop_container',
        container: 'runner',
      }),
    ).resolves.toMatchObject({ outcome: 'already_stopped' });
  });

  // From a container holding the Safe's state or control volume, a process reads the master
  // key or asks the Safe to release values. The card cannot make that safe, so it is refused.
  it.each([
    ['the Safe gateway', { Destination: '/var/lib/verity-agent-gateway', Name: 'state' }],
    ['the Server', { Destination: '/run/verity-agent-gateway/', Name: 'whatever' }],
    ['a renamed mount', { Destination: '/elsewhere', Name: 'verity_verity-agent-gateway-state' }],
  ])('refuses exec in %s even after approval', async (_label, mount) => {
    const write = transport();
    await expect(
      createDockerChanges({
        read: reader({ State: { Running: true }, Mounts: [mount] }),
        transport: write,
      })({ operation: 'exec', container: 'verity-server', command: ['cat', '/etc/hostname'] }),
    ).rejects.toThrow('exec is refused');
    expect(write.post).not.toHaveBeenCalled();
  });

  it('runs an argument list without a TTY and returns redacted output with its exit code', async () => {
    const write = transport();
    const result = await createDockerChanges({
      read: reader(running, { Running: false, ExitCode: 3 }),
      transport: write,
    })({ operation: 'exec', container: 'runner', command: ['echo', TOKEN] });
    expect(write.post).toHaveBeenCalledWith(
      `/containers/${ID}/exec`,
      expect.objectContaining({ Cmd: ['echo', TOKEN], Tty: false, Privileged: false }),
      10_000,
    );
    expect(result).toMatchObject({ exitCode: 3, running: false, timedOut: false });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect((result as { output: string }).output).toContain('done');
  });

  it('says a timed-out command may still be running', async () => {
    const write = transport({ execStart: vi.fn(async () => ({ ended: false })) });
    const result = await createDockerChanges({
      read: reader(running, { Running: true }),
      transport: write,
    })({ operation: 'exec', container: 'runner', command: ['sleep', '600'], timeoutSeconds: 2 });
    expect(result).toMatchObject({
      exitCode: null,
      running: true,
      timedOut: true,
      timeoutSeconds: 2,
    });
  });

  it('refuses changes without the Docker socket and on a Server without them', async () => {
    await expect(
      createDockerChanges({ read: reader(running), transport: undefined })({
        operation: 'start_container',
        container: 'runner',
      }),
    ).rejects.toThrow('need the Docker socket');
    expect(createDockerChangeTransport('http://127.0.0.1:2375')).toBeUndefined();
    await expect(
      createDockerTool({ read: reader(running) })({ operation: 'stop_container', container: 'x' }),
    ).rejects.toThrow('cannot change containers');
  });

  it('keeps the newest output of a stream split across chunks', () => {
    const tail = createFrameTail(16);
    const stream = Buffer.concat([frame('first line\n'), frame('second\n'), frame('third\n')]);
    for (let offset = 0; offset < stream.length; offset += 5)
      tail.push(stream.subarray(offset, offset + 5));
    expect(tail.result()).toEqual({ text: 'third\n', dropped: true });
  });
});

describe('the Docker socket transport for changes', () => {
  let server: Server | undefined;
  let dir: string | undefined;
  afterEach(async () => {
    server?.closeAllConnections();
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    if (dir) rmSync(dir, { recursive: true, force: true });
    server = undefined;
    dir = undefined;
  });

  async function daemon(handler: Parameters<typeof createServer>[1]) {
    dir = mkdtempSync(join(tmpdir(), 'vdt-'));
    const socket = join(dir, 'd.sock');
    server = createServer(handler);
    await new Promise<void>((resolve) => server!.listen(socket, resolve));
    return createDockerChangeTransport(`unix://${socket}`)!;
  }

  it('posts only fixed paths and streams exec output until it ends', async () => {
    const seen: string[] = [];
    const write = await daemon((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      if (req.url?.endsWith('/start') && req.url.startsWith('/exec/')) {
        res.writeHead(200, { 'Content-Type': 'application/vnd.docker.raw-stream' });
        res.end(Buffer.concat([frame('hello\n'), frame('world\n')]));
        return;
      }
      res.writeHead(204).end();
    });
    await expect(write.post(`/containers/${ID}/restart?t=10`, undefined, 5_000)).resolves.toEqual({
      status: 204,
      bytes: Buffer.alloc(0),
    });
    await expect(write.post('/containers/create', {}, 5_000)).rejects.toThrow('write path');
    await expect(write.post(`/containers/${ID}/exec?x=1`, {}, 5_000)).rejects.toThrow();
    const tail = createFrameTail();
    const outcome = await write.execStart(EXEC, AbortSignal.timeout(5_000), (chunk) =>
      tail.push(chunk),
    );
    expect(outcome).toEqual({ ended: true });
    expect(tail.result().text).toBe('hello\nworld\n');
    expect(seen).toEqual([`POST /containers/${ID}/restart?t=10`, `POST /exec/${EXEC}/start`]);
  });

  it('stops waiting at the deadline', async () => {
    const write = await daemon((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/vnd.docker.raw-stream' });
      res.write(frame('still going\n'));
    });
    const chunks: Buffer[] = [];
    await expect(
      write.execStart(EXEC, AbortSignal.timeout(200), (chunk) => chunks.push(chunk)),
    ).resolves.toEqual({ ended: false });
    expect(Buffer.concat(chunks).length).toBeGreaterThan(0);
  });
});
