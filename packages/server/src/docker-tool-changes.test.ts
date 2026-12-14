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
import { DockerDiagnosticReadError, type DockerRead } from './runtime-diagnostics.js';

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

function reader(
  container: Record<string, unknown>,
  exec: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
) {
  return vi.fn<DockerRead>(async (path) => ({
    bytes: Buffer.from(
      JSON.stringify(
        path.startsWith('/exec/')
          ? exec
          : (Object.entries(extra).find(([prefix]) => path.startsWith(prefix))?.[1] ??
              (path === '/info' || path.startsWith('/volumes/')
                ? {}
                : path.startsWith('/containers/json')
                  ? []
                  : { Id: ID, Name: '/runner', ...container })),
      ),
    ),
    truncated: false,
  }));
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

function tool(read: DockerRead, write: DockerChangeTransport | undefined) {
  return createDockerTool({
    read,
    changes: createDockerChanges({
      transport: write,
      writableBindRoots: ['/srv/verity/worktrees'],
      settleMs: 1,
    }),
  });
}

describe('verity_docker changing operations', () => {
  it('changes the container the daemon identified, not whatever the name means later', async () => {
    const write = transport();
    const result = await tool(
      reader(running),
      write,
    )({
      operation: 'restart_container',
      container: 'runner',
    });
    expect(write.post).toHaveBeenCalledWith(`/containers/${ID}/restart?t=10`, undefined, 60_000);
    expect(result).toEqual({ container: 'runner', id: ID, outcome: 'restarted' });
  });

  it('reports a container that was already stopped', async () => {
    const write = transport({ post: vi.fn(async () => ({ status: 304, bytes: Buffer.alloc(0) })) });
    await expect(
      tool(reader(running), write)({ operation: 'stop_container', container: 'runner' }),
    ).resolves.toMatchObject({ outcome: 'already_stopped' });
  });

  it('refuses exec in a container whose namespace any other container joined', async () => {
    const holder = 'b'.repeat(64);
    const read = reader(
      running,
      {},
      {
        '/containers/json': [{ Id: holder, Mounts: [] }],
        [`/containers/${holder}/json`]: {
          HostConfig: { NetworkMode: `container:${ID.slice(0, 8)}` },
        },
      },
    );
    const write = transport();
    await expect(
      tool(read, write)({ operation: 'exec', container: 'runner', command: ['ps'] }),
    ).rejects.toThrow("another container shares this container's namespace");
    expect(write.post).not.toHaveBeenCalled();
  });

  it("refuses exec in a container that can reach the Server's own daemon socket", async () => {
    const write = transport();
    const desktop = createDockerTool({
      read: reader({
        State: { Running: true },
        Mounts: [{ Type: 'bind', Source: '/home/dev', Destination: '/h', RW: false }],
      }),
      changes: createDockerChanges({
        transport: write,
        daemonSocket: '/home/dev/.docker/desktop/docker.sock',
      }),
    });
    await expect(
      desktop({ operation: 'exec', container: 'runner', command: ['ls'] }),
    ).rejects.toThrow('exec is refused');
    expect(write.post).not.toHaveBeenCalled();
  });

  // Verity's services hold passwords in their environment that no pattern recognises.
  it.each([
    ['a Verity component', { 'verity.component': 'public-preview-connector' }, undefined],
    ['the database of its deployment', { 'com.docker.compose.project': 'verity' }, 'verity'],
    [
      'a compose service while the Server cannot find itself',
      { 'com.docker.compose.project': 'shop' },
      null,
    ],
  ])('refuses exec in %s', async (_label, labels, serverProject) => {
    const write = transport();
    const docker = createDockerTool({
      read: reader(
        { State: { Running: true }, Mounts: [], Config: { Labels: labels } },
        {},
        {
          '/containers/json':
            serverProject === null
              ? []
              : [
                  {
                    Id: 'c'.repeat(64),
                    Names: ['/verity'],
                    Labels: { 'com.docker.compose.project': serverProject ?? 'verity' },
                  },
                ],
        },
      ),
      changes: createDockerChanges({ transport: write, selfContainer: 'verity' }),
    });
    await expect(
      docker({ operation: 'exec', container: 'target', command: ['env'] }),
    ).rejects.toThrow("one of Verity's own services");
    expect(write.post).not.toHaveBeenCalled();
  });

  it("refuses exec in an outside container that mounts a Verity service's volume", async () => {
    const write = transport();
    await expect(
      createDockerTool({
        read: reader(
          {
            State: { Running: true },
            Mounts: [{ Type: 'volume', Name: 'verity_pgdata', Destination: '/data', RW: false }],
          },
          {},
          {
            '/containers/json': [
              {
                Id: 'c'.repeat(64),
                Names: ['/verity'],
                Labels: { 'com.docker.compose.project': 'verity' },
              },
              {
                Id: 'd'.repeat(64),
                Labels: { 'com.docker.compose.project': 'verity' },
                Mounts: [
                  { Type: 'volume', Name: 'verity_pgdata', Destination: '/var/lib/postgresql' },
                ],
              },
            ],
          },
        ),
        changes: createDockerChanges({ transport: write, selfContainer: 'verity' }),
      })({ operation: 'exec', container: 'outside', command: ['ls'] }),
    ).rejects.toThrow('exec is refused');
    expect(write.post).not.toHaveBeenCalled();
  });

  it("refuses exec in an outside container that binds a Verity service's host path", async () => {
    const write = transport();
    await expect(
      createDockerTool({
        read: reader(
          {
            State: { Running: true },
            Mounts: [{ Type: 'bind', Source: '/srv/verity/pg', Destination: '/data', RW: false }],
          },
          {},
          {
            '/containers/json': [
              {
                Id: 'c'.repeat(64),
                Names: ['/verity'],
                Labels: { 'com.docker.compose.project': 'verity' },
              },
              {
                Id: 'd'.repeat(64),
                Labels: { 'com.docker.compose.project': 'verity' },
                Mounts: [
                  { Type: 'bind', Source: '/srv/verity/pg', Destination: '/var/lib/postgresql' },
                ],
              },
            ],
          },
        ),
        changes: createDockerChanges({ transport: write, selfContainer: 'verity' }),
      })({ operation: 'exec', container: 'outside', command: ['ls'] }),
    ).rejects.toThrow("a host path one of Verity's services uses");
    expect(write.post).not.toHaveBeenCalled();
  });

  // The project label alone must not open Verity's data: only the subpath Verity hands out.
  it('refuses exec in a labelled sandbox that mounts a whole Verity volume', async () => {
    const write = transport();
    await expect(
      createDockerTool({
        read: reader(
          {
            State: { Running: true },
            Config: { Labels: { 'verity.project-id': 'p1' } },
            Mounts: [{ Type: 'volume', Name: 'verity_pgdata', Destination: '/data' }],
          },
          {},
          {
            '/containers/json': [
              {
                Id: 'c'.repeat(64),
                Names: ['/verity'],
                Labels: { 'com.docker.compose.project': 'verity' },
              },
              {
                Id: 'd'.repeat(64),
                Labels: { 'com.docker.compose.project': 'verity' },
                Mounts: [
                  { Type: 'volume', Name: 'verity_pgdata', Destination: '/var/lib/postgresql' },
                ],
              },
            ],
          },
        ),
        changes: createDockerChanges({ transport: write, selfContainer: 'verity' }),
      })({ operation: 'exec', container: 'sandbox', command: ['ls'] }),
    ).rejects.toThrow('exec is refused');
    expect(write.post).not.toHaveBeenCalled();
  });

  it('refuses exec in a sandbox that also mounts the whole of a subpath volume', async () => {
    const write = transport();
    await expect(
      createDockerTool({
        read: reader(
          {
            State: { Running: true },
            Config: { Labels: { 'verity.project-id': 'p1' } },
            HostConfig: {
              Mounts: [
                {
                  Type: 'volume',
                  Source: 'verity-data',
                  VolumeOptions: { Subpath: 'projects/p1' },
                },
              ],
              Binds: ['verity-data:/all'],
            },
            Mounts: [{ Type: 'volume', Name: 'verity-data', Destination: '/work' }],
          },
          {},
          {
            '/containers/json': [
              {
                Id: 'c'.repeat(64),
                Names: ['/verity'],
                Labels: { 'com.docker.compose.project': 'verity' },
                Mounts: [{ Type: 'volume', Name: 'verity-data', Destination: '/var/lib/verity' }],
              },
            ],
          },
        ),
        changes: createDockerChanges({ transport: write, selfContainer: 'verity' }),
      })({ operation: 'exec', container: 'sandbox', command: ['ls'] }),
    ).rejects.toThrow('exec is refused');
    expect(write.post).not.toHaveBeenCalled();
  });

  it("keeps exec in a project sandbox on a subpath of Verity's data volume", async () => {
    await expect(
      createDockerTool({
        read: reader(
          {
            State: { Running: true },
            Config: { Labels: { 'verity.project-id': 'p1' } },
            HostConfig: {
              Mounts: [
                {
                  Type: 'volume',
                  Source: 'verity-data',
                  VolumeOptions: { Subpath: 'projects/p1' },
                },
              ],
            },
            Mounts: [{ Type: 'volume', Name: 'verity-data', Destination: '/work' }],
          },
          { Running: false, ExitCode: 0 },
          {
            '/containers/json': [
              {
                Id: 'c'.repeat(64),
                Names: ['/verity'],
                Labels: { 'com.docker.compose.project': 'verity' },
                Mounts: [{ Type: 'volume', Name: 'verity-data', Destination: '/var/lib/verity' }],
              },
            ],
          },
        ),
        changes: createDockerChanges({ transport: transport(), selfContainer: 'verity' }),
      })({ operation: 'exec', container: 'sandbox', command: ['ls'] }),
    ).resolves.toMatchObject({ exitCode: 0 });
  });

  it('keeps exec in another compose project and in project sandboxes', async () => {
    for (const labels of [
      { 'com.docker.compose.project': 'shop' },
      { 'verity.project-id': 'p1' },
    ]) {
      await expect(
        createDockerTool({
          read: reader(
            { State: { Running: true }, Mounts: [], Config: { Labels: labels } },
            { Running: false, ExitCode: 0 },
            {
              '/containers/json': [
                {
                  Id: 'c'.repeat(64),
                  Names: ['/verity'],
                  Labels: { 'com.docker.compose.project': 'verity' },
                },
              ],
            },
          ),
          changes: createDockerChanges({ transport: transport(), selfContainer: 'verity' }),
        })({ operation: 'exec', container: 'target', command: ['ls'] }),
      ).resolves.toMatchObject({ exitCode: 0 });
    }
  });

  it("follows the Server's socket directory to its host path", async () => {
    const write = transport();
    const server = 'c'.repeat(64);
    const desktop = createDockerTool({
      read: reader(
        {
          State: { Running: true },
          Mounts: [{ Type: 'bind', Source: '/srv/engine', Destination: '/e', RW: false }],
        },
        {},
        {
          '/containers/json': [
            {
              Id: server,
              Names: ['/verity'],
              Mounts: [{ Type: 'bind', Source: '/srv/engine', Destination: '/engine' }],
            },
          ],
        },
      ),
      changes: createDockerChanges({
        transport: write,
        daemonSocket: '/engine/docker.sock',
        selfContainer: 'verity',
      }),
    });
    await expect(
      desktop({ operation: 'exec', container: 'runner', command: ['ls'] }),
    ).rejects.toThrow('exec is refused');
    expect(write.post).not.toHaveBeenCalled();
  });

  it('refuses to stop the Server it runs in, with or without the Safe', async () => {
    const write = transport();
    const self = createDockerTool({
      read: reader(running),
      changes: createDockerChanges({ transport: write, selfContainer: ID.slice(0, 12) }),
    });
    await expect(self({ operation: 'stop_container', container: 'verity' })).rejects.toThrow(
      'would stop Verity itself',
    );
    expect(write.post).not.toHaveBeenCalled();
  });

  it('refuses to stop the Server or the Safe but still restarts them', async () => {
    const server = {
      State: { Running: true },
      Mounts: [{ Destination: '/run/verity-agent-gateway' }],
    };
    const write = transport();
    await expect(
      tool(reader(server), write)({ operation: 'stop_container', container: 'verity-server' }),
    ).rejects.toThrow('would stop Verity itself');
    expect(write.post).not.toHaveBeenCalled();
    await expect(
      tool(reader(server), write)({ operation: 'restart_container', container: 'verity-server' }),
    ).resolves.toMatchObject({ outcome: 'restarted' });
  });

  it('says a change that timed out may still take effect', async () => {
    const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    const write = transport({ post: vi.fn(() => Promise.reject(timeout)) });
    await expect(
      tool(reader(running), write)({ operation: 'restart_container', container: 'runner' }),
    ).rejects.toThrow('may still be changing');
  });

  // From these containers a command reaches the master key, asks the Safe to release values,
  // or becomes host root and reads the Safe's volume. The card cannot make that safe.
  it.each([
    ['the Safe gateway', { Mounts: [{ Destination: '/var/lib/verity-agent-gateway' }] }],
    ['the Server', { Mounts: [{ Destination: '/run/verity-agent-gateway/' }] }],
    ['a renamed volume', { Mounts: [{ Destination: '/x', Name: 'v_verity-agent-gateway-state' }] }],
    [
      'a bind of the volume',
      {
        Mounts: [
          {
            Type: 'bind',
            Source: '/var/lib/docker/volumes/verity-agent-gateway-state/_data',
            Destination: '/data',
          },
        ],
      },
    ],
    [
      'a Docker socket holder',
      { Mounts: [{ Type: 'bind', Source: '/var/run/docker.sock', Destination: '/s/docker.sock' }] },
    ],
    ['the host root', { Mounts: [{ Type: 'bind', Source: '/', Destination: '/host', RW: false }] }],
    ['a privileged container', { HostConfig: { Privileged: true } }],
    ['a host-PID container', { HostConfig: { PidMode: 'host' } }],
    ['a container with SYS_ADMIN', { HostConfig: { CapAdd: ['CAP_SYS_ADMIN'] } }],
    [
      'a parent of Docker storage',
      { Mounts: [{ Type: 'bind', Source: '/var', Destination: '/v', RW: false }] },
    ],
    [
      'a runtime directory',
      { Mounts: [{ Type: 'bind', Source: '/run/containerd', Destination: '/c', RW: false }] },
    ],
    [
      'a containerd socket',
      { Mounts: [{ Type: 'bind', Source: '/x/containerd.sock', Destination: '/c', RW: false }] },
    ],
    [
      'a moved data root',
      { Mounts: [{ Type: 'bind', Source: '/data', Destination: '/d', RW: false }] },
    ],
    ['a namespace of another container', { HostConfig: { PidMode: 'container:verity-server' } }],
    ['the host user namespace', { HostConfig: { UsernsMode: 'host' } }],
    ['host devices', { HostConfig: { Devices: [{ PathOnHost: '/dev/sda' }] } }],
    ['device rules', { HostConfig: { DeviceCgroupRules: ['b *:* rwm'] } }],
    [
      "a parent of the Safe's host bind",
      { Mounts: [{ Type: 'bind', Source: '/srv', Destination: '/s', RW: false }] },
    ],
    [
      "the directory of the daemon's socket",
      { Mounts: [{ Type: 'bind', Source: '/srv/engine', Destination: '/e', RW: false }] },
    ],
    [
      'a writable bind of /etc',
      { Mounts: [{ Type: 'bind', Source: '/etc', Destination: '/e', RW: true }] },
    ],
    [
      'a writable bind beside the worktrees',
      {
        Mounts: [
          { Type: 'bind', Source: '/srv/verity/worktrees-old', Destination: '/w', RW: true },
        ],
      },
    ],
    ['writable kernel settings', { HostConfig: { SecurityOpt: ['systempaths=unconfined'] } }],
    ['no seccomp profile', { HostConfig: { SecurityOpt: ['seccomp=unconfined'] } }],
    ['no SELinux label', { HostConfig: { SecurityOpt: ['label=disable'] } }],
    [
      'an overlay volume',
      { Mounts: [{ Type: 'volume', Name: 'layers', Destination: '/l', RW: false }] },
    ],
    [
      'a plugin volume',
      { Mounts: [{ Type: 'volume', Name: 'remote', Destination: '/r', RW: false }] },
    ],
    [
      'a network share volume',
      { Mounts: [{ Type: 'volume', Name: 'share', Destination: '/s', RW: false }] },
    ],
    [
      'a read-only volume on a host disk',
      { Mounts: [{ Type: 'volume', Name: 'disk', Destination: '/d', RW: false }] },
    ],
    [
      'cleared read-only paths',
      { HostConfig: { ReadonlyPaths: [], MaskedPaths: ['/proc/kcore'] } },
    ],
    ['cleared masked paths', { HostConfig: { ReadonlyPaths: ['/proc/sys'], MaskedPaths: [] } }],
    [
      'the host process tree',
      { Mounts: [{ Type: 'bind', Source: '/proc', Destination: '/host/proc', RW: false }] },
    ],
    ['a shared IPC namespace', { HostConfig: { IpcMode: 'container:verity-agent-gateway' } }],
    ['tracing capabilities', { HostConfig: { CapAdd: ['BPF', 'PERFMON'] } }],
    ['network administration', { HostConfig: { CapAdd: ['net_admin'] } }],
    [
      "the Safe's volume under another name",
      { Mounts: [{ Type: 'volume', Name: 'custom_safe', Destination: '/x' }] },
    ],
    ['the host network', { HostConfig: { NetworkMode: 'host' } }],
    ['the Server network', { HostConfig: { NetworkMode: 'container:verity-server' } }],
    [
      'a volume that rbinds Docker storage',
      { Mounts: [{ Type: 'volume', Name: 'storage', Destination: '/s' }] },
    ],
    [
      'a volume that binds the host root',
      {
        Mounts: [
          {
            Type: 'volume',
            Name: 'rootfs',
            Source: '/var/lib/docker/volumes/rootfs/_data',
            Destination: '/r',
          },
        ],
      },
    ],
  ])('refuses exec in %s even after approval', async (_label, container) => {
    const write = transport();
    await expect(
      tool(
        reader(
          { State: { Running: true }, Mounts: [], ...container },
          {},
          {
            '/info': { DockerRootDir: '/data/docker' },
            '/containers/json': [
              { Mounts: [{ Name: 'custom_safe', Destination: '/var/lib/verity-agent-gateway' }] },
              {
                Mounts: [
                  {
                    Type: 'bind',
                    Source: '/srv/verity/safe',
                    Destination: '/run/verity-agent-gateway',
                  },
                  {
                    Type: 'bind',
                    Source: '/srv/engine/docker.sock',
                    Destination: '/var/run/docker.sock',
                  },
                ],
              },
            ],
            '/volumes/rootfs': { Options: { type: 'none', o: 'bind', device: '/' } },
            '/volumes/disk': { Options: { type: 'ext4', device: '/dev/sda1' } },
            '/volumes/layers': {
              Driver: 'local',
              Options: { type: 'overlay', o: 'lowerdir=/,upperdir=/u' },
            },
            '/volumes/remote': { Driver: 'some-plugin', Options: null },
            '/volumes/share': {
              Driver: 'local',
              Options: { type: 'cifs', device: '//nas/backup', o: 'username=x' },
            },
            '/volumes/storage': {
              Options: { type: 'none', o: 'rbind', device: '/var/lib/docker' },
            },
          },
        ),
        write,
      )({
        operation: 'exec',
        container: 'target',
        command: ['cat', '/etc/hostname'],
      }),
    ).rejects.toThrow('exec is refused');
    expect(write.post).not.toHaveBeenCalled();
  });

  // The rule must not lock out the containers diagnosis needs: project sandboxes mount their
  // worktree and named volumes, which lie outside every protected place.
  it('runs exec in a project container with its worktree and a named volume', async () => {
    const write = transport();
    await expect(
      tool(
        reader(
          {
            State: { Running: true },
            Mounts: [
              { Type: 'bind', Source: '/srv/verity/worktrees/p1', Destination: '/workspace' },
              {
                Type: 'volume',
                Name: 'cache',
                Source: '/var/lib/docker/volumes/cache/_data',
                Destination: '/c',
              },
            ],
          },
          { Running: false, ExitCode: 0 },
          { '/volumes/cache': { Options: null } },
        ),
        write,
      )({ operation: 'exec', container: 'runner', command: ['ls'] }),
    ).resolves.toMatchObject({ exitCode: 0 });
  });

  // cgroup v1 hosts report the host cgroup namespace for every container by default.
  it('keeps exec where the host cgroup namespace is only the platform default', async () => {
    await expect(
      tool(
        reader(
          { State: { Running: true }, Mounts: [], HostConfig: { CgroupnsMode: 'host' } },
          { Running: false, ExitCode: 0 },
        ),
        transport(),
      )({ operation: 'exec', container: 'runner', command: ['id'] }),
    ).resolves.toMatchObject({ exitCode: 0 });
  });

  it('keeps the default capabilities, however they are spelled', async () => {
    await expect(
      tool(
        reader(
          { State: { Running: true }, Mounts: [], HostConfig: { CapAdd: ['chown', 'CAP_KILL'] } },
          { Running: false, ExitCode: 0 },
        ),
        transport(),
      )({ operation: 'exec', container: 'runner', command: ['id'] }),
    ).resolves.toMatchObject({ exitCode: 0 });
  });

  it('refuses exec when the daemon does not list its containers', async () => {
    const write = transport();
    await expect(
      tool(
        reader(running, {}, { '/containers/json': { message: 'unexpected' } }),
        write,
      )({
        operation: 'exec',
        container: 'runner',
        command: ['ls'],
      }),
    ).rejects.toThrow('could not check what runner can reach');
    expect(write.post).not.toHaveBeenCalled();
  });

  it('refuses exec when it cannot check what the container reaches', async () => {
    const read = vi.fn<DockerRead>(async (path) => {
      if (path.startsWith('/volumes/')) throw new DockerDiagnosticReadError(404);
      return {
        bytes: Buffer.from(
          JSON.stringify(
            path === '/info'
              ? {}
              : path.startsWith('/containers/json')
                ? []
                : {
                    Id: ID,
                    Name: '/runner',
                    State: { Running: true },
                    Mounts: [{ Type: 'volume', Name: 'gone', Destination: '/g' }],
                  },
          ),
        ),
        truncated: false,
      };
    });
    const write = transport();
    await expect(
      tool(read, write)({ operation: 'exec', container: 'runner', command: ['ls'] }),
    ).rejects.toThrow('Docker refused to describe /volumes/gone (status 404).');
    expect(write.post).not.toHaveBeenCalled();
  });

  it('runs an argument list without a TTY and returns redacted output with its exit code', async () => {
    const write = transport();
    const result = await tool(
      reader(running, { Running: false, ExitCode: 3 }),
      write,
    )({
      operation: 'exec',
      container: 'runner',
      command: ['echo', TOKEN],
    });
    expect(write.post).toHaveBeenCalledWith(
      `/containers/${ID}/exec`,
      expect.objectContaining({ Cmd: ['echo', TOKEN], Tty: false, Privileged: false }),
      10_000,
    );
    expect(result).toMatchObject({ exitCode: 3, running: false, timedOut: false });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect((result as { output: string }).output).toContain('done');
  });

  it('waits briefly for the daemon to report an ended command as finished', async () => {
    const states = [{ Running: true }, { Running: true }, { Running: false, ExitCode: 0 }];
    const read = vi.fn<DockerRead>(async (path) => ({
      bytes: Buffer.from(
        JSON.stringify(
          path.startsWith('/exec/')
            ? states.shift()
            : path.startsWith('/containers/json')
              ? []
              : { Id: ID, ...running },
        ),
      ),
      truncated: false,
    }));
    await expect(
      tool(read, transport())({ operation: 'exec', container: 'runner', command: ['true'] }),
    ).resolves.toMatchObject({ exitCode: 0, running: false, timedOut: false });
  });

  it('drops a line the deadline cut off before redacting', async () => {
    const write = transport({
      execStart: vi.fn(async (_id: string, _signal: AbortSignal, onChunk: (c: Buffer) => void) => {
        onChunk(frame('ready\ntoken ghp_abc'));
        return { ended: false };
      }),
    });
    const result = await tool(
      reader(running, { Running: true }),
      write,
    )({
      operation: 'exec',
      container: 'runner',
      command: ['sh'],
    });
    expect(result).toMatchObject({ output: 'ready\n', truncated: true, timedOut: true });
  });

  it('returns what a command printed when the connection breaks or its state is unreadable', async () => {
    const broken = transport({
      execStart: vi.fn(async (_id: string, _signal: AbortSignal, onChunk: (c: Buffer) => void) => {
        onChunk(frame('migrated 3 rows\npartial'));
        return { ended: false, broken: true as const };
      }),
    });
    await expect(
      tool(
        reader(running),
        broken,
      )({ operation: 'exec', container: 'runner', command: ['migrate'] }),
    ).resolves.toMatchObject({
      output: 'migrated 3 rows\n',
      connectionBroken: true,
      stateUnknown: true,
      exitCode: null,
      running: null,
      timedOut: false,
    });
    const read = vi.fn<DockerRead>(async (path) => {
      if (path.startsWith('/exec/')) throw new DockerDiagnosticReadError(500);
      return {
        bytes: Buffer.from(
          JSON.stringify(
            path === '/info'
              ? {}
              : path.startsWith('/containers/json')
                ? []
                : { Id: ID, ...running },
          ),
        ),
        truncated: false,
      };
    });
    await expect(
      tool(read, transport())({ operation: 'exec', container: 'runner', command: ['migrate'] }),
    ).resolves.toMatchObject({
      stateUnknown: true,
      exitCode: null,
      output: expect.stringContaining('done'),
    });
  });

  it('says a timed-out command may still be running', async () => {
    const write = transport({ execStart: vi.fn(async () => ({ ended: false })) });
    const result = await tool(
      reader(running, { Running: true }),
      write,
    )({
      operation: 'exec',
      container: 'runner',
      command: ['sleep', '600'],
      timeoutSeconds: 2,
    });
    expect(result).toMatchObject({
      exitCode: null,
      running: true,
      timedOut: true,
      timeoutSeconds: 2,
    });
  });

  it('explains a command the daemon would not start', async () => {
    const write = transport({
      execStart: vi.fn(() => Promise.reject(new Error('Docker refused exec start (status 409)'))),
    });
    await expect(
      tool(reader(running), write)({ operation: 'exec', container: 'runner', command: ['ls'] }),
    ).rejects.toThrow('Docker did not start the command: Docker refused exec start (status 409).');
  });

  it('refuses changes without the Docker socket and on a Server without them', async () => {
    await expect(
      tool(reader(running), undefined)({ operation: 'start_container', container: 'runner' }),
    ).rejects.toThrow('need the Docker socket');
    expect(createDockerChangeTransport('http://127.0.0.1:2375')).toBeUndefined();
    await expect(
      createDockerTool({ read: reader(running) })({ operation: 'stop_container', container: 'x' }),
    ).rejects.toThrow('cannot change containers');
  });

  it('checks a mount path made of many slashes without stalling', async () => {
    const started = Date.now();
    await tool(
      reader(
        {
          State: { Running: true },
          Mounts: [{ Type: 'volume', Name: 'v', Destination: `${'/'.repeat(50_000)}x` }],
        },
        { Running: false, ExitCode: 0 },
      ),
      transport(),
    )({ operation: 'exec', container: 'runner', command: ['ls'] });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('keeps the newest output of a stream split across chunks', () => {
    const tail = createFrameTail(16);
    const stream = Buffer.concat([frame('first line\n'), frame('second\n'), frame('third\n')]);
    for (let offset = 0; offset < stream.length; offset += 5)
      tail.push(stream.subarray(offset, offset + 5));
    expect(tail.result()).toEqual({ text: 'third\n', dropped: true });
  });

  it('drops a kept fragment that has lost the start of its line', () => {
    const tail = createFrameTail(4);
    tail.push(frame('Bearer abc'));
    tail.push(frame('defgh'));
    expect(tail.result()).toEqual({ text: '', dropped: true });
  });

  it('hides the value after a credential flag in the command it reports', async () => {
    const result = await tool(
      reader(running, { Running: false, ExitCode: 0 }),
      transport(),
    )({
      operation: 'exec',
      container: 'runner',
      command: ['psql', '--password', 'hunter2', '-c', 'select 1'],
    });
    expect(result).toMatchObject({
      command: ['psql', '--password', '[REDACTED]', '-c', 'select 1'],
    });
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

  it('reports a connection the daemon drops mid-stream as broken', async () => {
    const write = await daemon((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/vnd.docker.raw-stream' });
      res.write(frame('half\n'));
      setTimeout(() => res.socket?.destroy(), 20);
    });
    await expect(
      write.execStart(EXEC, AbortSignal.timeout(5_000), () => undefined),
    ).resolves.toEqual({ ended: false, broken: true });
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
