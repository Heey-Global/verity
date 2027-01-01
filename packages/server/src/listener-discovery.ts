import { beginDockerExecDiagnostic } from './docker-exec-diagnostics.js';
import { spawn, type ChildProcess } from 'node:child_process';
import type { EventBus } from '@verity/session';
import type { EventStore, ProjectRecord } from '@verity/store';
import { containerPathFor, dockerHostFor } from './project-backend.js';
import { projectClonePath } from './provisioner.js';
import {
  webSessionDevServers,
  type ListeningProcess,
  type SessionDevServer,
} from './listening-ports.js';
import { PreviewShareNotFoundError } from './preview-share-manager.js';

const WATCHED_SCAN_MAX_AGE_MS = 30_000;
const FALLBACK_SCAN_MAX_AGE_MS = 2_000;

/** One sandbox watcher serves every session, independently of public sharing. */
export class ListenerDiscovery {
  private readonly watchers = new Map<
    string,
    { child: ChildProcess; containerName: string; observed: boolean }
  >();
  private readonly healthy = new Map<
    string,
    { containerName: string; processes: ListeningProcess[] }
  >();
  private readonly scanResults = new Map<
    string,
    { containerName: string; at: number; processes: ListeningProcess[] }
  >();
  private readonly scans = new Map<
    string,
    {
      containerName: string;
      promise: Promise<ListeningProcess[]>;
      invalidated: boolean;
      fresh: boolean;
    }
  >();
  private readonly snapshots = new Map<string, string>();
  private readonly dirty = new Map<string, ProjectRecord>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly unsubscribe: () => void;
  private readonly timer: ReturnType<typeof setInterval>;
  private closed = false;

  constructor(
    private readonly options: {
      eventStore: EventStore;
      bus: EventBus;
      hostCloneRoot: string;
      dockerBaseUrl?: string;
      resolveUser?: (project: ProjectRecord) => Promise<string | undefined>;
      scan: (project: ProjectRecord, options: { fresh: boolean }) => Promise<ListeningProcess[]>;
      /** Sees every successful scan, e.g. to stop orphaned managed servers. */
      onScan?: (project: ProjectRecord, processes: ListeningProcess[]) => void;
    },
  ) {
    this.unsubscribe = options.bus.subscribeAll((sessionId, frame) => {
      if (frame.event.t === 'tool_result') void this.refreshSession(sessionId);
    });
    this.timer = setInterval(() => {
      void this.reconcile();
    }, 10_000);
    this.timer.unref();
  }

  async listSessionDevServers(
    sessionId: string,
    options: { fresh?: boolean } = {},
  ): Promise<SessionDevServer[]> {
    const session = await this.options.eventStore.getSession(sessionId);
    if (!session?.projectId) throw new PreviewShareNotFoundError('project session not found');
    const project = await this.options.eventStore.getProject(session.projectId);
    if (!project) throw new PreviewShareNotFoundError('project not found');
    if (!this.active(project)) return [];
    await this.watch(project);
    let processes: ListeningProcess[];
    try {
      processes = await this.scan(project, options.fresh);
    } catch (error) {
      if (options.fresh) throw error;
      const healthy = this.healthy.get(project.id);
      processes = healthy?.containerName === project.containerName ? healthy.processes : [];
    }
    return (await this.attribute(project, processes, sessionId)).get(sessionId) ?? [];
  }

  /** Shared by discovery, managed-server supervision, and preview consumers. */
  async listListeningProcesses(
    project: ProjectRecord,
    options: { fresh?: boolean } = {},
  ): Promise<ListeningProcess[]> {
    if (this.closed) throw new Error('Listener discovery is closed');
    if (!this.active(project)) {
      this.invalidateProject(project.id);
      return [];
    }
    await this.watch(project);
    return this.scan(project, options.fresh);
  }

  /** A retained container can restart under the same name with entirely new processes. */
  invalidateProject(projectId: string): void {
    const watcher = this.watchers.get(projectId);
    this.watchers.delete(projectId);
    watcher?.child.stdin?.end();
    watcher?.child.kill();
    this.clearScans(projectId);
  }

  private scan(
    project: ProjectRecord,
    fresh = false,
    remainingRefreshes = 2,
  ): Promise<ListeningProcess[]> {
    const freshResult = (entry: { promise: Promise<ListeningProcess[]>; invalidated: boolean }) =>
      entry.promise.then((processes) => {
        if (!entry.invalidated) return processes;
        if (remainingRefreshes === 0) throw new Error('Listener scan kept changing');
        return this.scan(project, true, remainingRefreshes - 1);
      });
    const pending = this.scans.get(project.id);
    if (pending?.containerName === project.containerName) {
      // Port allocation and publication need a result started after the change,
      // rather than the obsolete read a watcher has already invalidated.
      if (fresh && !pending.fresh) pending.invalidated = true;
      return fresh ? freshResult(pending) : pending.promise;
    }
    const cached = this.scanResults.get(project.id);
    const watcher = this.watchers.get(project.id);
    // A watcher that has reported its first snapshot invalidates on socket or
    // announcement changes. Polling consumers can reuse that snapshot between
    // changes; the maximum age still covers a hung watcher or changed attribution.
    const maxAge =
      watcher?.containerName === project.containerName && watcher.observed
        ? WATCHED_SCAN_MAX_AGE_MS
        : FALLBACK_SCAN_MAX_AGE_MS;
    if (
      !fresh &&
      cached?.containerName === project.containerName &&
      Date.now() - cached.at < maxAge
    )
      return Promise.resolve(cached.processes);
    const entry = {
      containerName: project.containerName,
      invalidated: false,
      fresh,
      promise: Promise.resolve().then(() => this.options.scan(project, { fresh })),
    };
    entry.promise = entry.promise
      .then((processes) => {
        if (this.closed || this.scans.get(project.id) !== entry) {
          throw new Error('Listener scan was superseded');
        }
        // A watcher change during the read already queued a follow-up. Do not
        // publish the older result to supervision or make it reusable meanwhile.
        if (entry.invalidated) return processes;
        this.healthy.set(project.id, { containerName: project.containerName, processes });
        this.scanResults.set(project.id, {
          containerName: project.containerName,
          at: Date.now(),
          processes,
        });
        this.options.onScan?.(project, processes);
        return processes;
      })
      .finally(() => {
        if (this.scans.get(project.id) === entry) this.scans.delete(project.id);
      });
    this.scans.set(project.id, entry);
    return fresh ? freshResult(entry) : entry.promise;
  }

  private clearScans(projectId: string, clearHealthy = true): void {
    this.scans.delete(projectId);
    this.scanResults.delete(projectId);
    if (clearHealthy) this.healthy.delete(projectId);
  }

  private async attribute(
    project: ProjectRecord,
    processes: readonly ListeningProcess[],
    onlySession?: string,
  ): Promise<Map<string, SessionDevServer[]>> {
    const sessions = await this.options.eventStore.listProjectSessionWorktrees(project.id);
    // Keep sessions without a usable path so a refresh clears their old snapshot.
    const results = new Map<string, SessionDevServer[]>();
    for (const { sessionId } of sessions) {
      if (onlySession === undefined || sessionId === onlySession) results.set(sessionId, []);
    }
    const paths = sessions
      .filter((s) => s.worktree)
      .flatMap((session) => {
        try {
          return [
            {
              id: session.sessionId,
              path: containerPathFor(
                session.worktree,
                projectClonePath(this.options.hostCloneRoot, project),
              ),
            },
          ];
        } catch {
          return [];
        }
      })
      .sort((a, b) => b.path.length - a.path.length);
    const byId = new Map(paths.map((path) => [path.id, path]));
    // Preserve scan order when project and session listeners are interleaved.
    for (const process of processes) {
      const owner =
        (process.sessionId === undefined ? undefined : byId.get(process.sessionId)) ??
        paths.find((path) => process.cwd === path.path || process.cwd.startsWith(path.path + '/'));
      if (owner && !results.has(owner.id)) continue;
      const server = webSessionDevServers(
        [owner ? { ...process, sessionId: owner.id } : process],
        owner?.path ?? process.cwd,
        owner?.id,
      )[0];
      if (!server) continue;
      const entry: SessionDevServer = {
        ...server,
        reachable: process.bind === 'loopback' || server.reachable,
        scope: owner ? 'session' : 'project',
        ...(owner ? { sessionId: owner.id } : {}),
      };
      if (owner) results.get(owner.id)?.push(entry);
      else {
        for (const [id, servers] of results) {
          if (byId.has(id)) servers.push(entry);
        }
      }
    }
    return results;
  }

  private async refreshSession(sessionId: string): Promise<void> {
    try {
      const session = await this.options.eventStore.getSession(sessionId);
      if (session?.projectId) {
        const project = await this.options.eventStore.getProject(session.projectId);
        if (project) await this.refresh(project, false);
      }
    } catch {
      /* Discovery must not interrupt a completed agent tool. */
    }
  }

  /** Rescans a project now, for changes Verity made itself (managed dev servers). */
  refreshProject(project: ProjectRecord): Promise<void> {
    return this.refresh(project).catch(() => undefined);
  }

  private refresh(project: ProjectRecord, fresh = true): Promise<void> {
    if (fresh) {
      this.scanResults.delete(project.id);
      const scan = this.scans.get(project.id);
      if (scan) scan.invalidated = true;
    }
    const existing = this.pending.get(project.id);
    if (existing) {
      if (fresh) this.dirty.set(project.id, project);
      return existing;
    }
    const operation = (async () => {
      const current = await this.options.eventStore.getProject(project.id);
      if (!current) return;
      project = current;
      let processes: ListeningProcess[];
      try {
        if (this.active(project)) {
          processes = await this.scan(project, fresh);
        } else {
          processes = [];
          this.healthy.set(project.id, { containerName: project.containerName, processes });
          this.options.onScan?.(project, processes);
        }
      } catch {
        return;
      }
      for (const [sessionId, devServers] of await this.attribute(project, processes)) {
        const snapshot = JSON.stringify(devServers);
        let previous = this.snapshots.get(sessionId);
        if (previous === undefined) {
          // Re-emitting the first scan after every restart silently marks all
          // sessions unread even though their listeners have not changed.
          const persisted = await this.options.eventStore.getLatestDevServersEvent(sessionId);
          previous = JSON.stringify(persisted?.devServers ?? []);
          this.snapshots.set(sessionId, previous);
        }
        if (previous === snapshot || this.closed) continue;
        const event = { t: 'dev_servers_changed' as const, devServers };
        const { seq, ts } = await this.options.eventStore.appendEvent(sessionId, event);
        this.snapshots.set(sessionId, snapshot);
        this.options.bus.publish(sessionId, { seq, ts, event });
      }
    })()
      .catch(() => {})
      .finally(() => {
        this.pending.delete(project.id);
        const latest = this.dirty.get(project.id);
        this.dirty.delete(project.id);
        if (latest && !this.closed) void this.refresh(latest);
      });
    this.pending.set(project.id, operation);
    return operation;
  }

  private active(project: ProjectRecord): boolean {
    return Boolean(
      project.containerName && project.state === 'active' && project.kind !== 'control_plane',
    );
  }

  private async watch(project: ProjectRecord): Promise<void> {
    if (this.closed || !this.active(project)) return;
    const existing = this.watchers.get(project.id);
    if (existing?.containerName === project.containerName) return;
    if (existing) {
      existing.child.stdin?.end();
      existing.child.kill();
      this.clearScans(project.id);
    }
    // Keep the inspection inside one exec; only changed snapshots cross Docker.
    const script = `const fs=require('node:fs');let last='';function tick(){try{const sockets=['/proc/net/tcp','/proc/net/tcp6'].flatMap(p=>{try{return fs.readFileSync(p,'utf8').split('\\n').filter(l=>l.trim().split(/\\s+/)[3]==='0A')}catch{return[]}}).sort();let hints='';try{hints=fs.readdirSync('/tmp/verity-dev-servers/announcements').sort().map(f=>{try{return fs.readFileSync('/tmp/verity-dev-servers/announcements/'+f,'utf8')}catch{return''}}).join('')}catch{}try{hints+=fs.statSync('/tmp/verity-dev-servers/scan-request').mtimeMs}catch{}const value=JSON.stringify([sockets,hints]);if(value!==last){last=value;process.stdout.write('changed\\n')}}catch{process.exit(1)}}tick();setInterval(tick,1500);process.stdin.resume();process.stdin.on('end',()=>process.exit(0));`;
    const user = await this.options.resolveUser?.(project);
    if (this.closed || !this.active(project)) return;
    if (this.watchers.get(project.id)?.containerName === project.containerName) return;
    const diagnostic = beginDockerExecDiagnostic('listener-watch');
    const child = spawn(
      'docker',
      [
        'exec',
        '-i',
        ...(user ? ['--user', user] : []),
        project.containerName,
        'node',
        '-e',
        script,
      ],
      {
        stdio: ['pipe', 'pipe', 'ignore'],
        env: {
          ...process.env,
          ...(this.options.dockerBaseUrl
            ? { DOCKER_HOST: dockerHostFor(this.options.dockerBaseUrl) }
            : {}),
        },
      },
    );
    child.once('error', diagnostic);
    child.once('close', (code) => diagnostic(code === 0 ? undefined : { code: 'PROCESS_EXIT' }));
    const watcher = { child, containerName: project.containerName, observed: false };
    this.watchers.set(project.id, watcher);
    const finish = () => {
      if (this.watchers.get(project.id)?.child === child) {
        this.watchers.delete(project.id);
        this.clearScans(project.id);
      }
    };
    child.once('exit', finish);
    child.once('error', finish);
    let buffered = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      if (this.watchers.get(project.id) !== watcher) return;
      buffered += chunk.toString();
      if (buffered.length > 1024) {
        finish();
        child.kill();
        return;
      }
      const lines = buffered.split('\n');
      buffered = lines.pop()!;
      if (!lines.includes('changed')) return;
      watcher.observed = true;
      void this.refresh(project);
    });
  }

  async reconcile(): Promise<void> {
    if (this.closed) return;
    try {
      const projects = await this.options.eventStore.listProjects();
      for (const [id, watcher] of this.watchers) {
        const project = projects.find((candidate) => candidate.id === id);
        if (!project || !this.active(project) || project.containerName !== watcher.containerName) {
          watcher.child.stdin?.end();
          watcher.child.kill();
          this.watchers.delete(id);
          this.clearScans(id);
          if (project) await this.refresh(project);
        }
      }
      for (const project of projects) {
        if (!this.active(project)) continue;
        await this.watch(project);
        // A bound socket can become HTTP-ready without changing its inode.
        await this.refresh(project, false);
      }
    } catch {
      /* Retry discovery after the store or Docker recovers. */
    }
  }

  close(): void {
    this.closed = true;
    clearInterval(this.timer);
    this.unsubscribe();
    for (const { child } of this.watchers.values()) {
      child.stdin?.end();
      child.kill();
    }
    this.watchers.clear();
    this.scans.clear();
    this.scanResults.clear();
    this.healthy.clear();
  }
}
