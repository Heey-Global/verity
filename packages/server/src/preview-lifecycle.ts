// Runs previews without anyone switching them on or off (docs/PREVIEWS.md): what nobody
// used for 30 minutes stops, and the next visit starts it again. A visit never starts more
// than the person approved: the same command, while their approval still covers it.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import {
  offlinePage,
  PREVIEW_LOGO_FILE,
  PREVIEW_PAGE_CSP,
  startingPage,
} from '@verity/preview-tunnel';
import {
  managedApprovalCovers,
  type EventStore,
  type ManagedDevServerInstanceRecord,
} from '@verity/store';
import type { LocalPreviewManager } from './local-preview-manager.js';
import type { ManagedDevServerManager } from './managed-dev-server-manager.js';
import { PAUSED_DETAIL } from './managed-dev-server-options.js';
import { managedRunApproved } from './managed-dev-server-secrets.js';
import type { PreviewShareManager } from './preview-share-manager.js';

export const PREVIEW_IDLE_MS = 30 * 60_000;
/** Visits may start a server this often within {@link VISIT_WINDOW_MS}. */
export const VISIT_START_LIMIT = 3;
export const VISIT_WINDOW_MS = 10 * 60_000;
const PERSIST_EVERY_MS = 60_000;
/** A start that takes longer than this is reported as starting; its result follows. */
const START_ANSWER_MS = 3_000;
const FOLLOW_MS = 90_000;

export interface PreviewLifecycleOptions {
  store: Pick<
    EventStore,
    | 'getSession'
    | 'getProject'
    | 'listRunningTurns'
    | 'listPublicPreviewShares'
    | 'managedDevServers'
    | 'sessionPreviews'
  >;
  servers: Pick<ManagedDevServerManager, 'pause' | 'start'>;
  /** Whether this person may still run things in the project; asked before every start. */
  mayRun: (userId: string, projectId: string) => Promise<boolean>;
  local: Pick<LocalPreviewManager, 'usage' | 'stop' | 'heldPorts' | 'connectorAddress'> & {
    recovered: boolean;
    beforeListen: ((port: number) => Promise<void>) | undefined;
  };
  links?:
    (Pick<PreviewShareManager, 'followManaged'> & { wakeUrl: string | undefined }) | undefined;
  now?: () => number;
  log?: (message: string, detail?: Record<string, unknown>) => void;
  /** Loopback in tests. */
  listenHost?: string;
}

function isPaused(instance: ManagedDevServerInstanceRecord): boolean {
  return instance.state === 'stopped' && instance.detail === PAUSED_DETAIL;
}

/** Off, but one visit away from running: paused by Verity or crashed, never stopped on request. */
function mayWake(instance: ManagedDevServerInstanceRecord): boolean {
  return instance.state === 'crashed' || isPaused(instance);
}

const pause = (ms: number) =>
  new Promise<undefined>((resolve) => {
    setTimeout(() => resolve(undefined), ms).unref();
  });

export class PreviewLifecycle {
  private readonly now: () => number;
  private used: Map<string, number> | undefined;
  private readonly persisted = new Map<string, number>();
  private readonly visits = new Map<string, number[]>();
  private readonly starting = new Map<string, Promise<boolean>>();
  private readonly waiting = new Map<number, { instanceId: string; server: Server }>();
  private wakeServer: Server | undefined;
  private ticking: Promise<void> | undefined;
  private closed = false;

  constructor(private readonly options: PreviewLifecycleOptions) {
    this.now = options.now ?? Date.now;
    options.local.beforeListen = (port) => this.releasePort(port);
  }

  tick(): Promise<void> {
    // Until recovery gave every share its port back, a paused address could take it away.
    if (this.closed || !this.options.local.recovered) return Promise.resolve();
    this.ticking ??= this.run().finally(() => {
      this.ticking = undefined;
    });
    return this.ticking;
  }

  private async run(): Promise<void> {
    await this.openWakeServer();
    await this.attempt('verity: stopping unused previews failed', {}, () => this.stopUnused());
    await this.answerForPaused();
  }

  /** One sandbox that fails must not keep the others from being looked after. */
  private async attempt(
    message: string,
    detail: Record<string, unknown>,
    work: () => Promise<void>,
  ): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.options.log?.(message, {
        ...detail,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.ticking?.catch(() => undefined);
    await Promise.all([...this.waiting.keys()].map((port) => this.releasePort(port)));
    if (this.wakeServer) await closeServer(this.wakeServer);
  }

  // ---- stopping what nobody uses ------------------------------------------

  private async markUsed(target: string, sessionId: string, at: number): Promise<void> {
    if (at <= (this.used!.get(target) ?? 0)) return;
    this.used!.set(target, at);
    if (at - (this.persisted.get(target) ?? 0) < PERSIST_EVERY_MS) return;
    await this.options.store.sessionPreviews.recordUsage(target, sessionId, new Date(at));
    this.persisted.set(target, at);
  }

  private async forget(target: string): Promise<void> {
    this.used!.delete(target);
    this.persisted.delete(target);
    await this.options.store.sessionPreviews.forgetUsage(target);
  }

  private async stopUnused(): Promise<void> {
    const { store, local, servers } = this.options;
    this.used ??= new Map(
      [...(await store.sessionPreviews.listUsage())].map(([target, at]) => [target, at.getTime()]),
    );
    const now = this.now();
    const usage = local.usage();
    for (const entry of usage) {
      const at = entry.openSockets > 0 ? now : entry.lastUsedAt;
      if (at !== undefined)
        await this.markUsed(
          entry.managedInstanceId
            ? `instance:${entry.managedInstanceId}`
            : `share:${entry.share.id}`,
          entry.share.sessionId,
          at,
        );
    }
    const working = new Set((await store.listRunningTurns()).map((turn) => turn.sessionId));
    const linked = new Set(
      (await store.listPublicPreviewShares())
        .filter((share) => share.state === 'active' && share.expiresAt.getTime() > now)
        .flatMap((share) => (share.managedInstanceId ? [share.managedInstanceId] : [])),
    );
    const bySession = new Map<string, ManagedDevServerInstanceRecord[]>();
    for (const instance of await store.managedDevServers.listInstances({ desired: 'running' }))
      bySession.set(instance.sessionId, [...(bySession.get(instance.sessionId) ?? []), instance]);
    for (const [sessionId, instances] of bySession) {
      // A session's servers belong together: an API behind a website is in use while the
      // website is, although nobody opens its own address.
      if (working.has(sessionId) || instances.some((instance) => linked.has(instance.id))) {
        for (const instance of instances)
          await this.markUsed(`instance:${instance.id}`, sessionId, now);
        continue;
      }
      const last = Math.max(
        ...instances.map((instance) =>
          Math.max(
            this.used!.get(`instance:${instance.id}`) ?? 0,
            instance.startedAt?.getTime() ?? 0,
            instance.accessStartedAt?.getTime() ?? 0,
          ),
        ),
      );
      if (now - last < PREVIEW_IDLE_MS) continue;
      for (const instance of instances) {
        const detail = { sessionId, instanceId: instance.id };
        await this.attempt('verity: unused preview could not be paused', detail, async () => {
          // Without an approval no visit could start it again, so it stays as the agent left it.
          if (!instance.localAccess || !(await this.approved(instance))) return;
          if (!(await servers.pause(instance))) return;
          await this.forget(`instance:${instance.id}`);
          this.options.log?.('verity: unused preview paused', detail);
        });
      }
    }
    await this.closeUnusedFolders(usage, working, now);
  }

  /** Only folders and pages shown as previews; one shared from an older app keeps its term. */
  private async closeUnusedFolders(
    usage: ReturnType<LocalPreviewManager['usage']>,
    working: ReadonlySet<string>,
    now: number,
  ): Promise<void> {
    for (const { share } of usage) {
      if (share.staticPath === null) continue;
      const target = `share:${share.id}`;
      if (working.has(share.sessionId) || !this.used!.has(target)) {
        await this.markUsed(target, share.sessionId, now);
        continue;
      }
      if (now - this.used!.get(target)! < PREVIEW_IDLE_MS) continue;
      const previews = await this.options.store.sessionPreviews.list(share.sessionId);
      if (!previews.some((preview) => preview.path === share.staticPath)) continue;
      await this.attempt('verity: unused folder stays open', { shareId: share.id }, async () => {
        await this.options.local.stop(share.id);
        await this.forget(target);
      });
    }
  }

  private approved(instance: ManagedDevServerInstanceRecord): Promise<boolean> {
    return managedRunApproved(this.options.store as EventStore, instance);
  }

  // ---- starting on a visit --------------------------------------------------

  /** Whether the visited server is starting now; false leaves the visitor an offline page. */
  async visit(instanceId: string): Promise<boolean> {
    const pending = this.starting.get(instanceId);
    if (pending) return pending;
    const start = this.startForVisit(instanceId).catch((error: unknown) => {
      this.options.log?.('verity: a visit could not start a preview', {
        instanceId,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    });
    this.starting.set(instanceId, start);
    try {
      return await start;
    } finally {
      this.starting.delete(instanceId);
    }
  }

  private async startForVisit(instanceId: string): Promise<boolean> {
    const { managedDevServers } = this.options.store;
    const instance = await managedDevServers.getInstance(instanceId);
    if (!instance) return false;
    if (instance.desired === 'running' && instance.state !== 'crashed') return true;
    if (!mayWake(instance) || !(await this.covered(instance))) return false;
    const now = this.now();
    const recent = (this.visits.get(instanceId) ?? []).filter((at) => now - at < VISIT_WINDOW_MS);
    if (recent.length >= VISIT_START_LIMIT) return false;
    this.visits.set(instanceId, [...recent, now]);
    const started = this.startGroup(instance.sessionId, instance.serverId, () =>
      this.start(instance),
    );
    void started.then((ok) => (ok ? this.follow(instanceId) : undefined)).catch(() => undefined);
    return (await Promise.race([started, pause(START_ANSWER_MS)])) ?? true;
  }

  /**
   * Starts a server together with those paused beside it, such as the API behind a website.
   * They come back in the order they last started, because a server only learns the addresses
   * of those that run before it.
   */
  async startGroup<T>(sessionId: string, serverId: string, start: () => Promise<T>): Promise<T> {
    const instances = await this.options.store.managedDevServers.listInstances({ sessionId });
    const own = instances.find((instance) => instance.serverId === serverId)?.startedAt;
    const at = (instance: ManagedDevServerInstanceRecord) => instance.startedAt?.getTime() ?? 0;
    const paused = instances
      .filter((instance) => instance.serverId !== serverId && isPaused(instance))
      .sort((a, b) => at(a) - at(b));
    const isBefore = (instance: ManagedDevServerInstanceRecord) =>
      own == null || at(instance) <= own.getTime();
    const wake = async (siblings: ManagedDevServerInstanceRecord[]) => {
      for (const sibling of siblings)
        await this.attempt(
          'verity: a server beside a preview could not start',
          { instanceId: sibling.id },
          async () => {
            if (await this.covered(sibling)) await this.start(sibling);
          },
        );
    };
    await wake(paused.filter(isBefore));
    const started = await start();
    void wake(paused.filter((instance) => !isBefore(instance)));
    return started;
  }

  private async covered(instance: ManagedDevServerInstanceRecord): Promise<boolean> {
    // It would run as the person who ran it last, in their sandbox and with their accounts.
    if (
      instance.lastRunUserId !== null &&
      !(await this.options.mayRun(instance.lastRunUserId, instance.projectId))
    )
      return false;
    const entry = await this.options.store.managedDevServers.get(instance.serverId);
    return (
      entry !== undefined &&
      entry.command === instance.lastRunCommand &&
      entry.workdir === instance.lastRunWorkdir &&
      managedApprovalCovers(entry, instance.sessionId, this.now())
    );
  }

  private async start(instance: ManagedDevServerInstanceRecord): Promise<boolean> {
    const view = await this.options.servers.start(
      instance.sessionId,
      instance.serverId,
      'operator',
      { person: instance.lastRunUserId },
    );
    return view.instance !== null && ['starting', 'running'].includes(view.instance.state);
  }

  /** A link shows the started server at once instead of after the next recovery pass. */
  private async follow(instanceId: string): Promise<void> {
    if (!this.options.links) return;
    for (const until = Date.now() + FOLLOW_MS; !this.closed && Date.now() < until;) {
      const instance = await this.options.store.managedDevServers.getInstance(instanceId);
      if (instance?.desired !== 'running') return;
      if (instance.state === 'running') return this.options.links.followManaged(instanceId);
      await pause(1_000);
    }
  }

  // ---- answering on the address of a paused server --------------------------

  private async answerForPaused(): Promise<void> {
    const held = this.options.local.heldPorts();
    const wanted = new Map<number, string>();
    for (const instance of await this.options.store.managedDevServers.listInstances({}))
      if (
        instance.localAccess &&
        instance.networkPort !== null &&
        !held.has(instance.networkPort) &&
        (mayWake(instance) || instance.state === 'starting')
      )
        wanted.set(instance.networkPort, instance.id);
    for (const [port, { instanceId }] of this.waiting)
      if (wanted.get(port) !== instanceId) await this.releasePort(port);
    for (const [port, instanceId] of wanted)
      if (!this.waiting.has(port) && !this.closed)
        await this.answerOn(port, instanceId).catch((error: unknown) =>
          this.options.log?.('verity: paused preview address is unavailable', {
            port,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
  }

  private async answerOn(port: number, instanceId: string): Promise<void> {
    const server = createServer((request, response) => {
      void this.answerVisit(instanceId, request, response).catch(() => response.destroy());
    });
    await listen(server, port, this.options.listenHost ?? '0.0.0.0');
    this.waiting.set(port, { instanceId, server });
  }

  private async answerVisit(
    instanceId: string,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    request.resume();
    const path = (request.url ?? '/').split('?', 1)[0];
    if (path === '/__verity/logo.png') {
      const logo = readFileSync(PREVIEW_LOGO_FILE);
      response.writeHead(200, { 'content-type': 'image/png' });
      response.end(logo);
      return;
    }
    // A tab left open asks every second whether its dev server is back; that is no visit.
    const probing =
      path!.startsWith('/__verity/') || (request.headers.accept ?? '').includes('vite-ping');
    const starting = !probing && (await this.visit(instanceId));
    const reload = request.method === 'GET' && !(request.url ?? '/').includes('?');
    response.writeHead(503, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'content-security-policy': PREVIEW_PAGE_CSP,
      'retry-after': starting ? '2' : '5',
      // The port changes hands as soon as the server runs; a kept connection would not.
      connection: 'close',
    });
    response.end(
      request.method === 'HEAD' ? undefined : starting ? startingPage(reload) : offlinePage(),
    );
  }

  private async releasePort(port: number): Promise<void> {
    const entry = this.waiting.get(port);
    if (!entry) return;
    this.waiting.delete(port);
    await closeServer(entry.server);
  }

  // ---- visits through an online link ----------------------------------------

  /**
   * The connector of an offline link reports a visit here, over the connector network and
   * with its own credential. The edge has checked the PIN before the connector hears of it.
   */
  private async openWakeServer(): Promise<void> {
    if (!this.options.links || this.wakeServer) return;
    const server = createServer((request, response) => {
      void this.answerWake(request, response).catch(() => response.destroy());
    });
    const host = await this.options.local.connectorAddress();
    const port = await listen(server, 0, this.options.listenHost ?? '0.0.0.0');
    this.wakeServer = server;
    this.options.links.wakeUrl = `http://${host}:${String(port)}/wake`;
  }

  private async answerWake(request: IncomingMessage, response: ServerResponse): Promise<void> {
    request.resume();
    const token = /^Bearer (\S{16,512})$/u.exec(request.headers.authorization ?? '')?.[1];
    const share =
      token === undefined || request.method !== 'POST'
        ? undefined
        : (await this.options.store.listPublicPreviewShares()).find(
            (candidate) =>
              candidate.state === 'active' &&
              candidate.expiresAt.getTime() > this.now() &&
              sameSecret(candidate.connectorToken, token),
          );
    const starting = share?.managedInstanceId ? await this.visit(share.managedInstanceId) : false;
    response.writeHead(share ? 200 : 401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ starting }));
  }
}

function sameSecret(expected: string, actual: string): boolean {
  const [a, b] = [Buffer.from(expected), Buffer.from(actual)];
  return a.length === b.length && timingSafeEqual(a, b);
}

function listen(server: Server, port: number, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      server.unref();
      const address = server.address();
      resolve(address !== null && typeof address === 'object' ? address.port : port);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}
