import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { describe, expect, it, vi } from 'vitest';
import type { EventStore, ProjectRecord, PublicPreviewShareRecord } from '@verity/store';
import { InMemoryEventBus } from '@verity/session';
import type { ListeningProcess } from './listening-ports.js';
import { ListenerDiscovery } from './listener-discovery.js';
import { PreviewShareManager, type PreviewShareManagerOptions } from './preview-share-manager.js';

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: vi.fn(() =>
    Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      kill: vi.fn(),
    }),
  ),
}));

describe('independent listener discovery', () => {
  it.each([1, 10, 100])('reads one project snapshot for %i sessions', async (count) => {
    const project = {
      id: 'p',
      owner: 'org',
      repo: 'repo',
      containerName: 'sandbox',
      state: 'active',
    } as ProjectRecord;
    const sessions = Array.from({ length: count }, (_, i) => ({
      sessionId: String(i),
      projectId: 'p',
      worktree: '/data/org-repo/' + i,
    }));
    const all = [
      ...sessions,
      ...sessions.map((s) => ({ ...s, projectId: 'q', sessionId: 'q' + s.sessionId })),
    ];
    const store = {
      getProject: async () => project,
      listSessions: vi.fn(async () => all),
      listProjectSessionWorktrees: vi.fn(async (id: string) =>
        all.filter((s) => s.projectId === id),
      ),
      getLatestDevServersEvent: vi.fn(async () => undefined),
    };
    const discovery = new ListenerDiscovery({
      eventStore: store as unknown as EventStore,
      bus: new InMemoryEventBus(),
      hostCloneRoot: '/data',
      scan: async () => [],
    });
    try {
      for (let pass = 1; pass <= 2; pass++) {
        await discovery.refreshProject(project);
        expect(store.listSessions).not.toHaveBeenCalled();
        expect(store.listProjectSessionWorktrees).toHaveBeenCalledTimes(pass);
        expect(store.listProjectSessionWorktrees).toHaveBeenLastCalledWith(project.id);
        expect(store.getLatestDevServersEvent).toHaveBeenCalledTimes(count);
      }
    } finally {
      discovery.close();
    }
  });
  it('uses the longest worktree unless tagged and clears a lost worktree on the next refresh', async () => {
    const project = {
      id: 'p',
      owner: 'org',
      repo: 'repo',
      containerName: 'sandbox',
      state: 'active',
    } as ProjectRecord;
    const parent = { sessionId: 'a', worktree: '/data/org-repo/a' };
    const child = { sessionId: 'b', worktree: '/data/org-repo/a/b' };
    const listener = {
      pid: 1,
      port: 5173,
      cwd: '/work/a/b/src',
      command: 'vite',
      webProtocol: 'http',
      bind: 'any',
    } as const;
    const appendEvent = vi.fn(async () => ({ seq: 1, ts: 1 }));
    const store = {
      getProject: async () => project,
      getSession: async () => ({ ...parent, projectId: 'p' }),
      listProjectSessionWorktrees: vi.fn(async () => [parent, child]),
      getLatestDevServersEvent: async () => undefined,
      appendEvent,
    };
    const discovery = new ListenerDiscovery({
      eventStore: store as unknown as EventStore,
      bus: new InMemoryEventBus(),
      hostCloneRoot: '/data',
      scan: async () => [
        listener,
        { ...listener, port: 5174, cwd: '/tmp' },
        { ...listener, port: 5175, sessionId: 'a' },
      ],
    });
    try {
      await discovery.refreshProject(project);
      expect(appendEvent.mock.calls).toMatchObject([
        [
          'a',
          {
            devServers: [
              { port: 5174, scope: 'project' },
              { port: 5175, sessionId: 'a' },
            ],
          },
        ],
        [
          'b',
          {
            devServers: [
              { port: 5173, sessionId: 'b' },
              { port: 5174, scope: 'project' },
            ],
          },
        ],
      ]);
      await expect(discovery.listSessionDevServers('a')).resolves.toMatchObject([
        { port: 5174 },
        { port: 5175 },
      ]);
      expect(store.listProjectSessionWorktrees).toHaveBeenCalledTimes(2);
      child.worktree = '';
      await discovery.refreshProject(project);
      expect(appendEvent.mock.calls.slice(2)).toMatchObject([
        ['a', { devServers: [{ port: 5173, sessionId: 'a' }, { port: 5174 }, { port: 5175 }] }],
        ['b', { devServers: [] }],
      ]);
    } finally {
      discovery.close();
    }
  });
  it('reuses watched snapshots across polls and tool results, but refreshes on changes, actions and maximum age', async () => {
    const project = {
      id: 'p',
      owner: 'org',
      repo: 'repo',
      containerName: 'sandbox',
      state: 'active' as const,
    } as ProjectRecord;
    const store = {
      getProject: vi.fn(async () => project),
      getSession: vi.fn(async () => ({ projectId: project.id })),
      listProjectSessionWorktrees: vi.fn(async () => []),
    } as unknown as EventStore;
    const bus = new InMemoryEventBus();
    const scan = vi.fn(async () => [] as ListeningProcess[]);
    const onScan = vi.fn();
    const discovery = new ListenerDiscovery({
      eventStore: store,
      bus,
      hostCloneRoot: '/data',
      scan,
      onScan,
    });
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      await discovery.listListeningProcesses(project);
      const child = vi.mocked(spawn).mock.results.at(-1)!.value;
      (child.stdout as PassThrough).emit('data', Buffer.from('changed\n'));
      await new Promise((done) => setImmediate(done));
      expect(scan).toHaveBeenCalledTimes(2);
      for (now = 3_000; now < 30_000; now += 3_000) {
        await discovery.listListeningProcesses(project);
        bus.publish('s', {
          seq: 1,
          ts: now,
          event: { t: 'tool_result', id: 'tool', output: '', isError: false },
        });
        await new Promise((done) => setImmediate(done));
      }
      expect(scan).toHaveBeenCalledTimes(2);
      expect(onScan).toHaveBeenCalledTimes(2);
      await discovery.listListeningProcesses(project);
      expect(scan).toHaveBeenCalledTimes(3);
      await discovery.listListeningProcesses(project, { fresh: true });
      expect(scan).toHaveBeenCalledTimes(4);
      // Docker stdout chunks need not align with the watcher's lines.
      (child.stdout as PassThrough).emit('data', Buffer.from('chan'));
      await new Promise((done) => setImmediate(done));
      expect(scan).toHaveBeenCalledTimes(4);
      (child.stdout as PassThrough).emit('data', Buffer.from('ged\nchanged\n'));
      await new Promise((done) => setImmediate(done));
      expect(scan).toHaveBeenCalledTimes(5);
    } finally {
      clock.mockRestore();
      discovery.close();
    }
  });

  it('falls back after a watcher error and ignores output from a retired watcher', async () => {
    const project = {
      id: 'p',
      owner: 'org',
      repo: 'repo',
      containerName: 'sandbox',
      state: 'active' as const,
    } as ProjectRecord;
    const store = {
      getProject: vi.fn(async () => project),
      listProjectSessionWorktrees: vi.fn(async () => []),
    } as unknown as EventStore;
    const scan = vi.fn(async () => [] as ListeningProcess[]);
    const discovery = new ListenerDiscovery({
      eventStore: store,
      bus: new InMemoryEventBus(),
      hostCloneRoot: '/data',
      scan,
    });
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      await discovery.listListeningProcesses(project);
      const old = vi.mocked(spawn).mock.results.at(-1)!.value;
      (old.stdout as PassThrough).emit('data', Buffer.from('changed\n'));
      await new Promise((done) => setImmediate(done));
      (old as EventEmitter).emit('error', new Error('watcher failed'));
      await discovery.listListeningProcesses(project);
      expect(scan).toHaveBeenCalledTimes(3);
      (old.stdout as PassThrough).emit('data', Buffer.from('changed\n'));
      await new Promise((done) => setImmediate(done));
      expect(scan).toHaveBeenCalledTimes(3);
      now = 2_001;
      await discovery.listListeningProcesses(project);
      expect(scan).toHaveBeenCalledTimes(4);
      discovery.invalidateProject(project.id);
      await discovery.listListeningProcesses(project);
      expect(scan).toHaveBeenCalledTimes(5);
    } finally {
      clock.mockRestore();
      discovery.close();
    }
  });

  it('waits for a post-change scan before returning a fresh action read', async () => {
    const project = {
      id: 'p',
      owner: 'org',
      repo: 'repo',
      containerName: 'sandbox',
      state: 'active' as const,
    } as ProjectRecord;
    const store = {
      getProject: vi.fn(async () => project),
      listProjectSessionWorktrees: vi.fn(async () => []),
    } as unknown as EventStore;
    let release!: (processes: ListeningProcess[]) => void;
    const scan = vi
      .fn(async () => [] as ListeningProcess[])
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            release = done;
          }),
      );
    const onScan = vi.fn();
    const discovery = new ListenerDiscovery({
      eventStore: store,
      bus: new InMemoryEventBus(),
      hostCloneRoot: '/data',
      scan,
      onScan,
    });
    try {
      const read = discovery.listListeningProcesses(project, { fresh: true });
      await new Promise((done) => setImmediate(done));
      const child = vi.mocked(spawn).mock.results.at(-1)!.value;
      (child.stdout as PassThrough).emit('data', Buffer.from('changed\n'));
      const fresh = discovery.listListeningProcesses(project, { fresh: true });
      release([
        {
          port: 3000,
          pid: 1,
          cwd: '/work/a',
          command: 'old',
          webProtocol: 'http' as const,
          bind: 'any',
        },
      ]);
      await expect(read).resolves.toEqual([]);
      await expect(fresh).resolves.toEqual([]);
      expect(scan).toHaveBeenCalledTimes(2);
      expect(onScan).toHaveBeenCalledExactlyOnceWith(project, []);
    } finally {
      discovery.close();
    }
  });

  it('shares raw consumer reads and rejects snapshots from a restarted container with the same name', async () => {
    const project = {
      id: 'p',
      owner: 'org',
      repo: 'repo',
      containerName: 'sandbox',
      state: 'active' as const,
    };
    const session = { sessionId: 'a', projectId: 'p', worktree: '/data/org-repo/a' };
    const store = {
      getSession: vi.fn(async () => session),
      getProject: vi.fn(async () => project),
      listProjectSessionWorktrees: vi.fn(async () => [session]),
      getLatestDevServersEvent: vi.fn(async () => undefined),
      appendEvent: vi.fn(async () => ({ seq: 1, ts: 0 })),
    } as unknown as EventStore;
    const old: ListeningProcess[] = [
      {
        port: 3000,
        pid: 1,
        cwd: '/work/a',
        command: 'old',
        webProtocol: 'http' as const,
        bind: 'any',
      },
    ];
    let release!: (processes: ListeningProcess[]) => void;
    const scan = vi
      .fn(async () => [] as ListeningProcess[])
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            release = done;
          }),
      );
    const discovery = new ListenerDiscovery({
      eventStore: store,
      bus: new InMemoryEventBus(),
      hostCloneRoot: '/data',
      scan,
    });
    const sandbox = project as Parameters<typeof discovery.listListeningProcesses>[0];
    try {
      const raw = discovery.listListeningProcesses(sandbox);
      const sessionRead = discovery.listSessionDevServers('a');
      await new Promise((done) => setImmediate(done));
      expect(scan).toHaveBeenCalledOnce();
      release(old);
      expect(await raw).toEqual(old);
      await sessionRead;
      expect(await discovery.listListeningProcesses(sandbox)).toEqual(old);
      expect(scan).toHaveBeenCalledOnce();
      expect(await discovery.listListeningProcesses(sandbox, { fresh: true })).toEqual([]);
      expect(scan).toHaveBeenCalledTimes(2);
      scan.mockImplementationOnce(
        () =>
          new Promise((done) => {
            release = done;
          }),
      );
      const stale = discovery.listListeningProcesses(sandbox, { fresh: true });
      // Attach before invalidation so rejecting an obsolete scan is never unhandled.
      const rejected = expect(stale).rejects.toThrow('superseded');
      await new Promise((done) => setImmediate(done));
      discovery.invalidateProject('p');
      expect(await discovery.listListeningProcesses(sandbox)).toEqual([]);
      release(old);
      await rejected;
      expect(await discovery.listListeningProcesses(sandbox)).toEqual([]);
      expect(scan).toHaveBeenCalledTimes(4);
    } finally {
      discovery.close();
    }
  });

  it('shares in-flight scans with background refresh and reuses only fresh snapshots', async () => {
    const project = {
      id: 'p',
      owner: 'org',
      repo: 'repo',
      containerName: 'sandbox',
      state: 'active',
    };
    const session = { sessionId: 'a', projectId: 'p', worktree: '/data/org-repo/a' };
    const store = {
      getSession: vi.fn(async () => session),
      getProject: vi.fn(async () => project),
      listProjectSessionWorktrees: vi.fn(async () => [session]),
      getLatestDevServersEvent: vi.fn(async () => undefined),
      appendEvent: vi.fn(async () => ({ seq: 1, ts: 0 })),
    } as unknown as EventStore;
    let release!: (processes: ListeningProcess[]) => void;
    const scan = vi.fn(
      () =>
        new Promise<ListeningProcess[]>((done) => {
          release = done;
        }),
    );
    const bus = new InMemoryEventBus();
    const onScan = vi.fn();
    const discovery = new ListenerDiscovery({
      eventStore: store,
      bus,
      onScan,
      hostCloneRoot: '/data',
      scan,
    });
    let now = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      const refresh = discovery.refreshProject(
        project as Parameters<typeof discovery.refreshProject>[0],
      );
      const first = discovery.listSessionDevServers('a');
      const second = discovery.listSessionDevServers('a');
      await new Promise((done) => setImmediate(done));
      expect(scan).toHaveBeenCalledOnce();
      release([]);
      await Promise.all([refresh, first, second]);
      await discovery.listSessionDevServers('a');
      expect(scan).toHaveBeenCalledOnce();
      bus.publish('a', {
        seq: 1,
        ts: 0,
        event: { t: 'tool_result', id: 'tool', output: '', isError: false },
      });
      await new Promise((done) => setImmediate(done));
      expect(scan).toHaveBeenCalledOnce();
      expect(onScan).toHaveBeenCalledOnce();
      now = 2_001;
      scan.mockImplementation(async () => []);
      await discovery.listSessionDevServers('a');
      expect(scan).toHaveBeenCalledTimes(2);
      await discovery.refreshProject(project as Parameters<typeof discovery.refreshProject>[0]);
      expect(scan).toHaveBeenCalledTimes(3);
    } finally {
      clock.mockRestore();
      discovery.close();
    }
  });

  it('rescans after a change arrives during a GET scan and drops replaced-container results', async () => {
    const project = {
      id: 'p',
      owner: 'org',
      repo: 'repo',
      containerName: 'sandbox',
      state: 'active',
    };
    const session = { sessionId: 'a', projectId: 'p', worktree: '/data/org-repo/a' };
    const store = {
      getSession: vi.fn(async () => session),
      getProject: vi.fn(async () => ({ ...project })),
      listProjectSessionWorktrees: vi.fn(async () => [session]),
      listProjects: vi.fn(async () => [{ ...project }]),
      getLatestDevServersEvent: vi.fn(async () => undefined),
      appendEvent: vi.fn(async () => ({ seq: 1, ts: 0 })),
    } as unknown as EventStore;
    let release!: (processes: ListeningProcess[]) => void;
    const scan = vi
      .fn(async () => [] as ListeningProcess[])
      .mockImplementationOnce(
        () =>
          new Promise((done) => {
            release = done;
          }),
      );
    const discovery = new ListenerDiscovery({
      eventStore: store,
      bus: new InMemoryEventBus(),
      hostCloneRoot: '/data',
      scan,
    });
    try {
      const read = discovery.listSessionDevServers('a');
      await new Promise((done) => setImmediate(done));
      const refresh = discovery.refreshProject(
        project as Parameters<typeof discovery.refreshProject>[0],
      );
      release([]);
      await Promise.all([read, refresh]);
      await new Promise((done) => setImmediate(done));
      expect(scan).toHaveBeenCalledTimes(2);
      scan.mockImplementationOnce(
        () =>
          new Promise((done) => {
            release = done;
          }),
      );
      const oldRefresh = discovery.refreshProject(
        project as Parameters<typeof discovery.refreshProject>[0],
      );
      await new Promise((done) => setImmediate(done));
      project.containerName = 'replacement';
      const replacement = discovery.reconcile();
      await new Promise((done) => setImmediate(done));
      release([
        {
          port: 5173,
          pid: 1,
          cwd: '/work/a',
          command: 'old',
          webProtocol: 'http' as const,
          bind: 'any',
        },
      ]);
      await Promise.all([oldRefresh, replacement]);
      expect(await discovery.listSessionDevServers('a')).toEqual([]);
      expect(scan).toHaveBeenCalledTimes(4);
    } finally {
      discovery.close();
    }
  });
  it('includes unassigned project listeners and excludes another session', async () => {
    const project = {
      id: 'p',
      owner: 'org',
      repo: 'repo',
      containerName: 'sandbox',
      state: 'active',
    };
    const sessions = [
      { sessionId: 'a', projectId: 'p', worktree: '/data/org-repo/a' },
      { sessionId: 'b', projectId: 'p', worktree: '/data/org-repo/b' },
    ];
    const store = {
      getSession: vi.fn(async (id: string) => sessions.find((s) => s.sessionId === id)),
      getProject: vi.fn(async () => project),
      listProjectSessionWorktrees: vi.fn(async () => sessions),
    } as unknown as EventStore;
    const discovery = new ListenerDiscovery({
      eventStore: store,
      bus: new InMemoryEventBus(),
      hostCloneRoot: '/data',
      scan: async () => [
        {
          port: 5173,
          pid: 1,
          cwd: '/tmp',
          command: 'vite',
          webProtocol: 'http' as const,
          bind: 'loopback',
          sessionId: 'a',
        },
        {
          port: 8000,
          pid: 2,
          cwd: '/work/b',
          command: 'node api',
          webProtocol: 'http' as const,
          bind: 'any',
          sessionId: 'b',
        },
        {
          port: 8080,
          pid: 3,
          cwd: '/work',
          command: 'node server',
          webProtocol: 'http' as const,
          bind: 'any',
        },
      ],
    });
    // Listing must work without provisioning a public share manager or entitlement.
    try {
      expect(await discovery.listSessionDevServers('a')).toMatchObject([
        { port: 5173, scope: 'session', reachable: true },
        { port: 8080, scope: 'project' },
      ]);
    } finally {
      discovery.close();
    }
  });
  it('does not append unchanged discovery snapshots after a restart', async () => {
    const project = {
      id: 'p',
      owner: 'org',
      repo: 'repo',
      containerName: 'sandbox',
      state: 'active',
    };
    const sessions = [{ sessionId: 'a', projectId: 'p', worktree: '/data/org-repo/a' }];
    let persisted: { t: 'dev_servers_changed'; devServers: unknown[] } | undefined;
    const appendEvent = vi.fn(async (_id: string, event: typeof persisted) => {
      persisted = event;
      return { seq: appendEvent.mock.calls.length, ts: Date.now() };
    });
    const store = {
      getProject: vi.fn(async () => project),
      listProjectSessionWorktrees: vi.fn(async () => sessions),
      listProjects: vi.fn(async () => [project]),
      getLatestDevServersEvent: vi.fn(async () => persisted),
      appendEvent,
    } as unknown as EventStore;
    let processes: ListeningProcess[] = [];
    const bus = new InMemoryEventBus();
    const refresh = async () => {
      const discovery = new ListenerDiscovery({
        eventStore: store,
        bus,
        hostCloneRoot: '/data',
        scan: async () => processes,
      });
      try {
        await discovery.reconcile();
        const child = vi.mocked(spawn).mock.results.at(-1)!.value;
        (child.stdout as PassThrough).emit('data', Buffer.from('changed\n'));
        // Await the scan's asynchronous append/publish before closing its watcher.
        await new Promise((resolve) => setImmediate(resolve));
      } finally {
        discovery.close();
      }
    };
    // An empty first scan must not make a previously read session look unread.
    await refresh();
    expect(appendEvent).not.toHaveBeenCalled();
    processes = [
      {
        port: 5173,
        pid: 1,
        cwd: '/work/a',
        command: 'vite',
        webProtocol: 'http' as const,
        bind: 'any',
      },
    ];
    await refresh();
    expect(appendEvent).toHaveBeenCalledTimes(1);
    // The next server process rediscovers the same listener, not new activity.
    await refresh();
    expect(appendEvent).toHaveBeenCalledTimes(1);
    processes = [];
    await refresh();
    expect(appendEvent).toHaveBeenCalledTimes(2);
    expect(persisted).toEqual({ t: 'dev_servers_changed', devServers: [] });
  });
  it('retries a changed snapshot after its persistence fails', async () => {
    const project = {
      id: 'p',
      owner: 'org',
      repo: 'repo',
      containerName: 'sandbox',
      state: 'active',
    };
    const appendEvent = vi
      .fn()
      .mockRejectedValueOnce(new Error('store unavailable'))
      .mockResolvedValue({ seq: 1, ts: Date.now() });
    const store = {
      getProject: vi.fn(async () => project),
      listProjectSessionWorktrees: vi.fn(async () => [
        { sessionId: 'a', projectId: 'p', worktree: '/data/org-repo/a' },
      ]),
      listProjects: vi.fn(async () => [project]),
      getLatestDevServersEvent: vi.fn(async () => undefined),
      appendEvent,
    } as unknown as EventStore;
    const discovery = new ListenerDiscovery({
      eventStore: store,
      bus: new InMemoryEventBus(),
      hostCloneRoot: '/data',
      scan: async () => [
        {
          port: 5173,
          pid: 1,
          cwd: '/work/a',
          command: 'vite',
          webProtocol: 'http' as const,
          bind: 'any',
        },
      ],
    });
    try {
      await discovery.reconcile();
      const child = vi.mocked(spawn).mock.results.at(-1)!.value;
      (child.stdout as PassThrough).emit('data', Buffer.from('changed\n'));
      await new Promise((resolve) => setImmediate(resolve));
      (child.stdout as PassThrough).emit('data', Buffer.from('changed\n'));
      await new Promise((resolve) => setImmediate(resolve));
      expect(appendEvent).toHaveBeenCalledTimes(2);
    } finally {
      discovery.close();
    }
  });
  it('discards stale results after watcher exit, clears inactive results and stops replaced watchers', async () => {
    const project = {
      id: 'p',
      owner: 'org',
      repo: 'repo',
      containerName: 'sandbox',
      state: 'active',
    };
    const sessions = [{ sessionId: 'a', projectId: 'p', worktree: '/data/org-repo/a' }];
    const appendEvent = vi.fn(async () => ({ seq: 1, ts: Date.now() }));
    const store = {
      getSession: vi.fn(async () => sessions[0]),
      getProject: vi.fn(async () => project),
      listProjectSessionWorktrees: vi.fn(async () => sessions),
      listProjects: vi.fn(async () => [project]),
      appendEvent,
      getLatestDevServersEvent: vi.fn(async () => undefined),
    } as unknown as EventStore;
    const scan = vi.fn(async () => [
      {
        port: 5173,
        pid: 1,
        cwd: '/work/a',
        command: 'vite',
        webProtocol: 'http' as const,
        bind: 'any' as const,
      },
    ]);
    const discovery = new ListenerDiscovery({
      eventStore: store,
      bus: new InMemoryEventBus(),
      hostCloneRoot: '/data',
      scan,
    });
    try {
      expect(await discovery.listSessionDevServers('a')).toHaveLength(1);
      const child = vi.mocked(spawn).mock.results.at(-1)!.value;
      expect(vi.mocked(spawn).mock.calls.at(-1)![1]).not.toContain('--user');
      (child as EventEmitter).emit('exit', 1);
      scan.mockRejectedValueOnce(new Error('Docker unavailable'));
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_000);
      expect(await discovery.listSessionDevServers('a')).toEqual([]);
      clock.mockRestore();
      const recoveredChild = vi.mocked(spawn).mock.results.at(-1)!.value;
      (recoveredChild as EventEmitter).emit('exit', 1);
      project.containerName = 'replacement';
      scan.mockRejectedValueOnce(new Error('replacement unavailable'));
      expect(await discovery.listSessionDevServers('a')).toEqual([]);
      const replacementChild = vi.mocked(spawn).mock.results.at(-1)!.value;
      (replacementChild.stdout as PassThrough).emit('data', Buffer.from('changed\n'));
      await vi.waitFor(() => expect(appendEvent).toHaveBeenCalled());
      project.state = 'sleeping';
      await discovery.reconcile();
      expect(vi.mocked(replacementChild).kill).toHaveBeenCalled();
      expect(await discovery.listSessionDevServers('a')).toEqual([]);
      expect(appendEvent).toHaveBeenCalledWith('a', {
        t: 'dev_servers_changed',
        devServers: [],
      });
      project.state = 'active';
      await discovery.reconcile();
      const finalChild = vi.mocked(spawn).mock.results.at(-1)!.value;
      vi.mocked(store).listProjects.mockResolvedValueOnce([]);
      await discovery.reconcile();
      expect(vi.mocked(finalChild).kill).toHaveBeenCalled();
    } finally {
      discovery.close();
    }
  });
});

it('uses strict fresh evidence for shares while retaining cached discovery for the UI', async () => {
  const project = {
    id: 'p',
    owner: 'org',
    repo: 'repo',
    containerName: 'sandbox',
    state: 'active',
  } as ProjectRecord;
  const session = { sessionId: 's', projectId: 'p', worktree: '/data/org-repo/s' };
  const store = {
    getProject: async () => project,
    getSession: async () => session,
    listProjectSessionWorktrees: async () => [session],
  } as unknown as EventStore;
  const listener = {
    port: 3000,
    pid: 1,
    cwd: '/work/s',
    command: 'node',
    webProtocol: 'http' as const,
    bind: 'any' as const,
  };
  const scan = vi.fn(async () => [listener]);
  const discovery = new ListenerDiscovery({
    eventStore: store,
    bus: new InMemoryEventBus(),
    hostCloneRoot: '/data',
    scan,
  });
  try {
    expect(await discovery.listSessionDevServers('s')).toHaveLength(1);
    scan.mockResolvedValueOnce([]);
    expect(await discovery.listSessionDevServers('s', { fresh: true })).toEqual([]);
    expect(scan).toHaveBeenCalledTimes(2);
    scan.mockResolvedValueOnce([listener]);
    expect(await discovery.listSessionDevServers('s', { fresh: true })).toHaveLength(1);
    const share = {
      id: 'share',
      projectId: 'p',
      sessionId: 's',
      managedInstanceId: null,
      targetKind: 'dev-server',
      targetPort: 3000,
      state: 'active',
      expiresAt: new Date('2030-01-01'),
    } as PublicPreviewShareRecord;
    const manager = new PreviewShareManager({
      store,
      docker: { inspectContainer: async () => ({ running: true }) },
      listSessionServers: (sessionId: string, options?: { fresh?: boolean }) =>
        discovery.listSessionDevServers(sessionId, options),
    } as unknown as PreviewShareManagerOptions);
    scan.mockRejectedValueOnce(new Error('runtime unavailable'));
    await expect(manager.hasLiveTarget(share)).rejects.toThrow('runtime unavailable');
    expect(scan).toHaveBeenCalledTimes(4);
    // UI discovery can still show its last snapshot; share probes cannot renew it.
    expect(await discovery.listSessionDevServers('s')).toHaveLength(1);
  } finally {
    discovery.close();
  }
});

it('rechecks HTTP readiness on an unchanged socket and forgets offers after watcher restart', async () => {
  const project = {
    id: 'p',
    owner: 'org',
    repo: 'repo',
    containerName: 'sandbox',
    state: 'active',
  } as ProjectRecord;
  let ready = false;
  const raw: ListeningProcess = {
    port: 5173,
    pid: 42,
    cwd: '/work/a',
    command: 'unknown',
    bind: 'any',
  };
  const scan = vi.fn(async () => [{ ...raw, ...(ready ? { webProtocol: 'http' as const } : {}) }]);
  const store = {
    getProject: async () => project,
    getSession: async () => ({ projectId: 'p' }),
    listProjectSessionWorktrees: async () => [
      { sessionId: 'a', projectId: 'p', worktree: '/data/org-repo/a' },
    ],
    listProjects: async () => [project],
    getLatestDevServersEvent: async () => undefined,
    appendEvent: vi.fn(async () => ({ seq: 1, ts: Date.now() })),
  } as unknown as EventStore;
  const discovery = new ListenerDiscovery({
    eventStore: store,
    bus: new InMemoryEventBus(),
    hostCloneRoot: '/data',
    scan,
  });
  let now = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  try {
    expect(await discovery.listSessionDevServers('a')).toEqual([]);
    ready = true;
    now = 30_001;
    await discovery.reconcile();
    expect(await discovery.listSessionDevServers('a')).toMatchObject([{ port: 5173 }]);
    const child = vi.mocked(spawn).mock.results.at(-1)!.value;
    (child as EventEmitter).emit('exit', 1);
    scan.mockRejectedValue(new Error('container restarting'));
    expect(await discovery.listSessionDevServers('a')).toEqual([]);
  } finally {
    clock.mockRestore();
    discovery.close();
  }
});
