import { describe, expect, it, vi } from 'vitest';
import { createDockerTool, createServerDockerTool } from './docker-tool.js';
import { demultiplexDockerLogs } from './docker-tool-output.js';
import {
  DOCKER_CHANGE_OPERATIONS,
  DOCKER_READ_OPERATIONS,
  dockerToolRequestSchema,
} from './docker-tool-request.js';
import { DockerDiagnosticReadError, type DockerRead } from './runtime-diagnostics.js';
import { ControlPlaneSessionToolError } from './session-handoff-tool.js';

const TOKEN = `ghp_${'a1B2'.repeat(9)}`;
const NOW = Date.parse('2026-12-06T12:00:00Z');

function reader(responses: Record<string, unknown>): DockerRead & { paths: string[] } {
  const paths: string[] = [];
  const read = (async (path: string) => {
    paths.push(path);
    const key = Object.keys(responses).find((prefix) => path.startsWith(prefix));
    if (key === undefined) throw new DockerDiagnosticReadError(404);
    const value = responses[key];
    if (value instanceof Error) throw value;
    const bytes = Buffer.isBuffer(value)
      ? value
      : Buffer.from(typeof value === 'string' ? value : JSON.stringify(value));
    return { bytes, truncated: false };
  }) as DockerRead & { paths: string[] };
  read.paths = paths;
  return read;
}

function frame(stream: 1 | 2, text: string): Buffer {
  const body = Buffer.from(text);
  const header = Buffer.alloc(8);
  header[0] = stream;
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}

describe('verity_docker', () => {
  // A standing read grant covers DOCKER_READ_OPERATIONS. An operation added to the schema
  // fails here until someone decides whether it reads; a derived list would let a restart
  // slip under that grant without anyone choosing it.
  it('classifies every operation it offers', () => {
    for (const option of dockerToolRequestSchema.options) {
      const operation = option.shape.operation.value;
      // Exactly one class: a change listed as a read would ride the session's read grant.
      expect([
        DOCKER_READ_OPERATIONS.has(operation),
        DOCKER_CHANGE_OPERATIONS.has(operation),
      ]).toEqual(expect.arrayContaining([true, false]));
    }
  });

  it('returns environment names without their values', async () => {
    const read = reader({
      '/containers/verity-server/json': {
        Id: 'abc',
        Name: '/verity-server',
        Path: 'node',
        Args: ['server.js', `--token=${TOKEN}`],
        Config: {
          Image: 'ghcr.io/verity/server:1',
          Env: ['DATABASE_URL=postgres://verity:hunter2@db/verity', `GITHUB_TOKEN=${TOKEN}`],
          Labels: { 'verity.role': 'server', leaked: TOKEN },
        },
        State: { Status: 'running', Running: true, ExitCode: 0 },
        HostConfig: { Runtime: 'runc', Privileged: false },
        Mounts: [{ Type: 'volume', Name: 'data', Destination: '/data', RW: true }],
      },
    });
    const result = await createDockerTool({ read })({
      operation: 'inspect_container',
      container: 'verity-server',
    });
    const serialized = JSON.stringify(result);
    expect(result).toMatchObject({
      name: 'verity-server',
      environment: ['DATABASE_URL', 'GITHUB_TOKEN'],
      mounts: [{ type: 'volume', source: 'data', destination: '/data', readOnly: false }],
      labels: { 'verity.role': 'server', leaked: '[value omitted]' },
    });
    // The whole point of the projection: neither the value nor a credential elsewhere survives.
    expect(serialized).not.toContain('hunter2');
    expect(serialized).not.toContain(TOKEN);
  });

  it('demultiplexes, redacts and bounds logs to whole newest lines', async () => {
    const old = 'x'.repeat(70 * 1024);
    const read = reader({
      '/containers/runner/logs': Buffer.concat([
        frame(1, `${old}\n`),
        frame(2, `Authorization: Bearer ${TOKEN}\n`),
        frame(1, 'ready\n'),
      ]),
    });
    const result = (await createDockerTool({ read })({
      operation: 'read_logs',
      container: 'runner',
      tail: 50,
    })) as { logs: string; truncated: boolean };
    expect(read.paths[0]).toContain('tail=50');
    expect(result.truncated).toBe(true);
    expect(result.logs).not.toContain('x'.repeat(10));
    expect(result.logs).not.toContain(TOKEN);
    expect(result.logs).toContain('ready');
  });

  // The daemon prefixes every line with its timestamp. A redaction pattern anchored at the
  // start of a line would miss every credential behind that prefix.
  it('redacts timestamped lines as the daemon sends them', async () => {
    const read = reader({
      '/containers/runner/logs': frame(
        1,
        '2026-12-06T11:59:59.123456789Z API_TOKEN=plain-value-123\n2026-12-06T12:00:00Z ok\n',
      ),
    });
    const result = (await createDockerTool({ read })({
      operation: 'read_logs',
      container: 'runner',
    })) as { logs: string };
    expect(result.logs).not.toContain('plain-value-123');
    expect(result.logs).toContain('2026-12-06T11:59:59.123456789Z [REDACTED');
    expect(result.logs).toContain('2026-12-06T12:00:00Z ok');
  });

  it('drops a single line too long to keep whole instead of cutting into it', async () => {
    const read = reader({
      '/containers/runner/logs': frame(1, 'x'.repeat(70 * 1024)),
    });
    const result = (await createDockerTool({ read })({
      operation: 'read_logs',
      container: 'runner',
    })) as { logs: string; truncated: boolean };
    expect(result).toMatchObject({ logs: '', truncated: true });
  });

  it('reads plain log streams of containers with a TTY unchanged', () => {
    expect(demultiplexDockerLogs(Buffer.from('plain line\n'))).toBe('plain line\n');
  });

  it('rejects container references that could change the daemon path', async () => {
    const read = reader({});
    const tool = createDockerTool({ read });
    for (const container of ['../images/json', 'a/b', 'name?all=1', '']) {
      await expect(tool({ operation: 'inspect_container', container })).rejects.toThrow();
    }
    expect(read.paths).toEqual([]);
  });

  it('explains a missing container and an oversized answer', async () => {
    const tool = createDockerTool({
      read: reader({ '/containers/big/logs': new DockerDiagnosticReadError('too_large') }),
    });
    await expect(tool({ operation: 'read_stats', container: 'gone' })).rejects.toThrow(
      'No such container',
    );
    await expect(tool({ operation: 'read_logs', container: 'big' })).rejects.toThrow(
      'more than 512 KiB',
    );
    const unreachable = createDockerTool({
      read: () => Promise.reject(new TypeError('fetch failed')),
    });
    await expect(unreachable({ operation: 'list_images' })).rejects.toThrow(
      'Docker could not be reached',
    );
    // Only an operation that names a container can be missing one.
    await expect(tool({ operation: 'list_images' })).rejects.toThrow('status 404');
  });

  it('bounds the event window and keeps the newest events', async () => {
    const lines = Array.from({ length: 300 }, (_, index) =>
      JSON.stringify({
        Action: index === 299 ? `exec_start: sh -c echo ${TOKEN}` : 'start',
        timeNano: (NOW - 1000 + index) * 1e6,
        Actor: { ID: `id${index}`, Attributes: { name: 'runner' } },
      }),
    ).join('\n');
    const read = reader({ '/events': lines });
    const tool = createDockerTool({ read, now: () => NOW });
    const result = (await tool({ operation: 'list_events', container: 'runner' })) as {
      truncated: boolean;
      events: { id: string; action: string }[];
    };
    expect(result.truncated).toBe(true);
    expect(result.events).toHaveLength(256);
    expect(result.events.at(-1)?.id).toBe('id299');
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    await expect(
      tool({
        operation: 'list_events',
        window: { since: '2026-12-04T00:00:00Z', until: '2026-12-06T00:00:00Z' },
      }),
    ).rejects.toThrow(ControlPlaneSessionToolError);
  });

  it('ends an event window at the present, where the daemon answers at once', async () => {
    const read = reader({ '/events': '' });
    await createDockerTool({ read, now: () => NOW })({
      operation: 'list_events',
      window: { since: '2026-12-06T11:00:00Z', until: '2026-12-06T12:00:30Z' },
    });
    expect(new URLSearchParams(read.paths[0]!.split('?')[1]).get('until')).toBe(String(NOW / 1000));
  });

  it('checks the Control caller again before it reaches the daemon', async () => {
    const dockerTool = vi.fn(async () => ({ containers: [] }));
    const authorizeCaller = vi.fn(async () => {
      throw new ControlPlaneSessionToolError('Not a Control session');
    });
    const tool = createServerDockerTool({ dockerTool }, {
      authorizeCaller,
    } as unknown as Parameters<typeof createServerDockerTool>[1]);
    await expect(
      tool({ projectId: 'p', sessionId: 's', request: { operation: 'list_containers' } }),
    ).rejects.toThrow('Not a Control session');
    expect(dockerTool).not.toHaveBeenCalled();
  });

  it('says so when the Server has no Docker daemon', async () => {
    const tool = createServerDockerTool({}, {
      authorizeCaller: async () => undefined,
    } as unknown as Parameters<typeof createServerDockerTool>[1]);
    await expect(
      tool({ projectId: 'p', sessionId: 's', request: { operation: 'list_images' } }),
    ).rejects.toThrow('Docker is not configured');
  });
});
