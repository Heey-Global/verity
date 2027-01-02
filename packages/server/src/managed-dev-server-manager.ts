import type { ManagedServerProviderSnapshot } from '@verity/events';
import {
  managedExitDetail,
  managedSiblingEnvironment,
  refreshLiveness,
  stopOrphanManagedProcesses,
  stopManagedServerUnlessGone,
  stopPreviousManagedRun,
  verifyRecoveryInstances,
} from './managed-dev-server-recovery.js';
import {
  assertManagedLogReader,
  currentManagedProviderSnapshot,
  managedSnapshotView,
  managedProviderApproved,
  managedRunApproved,
  approvedManagedRunAuthority,
  priorManagedSandbox,
  managedRunProviderCurrent,
} from './managed-dev-server-secrets.js';
import {
  PAUSED_DETAIL,
  type ManagedDevServerManagerOptions,
  type ManagedSessionCleanupSnapshot,
  type ManagedSessionContext as SessionContext,
} from './managed-dev-server-options.js';
export type {
  ManagedDevServerManagerOptions,
  ManagedDevServerRuntime,
  ManagedLocalShares,
} from './managed-dev-server-options.js';
import { ManagedDevServerLiveness } from './managed-dev-server-liveness.js';
import { MANAGED_LISTING_REUSE_MS, ManagedServerListings } from './managed-dev-server-listings.js';
import { ManagedDevServerError } from './managed-dev-server-error.js';
import {
  MANAGED_PROVIDER_CHANGED,
  managedApprovalScope,
  sameManagedProvider,
  type ManagedApprovalScope,
} from './managed-dev-server-approval-scope.js';
export { ManagedDevServerError };
import {
  ranApproved,
  type ManagedInstanceView,
  type ManagedServerView,
} from './managed-dev-server-views.js';
export type { ManagedInstanceView, ManagedServerView } from './managed-dev-server-views.js';
import { PreviewNetworkProtectionError } from './preview-network-policy.js';
import { DopplerSecretResolutionError } from './doppler-secret-resolver.js';
import { SecretPlaceholderUnavailableError } from './trusted-cli-placeholders.js';
import { secretApprovalNeedsDevice, type DeviceSignedApproval } from '@verity/secret-contracts';
import { ManagedDevServerApprovalNeededError } from './managed-dev-server-device-approval.js';
import { assertOwnApproval, personFor, type StartedBy } from './managed-dev-server-people.js';
export type { StartedBy } from './managed-dev-server-people.js';
import {
  ManagedDevServerConflictError,
  managedDevServerBindingsEqual,
  managedApprovalCovers,
  type ManagedDevServerSecretBinding,
  ManagedDevServerInputError,
  ManagedDevServerPortsFullError,
  type ManagedDevServerInstanceRecord,
  type ManagedDevServerRecord,
  type ProjectRecord,
} from '@verity/store';
import type { ListeningProcess } from './listening-ports.js';
import type { LocalPreviewShare } from './local-preview-manager.js';

/** Sandbox ports Verity hands out to managed instances. Internal only. */
const MANAGED_SANDBOX_PORTS: readonly number[] = Array.from(
  { length: 1000 },
  (_, index) => 41_000 + index,
);
/** A server that has not answered on its port by then is reported crashed. */
export const MANAGED_STARTUP_DEADLINE_MS = 60_000;
const MONITOR_INTERVAL_MS = 2_000;
/** Marks an instance whose start waits for its sandbox to wake. Supervision
 *  launches it as soon as the sandbox is up, whatever an earlier run left behind. */
const WAKING_DETAIL = 'Waking sandbox…';
/** A running server off its port this long, with its processes alive, is crashed. */
export const MANAGED_SILENT_LIMIT_MS = 30_000;
const MANAGED_SHARE_TTL_SECONDS = 30 * 86_400;

/**
 * Runs dev servers the agent set up (concept 2.6): starts them in a session's
 * worktree, tells starting from running from crashed by watching the tagged
 * listener, publishes them on the operator's network once approved, and brings
 * them back after a sandbox is recreated.
 */
export class ManagedDevServerManager {
  private readonly now: () => number;
  private readonly timer: ReturnType<typeof setInterval>;
  private ticking: Promise<void> | undefined;
  private reserved = new Set<number>();
  /** One mutation or supervision pass per project at a time, so a stop never
   *  races a pass that still believes the server should run. */
  private readonly locks = new Map<string, Promise<unknown>>();
  /** Publishing that failed waits before the next attempt instead of every tick. */
  private readonly publishRetryAt = new Map<string, number>();
  /** Running instances whose listener vanished while processes stayed alive. */
  private readonly missingSince = new Map<string, number>();
  /** Recent recovery starts per instance; a server killed hard over and over is
   *  reported instead of being restarted forever. */
  private readonly recoveries = new Map<string, number[]>();
  /** Last periodic status check per running instance (log trimming). */
  private readonly checkedAt = new Map<string, number>();
  /** Projects with an instance that should be running; they must not sleep. */
  private readonly liveness: ManagedDevServerLiveness;
  private readonly listings: ManagedServerListings;
  /** Sessions with such an instance; storage collection leaves their worktrees alone. */
  private activeSessions = new Set<string>();
  private readonly deletingSessions = new Set<string>();
  private readonly pendingLinkEnds = new Map<string, string | undefined>();
  private readonly pendingUnpublish = new Map<string, ManagedDevServerInstanceRecord>();
  private closed = false;

  constructor(private readonly options: ManagedDevServerManagerOptions) {
    this.now = options.now ?? Date.now;
    const evidenceMs = MANAGED_LISTING_REUSE_MS + 3 * MONITOR_INTERVAL_MS;
    this.liveness = new ManagedDevServerLiveness(this.now, evidenceMs);
    this.listings = new ManagedServerListings(this.now);
    this.timer = setInterval(() => void this.tick(true), MONITOR_INTERVAL_MS);
    this.timer.unref?.();
    void this.refreshReserved();
  }

  /** Running entries keep the sandbox awake, as an active share does (ADR 0020). */
  hasRunningServers(projectId: string): boolean {
    return this.liveness.running(projectId);
  }

  hasVerifiedInstance(instanceId: string): boolean {
    return this.liveness.verified(instanceId);
  }

  verifyRecoveryInstances(ids: readonly string[]): Promise<Set<string>> {
    return verifyRecoveryInstances(
      this.options,
      (project, userId) => this.inSandbox(project, userId),
      ids,
    );
  }

  /** Looks now at servers whose last check is late, instead of at the next pass. */
  refreshLiveness = (id: string) => refreshLiveness(this.liveness, this.servers, this, id);

  hasUnverifiedServers(projectId: string): boolean {
    return this.liveness.unverified(projectId);
  }

  /** Whether a server should be running in this person's own sandbox (ADR 0023 §4). */
  async hasRunningServersFor(projectId: string, userId: string): Promise<boolean> {
    return (await this.servers.listInstances({ projectId, desired: 'running' })).some(
      (instance) => instance.lastRunUserId === userId,
    );
  }

  /** Stop every server a person last ran in a project, when their access ends (ADR 0023 §6).
   * Neither supervision nor a visit restarts it; a later start runs it as whoever asks. */
  async stopForPerson(projectId: string, userId: string): Promise<void> {
    const project = await this.options.store.getProject(projectId);
    if (!project) return;
    await this.locked(projectId, async () => {
      for (const instance of await this.servers.listInstances({ projectId })) {
        if (instance.lastRunUserId !== userId) continue;
        if (instance.desired === 'running') await this.stopInstance(project, instance, null);
        else await this.servers.updateInstance(instance.id, { state: 'stopped', detail: null });
      }
    });
    await this.refreshReserved();
  }

  /** Whether a server this session started should be running in its worktree. */
  hasRunningSessionServers(sessionId: string): boolean {
    return this.activeSessions.has(sessionId);
  }

  private markActive(projectId: string, sessionId: string, instanceId: string): void {
    this.liveness.want(instanceId, projectId);
    this.activeSessions.add(sessionId);
  }

  /** Network ports reserved for instances; the ad hoc share allocator skips them. */
  reservedNetworkPorts(): ReadonlySet<number> {
    return this.reserved;
  }

  private locked<T>(projectId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(projectId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(work);
    const settled = next.catch(() => undefined);
    this.locks.set(projectId, settled);
    void settled.then(() => {
      if (this.locks.get(projectId) === settled) this.locks.delete(projectId);
    });
    return next;
  }

  private refreshQuietly(project: ProjectRecord): void {
    void Promise.resolve()
      .then(() => this.options.refreshListeners?.(project))
      .catch(() => undefined);
  }

  async close(): Promise<void> {
    this.closed = true;
    clearInterval(this.timer);
    await this.ticking;
    await Promise.all(this.locks.values());
  }

  private get servers() {
    return this.options.store.managedDevServers;
  }

  private async refreshReserved(): Promise<void> {
    try {
      this.reserved = await this.servers.reservedNetworkPorts();
    } catch {
      /* Keep the previous snapshot; the next reservation refreshes it. */
    }
  }

  private async sessionUnavailable(sessionId: string): Promise<boolean> {
    return (
      this.deletingSessions.has(sessionId) ||
      (await this.options.store.isSessionDeleting(sessionId)) ||
      (await this.options.store.getSession(sessionId)) === undefined
    );
  }

  private async assertStartAllowed(sessionId: string): Promise<void> {
    if (await this.sessionUnavailable(sessionId))
      throw new ManagedDevServerError('session is being deleted', 409);
  }

  private async context(sessionId: string): Promise<SessionContext> {
    if (
      this.deletingSessions.has(sessionId) ||
      (await this.options.store.isSessionDeleting(sessionId))
    )
      throw new ManagedDevServerError('session is being deleted', 409);
    const session = await this.options.store.getSession(sessionId);
    if (!session?.projectId || !session.worktree)
      throw new ManagedDevServerError('session not found', 404);
    const project = await this.options.store.getProject(session.projectId);
    if (!project) throw new ManagedDevServerError('project not found', 404);
    return { project, sessionId, worktree: session.worktree };
  }

  private async entry(projectId: string, idOrName: string): Promise<ManagedDevServerRecord> {
    const byId = await this.servers.get(idOrName);
    if (byId && byId.projectId === projectId) return byId;
    let byName: ManagedDevServerRecord | undefined;
    try {
      byName = await this.servers.getByName(projectId, idOrName);
    } catch {
      byName = undefined;
    }
    if (!byName) throw new ManagedDevServerError(`no server named "${idOrName}"`, 404);
    return byName;
  }

  private urlFor(instance: ManagedDevServerInstanceRecord): string | null {
    const share = this.shareFor(instance);
    return share?.url ?? null;
  }

  private shareFor(instance: ManagedDevServerInstanceRecord): LocalPreviewShare | undefined {
    const local = this.options.localShares;
    if (!local || instance.networkPort === null) return undefined;
    const share = local.heldPorts().get(instance.networkPort);
    return share && share.sessionId === instance.sessionId ? share : undefined;
  }

  // ---- entries ----------------------------------------------------------

  async view(sessionId: string): Promise<ManagedServerView[]> {
    const { project } = await this.context(sessionId);
    const [entries, instances, sessions] = await Promise.all([
      this.servers.list(project.id),
      this.servers.listInstances({ projectId: project.id }),
      this.options.store.listSessions(),
    ]);
    const names = new Map(sessions.map((session) => [session.sessionId, session.name ?? null]));
    return Promise.all(
      entries.map(async (entry) => {
        const snapshot = await currentManagedProviderSnapshot(
          this.options,
          project.id,
          entry.secretBindings,
        );
        const approved =
          entry.approved && (await managedProviderApproved(this.options, entry, snapshot));
        const own = instances.find(
          (instance) => instance.serverId === entry.id && instance.sessionId === sessionId,
        );
        const device =
          entry.secretBindings.length > 0 && snapshot
            ? await this.options.deviceApproval?.view(
                project.id,
                entry.id,
                entry,
                snapshot.secretDelivery,
              )
            : undefined;
        const runCurrent =
          entry.secretBindings.length === 0 ||
          own?.lastRunProviderAuthority === snapshot?.authority;
        return {
          id: entry.id,
          name: entry.name,
          command: entry.command,
          secretBindings: entry.secretBindings,
          ...managedSnapshotView(snapshot),
          ...device,
          workdir: entry.workdir,
          // For the next start: covered now and, for protected secrets, signed (ADR 0038).
          approved:
            approved &&
            managedApprovalCovers(entry, sessionId, this.now()) &&
            !(
              device &&
              secretApprovalNeedsDevice(device.secretApproval) &&
              !device.deviceApprovalExpiresAt
            ),
          accessSwitches: true as const,
          instance: own
            ? this.instanceView({ ...entry, approved: approved && runCurrent }, own)
            : null,
          elsewhere: instances
            .filter(
              (instance) =>
                instance.serverId === entry.id &&
                instance.sessionId !== sessionId &&
                (instance.state === 'running' || instance.state === 'starting'),
            )
            .map((instance) => ({
              instanceId: instance.id,
              sessionId: instance.sessionId,
              sessionName: names.get(instance.sessionId) ?? null,
            })),
        };
      }),
    );
  }

  private instanceView(
    entry: ManagedDevServerRecord,
    instance: ManagedDevServerInstanceRecord,
  ): ManagedInstanceView {
    const approved = ranApproved(entry, instance);
    const url = instance.state === 'running' && approved ? this.urlFor(instance) : null;
    return {
      id: instance.id,
      sessionId: instance.sessionId,
      state: instance.state,
      desired: instance.desired,
      detail: instance.detail,
      url,
      localShareId: url ? (this.shareFor(instance)?.id ?? null) : null,
      sandboxPort: instance.sandboxPort,
      awaitingApproval: instance.state === 'running' && !approved,
      localOn:
        instance.localAccess &&
        approved &&
        (instance.desired === 'running' || instance.state === 'crashed'),
      restartToApply:
        (instance.state === 'running' || instance.state === 'starting') &&
        (instance.lastRunCommand !== entry.command ||
          instance.lastRunWorkdir !== entry.workdir ||
          !managedDevServerBindingsEqual(instance.lastRunSecretBindings, entry.secretBindings)),
      startedAt: instance.startedAt?.toISOString() ?? null,
    };
  }

  async add(
    sessionId: string,
    input: {
      name: string;
      command: string;
      workdir?: string | undefined;
      secretBindings?: ManagedDevServerSecretBinding[] | undefined;
    },
    sandboxUserId?: string,
  ): Promise<ManagedDevServerRecord> {
    const { project } = await this.context(sessionId);
    await this.authorizeAgentBindings(sessionId, project.id, input.secretBindings, sandboxUserId);
    return this.translate(() => this.servers.create({ projectId: project.id, ...input }));
  }

  async update(
    sessionId: string,
    idOrName: string,
    patch: {
      name?: string | undefined;
      command?: string | undefined;
      workdir?: string | undefined;
      secretBindings?: ManagedDevServerSecretBinding[] | undefined;
    },
    sandboxUserId?: string,
  ): Promise<ManagedDevServerRecord> {
    const { project } = await this.context(sessionId);
    const entry = await this.entry(project.id, idOrName);
    await this.authorizeAgentBindings(
      sessionId,
      project.id,
      patch.secretBindings ?? entry.secretBindings,
      sandboxUserId,
    );
    const updated = await this.translate(() => this.servers.update(entry.id, patch));
    if (!updated) throw new ManagedDevServerError('server not found', 404);
    return updated;
  }

  /** Stops every instance of the entry, then deletes it and with it all its ports. */
  async remove(sessionId: string, idOrName: string): Promise<void> {
    const { project } = await this.context(sessionId);
    const entry = await this.entry(project.id, idOrName);
    await this.locked(project.id, async () => {
      for (const instance of await this.servers.listInstances({ serverId: entry.id }))
        await this.stopInstance(project, instance, 'Entry removed');
      await this.servers.delete(entry.id);
    });
    await this.refreshReserved();
  }

  private async authorizeAgentBindings(
    sessionId: string,
    projectId: string,
    bindings: readonly ManagedDevServerSecretBinding[] | undefined,
    sandboxUserId: string | undefined,
  ): Promise<void> {
    if (!bindings?.length || !this.options.authorizeBuiltinSecrets) return;
    await this.authorizeRequestedSecrets(
      projectId,
      bindings,
      () => personFor(this.options, sessionId, projectId, 'agent', sandboxUserId),
      false,
    );
  }

  private async authorizeRequestedSecrets(
    projectId: string,
    bindings: readonly ManagedDevServerSecretBinding[],
    resolvePerson: () => Promise<string | null>,
    describeRefusal = true,
  ): Promise<'execute' | 'code' | undefined> {
    try {
      return await this.options.authorizeBuiltinSecrets?.(projectId, bindings, resolvePerson);
    } catch (error) {
      if (error instanceof DopplerSecretResolutionError)
        throw new ManagedDevServerError(
          describeRefusal
            ? error.message
            : 'You cannot use one or more secrets required by this server.',
          403,
        );
      if (error instanceof ManagedDevServerError) throw error;
      throw new ManagedDevServerError('Secret access could not be verified.', 503); // Retryable.
    }
  }

  /** The operator approves exactly what they were shown. */
  async approve(
    sessionId: string,
    idOrName: string,
    seen: {
      providerSnapshot?: ManagedServerProviderSnapshot | null | undefined;
      command: string;
      workdir: string;
      secretBindings?: ManagedDevServerSecretBinding[] | undefined;
    },
    options: {
      local?: boolean | undefined;
      approvedBy?: string | null | undefined;
      deviceApproval?: DeviceSignedApproval | undefined;
      scope?: ManagedApprovalScope | undefined;
    } = {},
  ): Promise<ManagedServerView[]> {
    const { project } = await this.context(sessionId);
    const entry = await this.entry(project.id, idOrName);
    await this.locked(project.id, async () => {
      let providerAuthority: string | undefined;
      let requiredSecretPermission: 'execute' | 'code' | undefined;
      if (seen.secretBindings?.length) {
        const current = await currentManagedProviderSnapshot(
          this.options,
          project.id,
          seen.secretBindings,
        );
        if (!current?.authority || !sameManagedProvider(seen.providerSnapshot, current))
          throw new ManagedDevServerError(MANAGED_PROVIDER_CHANGED, 409);
        await this.options.deviceApproval?.check(
          project.id,
          entry.id,
          seen,
          current.secretDelivery,
          options.deviceApproval,
        );
        requiredSecretPermission = await this.authorizeRequestedSecrets(
          project.id,
          seen.secretBindings,
          () => Promise.resolve(options.approvedBy ?? null),
        );
        providerAuthority = current.authority;
      }
      const approved = await this.servers.approve(entry.id, {
        ...seen,
        ...(providerAuthority === undefined ? {} : { providerAuthority }),
        approvedBy: options.approvedBy ?? null,
        requiredSecretPermission,
        ...managedApprovalScope(options.scope, sessionId, this.now()),
        // Kept only where it was checked against what it approves.
        ...(seen.secretBindings?.length && this.options.deviceApproval
          ? { deviceApproval: options.deviceApproval }
          : {}),
      });
      if (!approved)
        throw new ManagedDevServerError(
          'The command changed in the meantime. Review it again before approving.',
          409,
        );
      let instance = (await this.servers.listInstances({ serverId: entry.id, sessionId }))[0];
      // Approved from Shared online: the operator agreed to a public link, not
      // to opening the server on the network.
      if (instance && options.local === false) {
        instance =
          (await this.servers.updateInstance(instance.id, {
            localAccess: false,
            accessStartedAt: new Date(this.now()),
          })) ?? instance;
        try {
          await this.unpublish(instance);
        } catch (error) {
          if (!(await this.hasLivePublicLink(instance)))
            await this.stopInstance(project, instance, null);
          throw error;
        }
      }
      if (instance?.state === 'running') await this.publish(project, instance);
    });
    return this.view(sessionId);
  }

  private async translate<T>(operation: () => Promise<T>): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof ManagedDevServerConflictError)
        throw new ManagedDevServerError(error.message, 409);
      if (error instanceof ManagedDevServerInputError)
        throw new ManagedDevServerError(error.message, 400);
      throw error;
    }
  }

  // ---- lifecycle --------------------------------------------------------

  /**
   * `local` is the operator's Local switch for this start: true from the Local
   * switch, false when Shared online starts the server alone. Absent, a running
   * instance keeps what it had; an agent start of a stopped one without a live
   * public link turns Local on, so no server runs with no access left and
   * nothing to stop it.
   */
  async start(
    sessionId: string,
    idOrName: string,
    by: StartedBy,
    options: { local?: boolean | undefined; person?: string | null | undefined } = {},
  ): Promise<ManagedServerView> {
    const context = await this.context(sessionId);
    const person = await personFor(this.options, sessionId, context.project.id, by, options.person);
    const entry = await this.locked(context.project.id, async () => {
      const entry = await this.entry(context.project.id, idOrName);
      if (by !== 'recovery' && entry.secretBindings.length)
        await this.authorizeRequestedSecrets(
          context.project.id,
          entry.secretBindings,
          () => Promise.resolve(person),
          by !== 'agent',
        );
      if (by === 'operator' || entry.secretBindings.length > 0) {
        if (!managedApprovalCovers(entry, sessionId, this.now()))
          throw new ManagedDevServerError('Review and approve the command first', 409);
      }
      await this.startEntry(context, entry, by, options.local, person);
      return entry;
    });
    return this.viewOf(sessionId, entry.id);
  }

  /** Switches local publishing and stops the server when its last access ends. */
  async setLocal(
    sessionId: string,
    idOrName: string,
    on: boolean,
    person: string | null = null,
  ): Promise<ManagedServerView> {
    const context = await this.context(sessionId);
    const { project } = context;
    const entry = await this.locked(project.id, async () => {
      const entry = await this.entry(project.id, idOrName);
      if (
        on &&
        (!managedApprovalCovers(entry, sessionId, this.now()) ||
          !(await managedProviderApproved(this.options, entry)))
      )
        throw new ManagedDevServerError('Review and approve the command first', 409);
      const instance = (await this.servers.listInstances({ serverId: entry.id, sessionId }))[0];
      if (on) {
        // Reuse the process only while its command and authority still match.
        if (instance && (instance.state === 'running' || instance.state === 'starting')) {
          const authority = await managedRunProviderCurrent(this.options.store, instance);
          if (authority === undefined) {
            await this.unpublish(instance);
            throw new ManagedDevServerError(
              'Doppler access could not be verified. Try again.',
              503,
            );
          }
          if (!authority || !ranApproved(entry, instance)) {
            assertOwnApproval(entry, 'operator', person);
            await this.authorizeRequestedSecrets(project.id, entry.secretBindings, () =>
              Promise.resolve(person),
            );
            await this.stopInstance(project, instance, null);
            await this.startEntry(context, entry, 'operator', true, person);
            return entry;
          }
          const required = await this.authorizeRequestedSecrets(
            project.id,
            entry.secretBindings,
            () => Promise.resolve(person),
          );
          if (required) assertOwnApproval(entry, 'operator', person);
          const updated = await this.servers.updateInstance(instance.id, { localAccess: true });
          if (updated?.state === 'running') await this.publish(project, updated);
          return entry;
        }
        await this.startEntry(context, entry, 'operator', true, person);
        return entry;
      }
      if (!instance) return entry;
      await this.servers.updateInstance(instance.id, { localAccess: false });
      if (!(await this.hasLivePublicLink(instance))) {
        // Persist stop intent before attempting edge cleanup: a Core restart
        // must not forget that switching off the last access stopped this run.
        await this.stopInstance(project, instance, null);
      } else {
        await this.unpublish(instance);
        this.refreshQuietly(project);
      }
      this.pendingLinkEnds.delete(instance.id);
      return entry;
    });
    return this.viewOf(sessionId, entry.id);
  }

  /**
   * A public link of a managed instance ended: stopped by the operator, expired,
   * or removed by the Uplink. With Local off nothing is left that anyone can
   * open, so the server stops instead of running unnoticed.
   */
  async publicLinkEnded(instanceId: string, shareId?: string): Promise<void> {
    this.pendingLinkEnds.set(instanceId, shareId);
    try {
      const instance = await this.servers.getInstance(instanceId);
      if (instance && !instance.localAccess && instance.desired === 'running') {
        const project = await this.options.store.getProject(instance.projectId);
        if (project)
          await this.locked(project.id, async () => {
            const current = await this.servers.getInstance(instanceId);
            if (!current || current.localAccess || current.desired !== 'running') return;
            if (shareId) {
              const ended = await this.options.store.getPublicPreviewShare(shareId);
              if (
                !ended ||
                ((current.accessStartedAt ?? current.startedAt) &&
                  (ended.revokedAt ?? ended.updatedAt).getTime() <
                    (current.accessStartedAt ?? current.startedAt)!.getTime())
              )
                return;
            }
            if (await this.hasLivePublicLink(current)) return;
            await this.stopInstance(project, current, null, true);
          });
      }
      this.pendingLinkEnds.delete(instanceId);
    } catch {
      // The link is already terminal; supervision must retry its cleanup.
    }
  }

  private async hasLivePublicLink(instance: ManagedDevServerInstanceRecord): Promise<boolean> {
    const shares = await this.options.store.listPublicPreviewShares(instance.projectId);
    const now = this.now();
    return shares.some(
      (share) =>
        share.managedInstanceId === instance.id &&
        (share.state === 'creating' || share.state === 'active') &&
        share.expiresAt.getTime() > now,
    );
  }

  async restart(
    sessionId: string,
    idOrName: string,
    by: StartedBy,
    operator: string | null = null,
  ): Promise<ManagedServerView> {
    const context = await this.context(sessionId);
    const person = await personFor(this.options, sessionId, context.project.id, by, operator);
    const entry = await this.locked(context.project.id, async () => {
      const entry = await this.entry(context.project.id, idOrName);
      if (by !== 'recovery' && entry.secretBindings.length)
        await this.authorizeRequestedSecrets(
          context.project.id,
          entry.secretBindings,
          () => Promise.resolve(person),
          by !== 'agent',
        );
      // Refuse before stopping: a restart that cannot start must not kill what runs.
      if (
        (by === 'operator' || entry.secretBindings.length > 0) &&
        (!managedApprovalCovers(entry, sessionId, this.now()) ||
          !(await managedProviderApproved(this.options, entry)))
      )
        throw new ManagedDevServerError('Review and approve the command first', 409);
      assertOwnApproval(entry, by, person);
      const instance = (await this.servers.listInstances({ serverId: entry.id, sessionId }))[0];
      if (instance) await this.stopInstance(context.project, instance, null);
      // Restart keeps the switches; with both off it turns Local on.
      const local =
        instance && !instance.localAccess && (await this.hasLivePublicLink(instance))
          ? undefined
          : true;
      await this.startEntry(context, entry, by, by === 'operator' ? local : undefined, person);
      return entry;
    });
    return this.viewOf(sessionId, entry.id);
  }

  async stop(
    sessionId: string,
    idOrName: string,
    options: { onlyIfUnshared?: boolean | undefined } = {},
  ): Promise<ManagedServerView> {
    const { project } = await this.context(sessionId);
    const entry = await this.entry(project.id, idOrName);
    await this.locked(project.id, async () => {
      const instance = (await this.servers.listInstances({ serverId: entry.id, sessionId }))[0];
      if (
        instance &&
        options.onlyIfUnshared &&
        (instance.localAccess || (await this.hasLivePublicLink(instance)))
      )
        return;
      if (instance) await this.stopInstance(project, instance, null);
    });
    return this.viewOf(sessionId, entry.id);
  }

  /** Stops an unused server; its next visit starts it again. False when it is in use. */
  async pause(seen: ManagedDevServerInstanceRecord): Promise<boolean> {
    const project = await this.options.store.getProject(seen.projectId);
    if (!project) return false;
    return this.locked(project.id, async () => {
      const current = await this.servers.getInstance(seen.id);
      if (current?.desired !== 'running' || (await this.hasLivePublicLink(current))) return false;
      await this.stopInstance(project, current, PAUSED_DETAIL, true);
      return true;
    });
  }

  async stopElsewhere(sessionId: string, instanceId: string): Promise<ManagedServerView[]> {
    const { project } = await this.context(sessionId);
    const instance = await this.servers.getInstance(instanceId);
    if (!instance || instance.projectId !== project.id)
      throw new ManagedDevServerError('instance not found', 404);
    await this.locked(project.id, () => this.stopInstance(project, instance, null));
    return this.view(sessionId);
  }

  async status(sessionId: string, idOrName: string): Promise<ManagedServerView> {
    const { project } = await this.context(sessionId);
    const entry = await this.entry(project.id, idOrName);
    return this.viewOf(sessionId, entry.id);
  }

  async logs(sessionId: string, idOrName: string, requester: string, lines = 300): Promise<string> {
    const { project } = await this.context(sessionId);
    const entry = await this.entry(project.id, idOrName);
    const instance = (await this.servers.listInstances({ serverId: entry.id, sessionId }))[0];
    if (!instance) return '';
    await assertManagedLogReader(this.options.store, instance, requester);
    return this.options.runtime.managedServerLogs(
      await this.inSandbox(project, instance.lastRunUserId),
      instance.id,
      lines,
    );
  }

  async captureSessionCleanup(sessionId: string): Promise<ManagedSessionCleanupSnapshot> {
    const [session, instances] = await Promise.all([
      this.options.store.getSession(sessionId),
      this.servers.listInstances({ sessionId }),
    ]);
    return {
      sessionId,
      projectId: session?.projectId ?? instances[0]?.projectId ?? null,
      instanceIds: instances.map((instance) => instance.id),
    };
  }

  async cleanupDeletedSession(
    snapshot: ManagedSessionCleanupSnapshot,
  ): Promise<'clean' | 'deferred'> {
    this.deletingSessions.add(snapshot.sessionId);
    const projectId = snapshot.projectId;
    if (projectId === null) return 'clean';
    return this.locked(projectId, async () => {
      const project = await this.options.store.getProject(projectId);
      if (!project || snapshot.instanceIds.length === 0) return 'clean';
      if (project.state !== 'active' || !project.containerName) return 'deferred';
      for (const instanceId of snapshot.instanceIds) {
        const instance = await this.servers.getInstance(instanceId);
        await this.options.runtime.stopManagedServer(
          await this.inSandbox(project, instance?.lastRunUserId ?? null),
          instanceId,
        );
        this.pendingUnpublish.delete(instanceId);
        this.pendingLinkEnds.delete(instanceId);
        this.publishRetryAt.delete(instanceId);
      }
      await this.refreshReserved();
      this.refreshQuietly(project);
      return 'clean';
    });
  }

  /**
   * Called before a session is deleted or moved: its processes must not outlive
   * its worktree. A move also forgets the instances, which belong to the source
   * project and would otherwise hold their network ports forever.
   */
  async stopSession(sessionId: string, options: { forget?: boolean } = {}): Promise<void> {
    const instances = await this.servers.listInstances({ sessionId });
    const session = await this.options.store.getSession(sessionId);
    const project = session?.projectId
      ? await this.options.store.getProject(session.projectId)
      : undefined;
    const work = async () => {
      for (const instance of instances) {
        if (project) await this.stopInstance(project, instance, null).catch(() => undefined);
        if (options.forget) await this.servers.deleteInstance(instance.id);
      }
    };
    if (project) await this.locked(project.id, work);
    else await work();
    await this.refreshReserved();
  }

  private async viewOf(sessionId: string, serverId: string): Promise<ManagedServerView> {
    const view = (await this.view(sessionId)).find((server) => server.id === serverId);
    if (!view) throw new ManagedDevServerError('server not found', 404);
    return view;
  }

  /** Route runtime calls through the container that owns the instance. */
  private async inSandbox(
    project: ProjectRecord,
    userId: string | null,
    start = false,
  ): Promise<ProjectRecord> {
    if (this.options.sandboxContainer === undefined) return project;
    return {
      ...project,
      containerName: await this.options.sandboxContainer(project, userId, start),
    };
  }

  private async startEntry(
    context: SessionContext,
    entry: ManagedDevServerRecord,
    by: StartedBy,
    local?: boolean,
    person: string | null = null,
  ): Promise<void> {
    const { project, sessionId } = context;
    await this.assertStartAllowed(sessionId);
    assertOwnApproval(entry, by, person);
    if ((project.state === 'sleeping' || project.state === 'waking') && this.options.wakeSandbox) {
      const instance = await this.servers.ensureInstance({
        serverId: entry.id,
        sessionId,
        sandboxPorts: MANAGED_SANDBOX_PORTS,
      });
      const authority =
        by === 'recovery'
          ? instance.lastRunProviderAuthority
          : entry.secretBindings.length === 0
            ? null
            : ((await this.servers.approvedProviderAuthority(entry.id)) ?? null);
      const access =
        local ?? (by === 'agent' && !(await this.hasLivePublicLink(instance)) ? true : undefined);
      await this.servers.updateInstance(instance.id, {
        ...(access !== undefined ? { localAccess: access } : {}),
        desired: 'running',
        state: 'starting',
        detail: WAKING_DETAIL,
        lastRunProviderAuthority: authority,
        previousRunSandboxUserId: priorManagedSandbox(
          instance,
          by === 'recovery' ? instance.lastRunUserId : person,
        ),
        lastRunCommand:
          by === 'recovery' ? (instance.lastRunCommand ?? entry.command) : entry.command,
        lastRunSecretBindings:
          by === 'recovery' ? instance.lastRunSecretBindings : entry.secretBindings,
        lastRunUserId: by === 'recovery' ? instance.lastRunUserId : person,
        lastRunWorkdir:
          by === 'recovery' ? (instance.lastRunWorkdir ?? entry.workdir) : entry.workdir,
        startedAt: new Date(this.now()),
        accessStartedAt:
          by === 'recovery'
            ? (instance.accessStartedAt ?? instance.startedAt ?? new Date(this.now()))
            : new Date(this.now()),
      });
      await this.assertStartAllowed(sessionId);
      this.markActive(project.id, sessionId, instance.id);
      void this.options
        .wakeSandbox(project.id, sessionId)
        .catch((error: unknown) =>
          this.servers.updateInstance(instance.id, {
            desired: 'stopped',
            state: 'crashed',
            detail: `The sandbox did not wake: ${error instanceof Error ? error.message : String(error)}`,
          }),
        )
        .catch(() => undefined);
      return;
    }
    if (project.state !== 'active' || !project.containerName)
      throw new ManagedDevServerError('the project sandbox is not running', 409);
    // Recovery keeps the original runner's sandbox (ADR 0023 §4).
    let previous = (await this.servers.listInstances({ serverId: entry.id, sessionId }))[0];
    // A start queued during wake already names the new runner, so only the
    // persisted handoff still points at the sandbox whose process may survive.
    if (previous?.previousRunSandboxUserId != null)
      previous = await this.stopPriorRun(project, previous).catch(() => {
        throw new ManagedDevServerError('The previous run could not be stopped. Try again.', 503);
      });
    const runAs = by === 'recovery' ? (previous?.lastRunUserId ?? null) : person;
    const target = await this.inSandbox(project, runAs, true);
    if (
      previous !== undefined &&
      previous.lastRunUserId !== runAs &&
      this.options.sandboxContainer !== undefined
    ) {
      await this.inSandbox(project, previous.lastRunUserId)
        .then((old) => this.options.runtime.stopManagedServer(old, previous.id))
        .catch(() => undefined);
    }
    const processes = await this.options.runtime
      .listListeningProcesses(target, { fresh: true })
      .catch(() => []);
    const busy = new Set(processes.map((process) => process.port));
    let instance = await this.servers.ensureInstance({
      serverId: entry.id,
      sessionId,
      sandboxPorts: MANAGED_SANDBOX_PORTS,
      avoid: busy,
    });
    if (local !== undefined && instance.localAccess !== local)
      instance =
        (await this.servers.updateInstance(instance.id, { localAccess: local })) ?? instance;
    if (by === 'operator') {
      this.pendingLinkEnds.delete(instance.id);
      if (local === false)
        instance =
          (await this.servers.updateInstance(instance.id, {
            accessStartedAt: new Date(this.now()),
          })) ?? instance;
    }
    if (local === false) await this.unpublish(instance);
    const status = await this.options.runtime
      .managedServerStatus(target, instance.id)
      .catch(() => ({ alive: false, exitCode: null }));
    const sameProvider =
      !status.alive || (await managedRunProviderCurrent(this.options.store, instance));
    if (sameProvider === undefined) {
      await this.unpublish(instance);
      throw new ManagedDevServerError('Doppler access could not be verified. Try again.', 503);
    }
    if (
      status.alive &&
      (instance.state === 'running' || instance.state === 'starting') &&
      (by !== 'operator' || ranApproved(entry, instance)) &&
      sameProvider &&
      instance.detail !== WAKING_DETAIL &&
      !(await this.options.placeholderRestartDue?.(instance, target))
    ) {
      this.markActive(project.id, sessionId, instance.id);
      return;
    }
    if (
      local === undefined &&
      by === 'agent' &&
      !instance.localAccess &&
      !(await this.hasLivePublicLink(instance))
    )
      instance =
        (await this.servers.updateInstance(instance.id, { localAccess: true })) ?? instance;
    if (!sameProvider) await this.unpublish(instance).catch(() => undefined);
    if (status.alive) await this.options.runtime.stopManagedServer(target, instance.id);
    const holder = processes.find((process) => process.port === instance.sandboxPort);
    if (holder && holder.instanceId !== instance.id) {
      const moved = await this.servers.moveSandboxPort(instance.id, MANAGED_SANDBOX_PORTS, busy);
      if (moved) instance = moved;
    }
    const command = by === 'recovery' ? (instance.lastRunCommand ?? entry.command) : entry.command;
    const workdir = by === 'recovery' ? (instance.lastRunWorkdir ?? entry.workdir) : entry.workdir;
    const secretBindings =
      by === 'recovery' ? instance.lastRunSecretBindings : entry.secretBindings;
    const start = { sessionId, now: this.now() };
    if (
      secretBindings.length > 0 &&
      !(await this.servers.isApproved(entry.id, command, workdir, secretBindings, start))
    ) {
      await this.servers.updateInstance(instance.id, {
        desired: 'stopped',
        state: 'crashed',
        detail: 'Review and approve the secret bindings first.',
      });
      return;
    }
    const siblings = await managedSiblingEnvironment(this.servers, project.id, sessionId, entry.id);
    let secrets: { env: string; value: string }[] = [];
    let runAuthority: string | null = null;
    try {
      if (secretBindings.length > 0) {
        const queued = instance.detail === WAKING_DETAIL;
        const approval = async () => {
          const current =
            by !== 'recovery' || (await managedRunProviderCurrent(this.options.store, instance));
          if (current === undefined)
            throw new ManagedDevServerError('Secret access could not be verified.', 503);
          if (!current) return undefined;
          const rule = await this.authorizeRequestedSecrets(project.id, secretBindings, () =>
            Promise.resolve(runAs),
          );
          return approvedManagedRunAuthority(this.options.store, instance, queued, runAs, rule);
        };
        const approvedAuthority = await approval();
        if (
          approvedAuthority === undefined ||
          approvedAuthority !==
            (await currentManagedProviderSnapshot(this.options, project.id, secretBindings))
              ?.authority
        )
          throw new Error('provider authority changed');
        if (!this.options.resolveSecrets) throw new Error('secret resolver unavailable');
        secrets = await this.options.resolveSecrets(
          project.id,
          secretBindings,
          approvedAuthority,
          runAs,
          instance.id,
          { serverId: entry.id, command, workdir },
        );
        if (
          approvedAuthority !==
            (await currentManagedProviderSnapshot(this.options, project.id, secretBindings))
              ?.authority ||
          approvedAuthority !== (await approval()) ||
          !(await this.servers.isApproved(entry.id, command, workdir, secretBindings, start))
        )
          throw new Error('provider authority changed');
        runAuthority = approvedAuthority;
      }
    } catch (error) {
      await this.options.releaseSecrets?.(instance.id);
      if (by === 'recovery' && error instanceof ManagedDevServerError && error.statusCode === 503)
        return;
      await this.servers.updateInstance(instance.id, {
        desired: 'stopped',
        state: 'crashed',
        lastRunUserId: runAs,
        detail:
          error instanceof DopplerSecretResolutionError && error.phase === 'Doppler connection'
            ? 'Could not resolve server secrets: the person who started it has not connected Doppler for this project. No server was started.'
            : error instanceof SecretPlaceholderUnavailableError ||
                error instanceof ManagedDevServerApprovalNeededError
              ? error.message
              : 'Could not validate or resolve server secrets. Review the provider and approve again. No server was started.',
      });
      return;
    }
    await this.assertStartAllowed(sessionId);
    const result = await this.options.runtime.startManagedServer(target, {
      instanceId: instance.id,
      ...(secrets.length > 0 ? { secrets } : {}),
      command: command.replaceAll('{port}', String(instance.sandboxPort)),
      worktree: this.options.sandboxWorktree(project, context.worktree),
      workdir,
      env: {
        ...siblings,
        PORT: String(instance.sandboxPort),
        VERITY_SESSION_ID: sessionId,
      },
    });
    if (await this.sessionUnavailable(sessionId)) {
      if (result.ok) await this.options.runtime.stopManagedServer(target, instance.id);
      throw new ManagedDevServerError('session is being deleted', 409);
    }
    const now = new Date(this.now());
    if (!result.ok) {
      await this.servers.updateInstance(instance.id, {
        desired: 'stopped',
        state: 'crashed',
        // A secret-bearing start only ever reports the runtime's fixed refusals.
        detail: result.reason,
        lastRunCommand: command,
        lastRunSecretBindings: secretBindings,
        lastRunProviderAuthority: runAuthority,
        lastRunUserId: runAs,
        lastRunWorkdir: workdir,
      });
      return;
    }
    this.markActive(project.id, sessionId, instance.id);
    await this.servers.updateInstance(instance.id, {
      desired: 'running',
      state: 'starting',
      detail: null,
      lastRunCommand: command,
      lastRunSecretBindings: secretBindings,
      lastRunProviderAuthority: runAuthority,
      lastRunUserId: runAs,
      lastRunWorkdir: workdir,
      startedAt: now,
      accessStartedAt:
        by === 'recovery' ? (instance.accessStartedAt ?? instance.startedAt ?? now) : now,
      lastRanAt: now,
    });
    this.options.log?.('verity: managed dev server starting', {
      projectId: project.id,
      sessionId,
      serverId: entry.id,
      by,
    });
  }

  /** Starts the instance again with what last ran; whether it was changed. */
  private async recover(
    project: ProjectRecord,
    instance: ManagedDevServerInstanceRecord,
    entry: ManagedDevServerRecord,
  ): Promise<boolean> {
    const session = await this.options.store.getSession(instance.sessionId);
    if (!session?.worktree) return false;
    const context = { project, sessionId: instance.sessionId, worktree: session.worktree };
    await this.startEntry(context, entry, 'recovery');
    return true;
  }

  private async stopPriorRun(project: ProjectRecord, instance: ManagedDevServerInstanceRecord) {
    return stopPreviousManagedRun(this.options, instance, (userId) =>
      this.inSandbox(project, userId),
    );
  }

  private async stopInstance(
    project: ProjectRecord,
    instance: ManagedDevServerInstanceRecord,
    detail: string | null,
    retryOnFailure = false,
  ): Promise<void> {
    this.liveness.remove(instance.id);
    const retry = retryOnFailure || instance.previousRunSandboxUserId != null;
    if (!retry) await this.servers.updateInstance(instance.id, { desired: 'stopped' });
    try {
      await this.unpublish(instance);
    } finally {
      if (project.state === 'active' && project.containerName)
        await this.stopPriorRun(project, instance)
          .then(() => this.inSandbox(project, instance.lastRunUserId))
          .then((target) => stopManagedServerUnlessGone(this.options, target, instance.id))
          .catch((error: unknown) => {
            if (retry) throw error;
          });
      await this.servers.updateInstance(instance.id, {
        desired: 'stopped',
        state: 'stopped',
        detail,
        ...(instance.state === 'running' ? { lastRanAt: new Date(this.now()) } : {}),
      });
    }

    this.refreshQuietly(project);
  }

  private async publish(
    project: ProjectRecord,
    instance: ManagedDevServerInstanceRecord,
  ): Promise<void> {
    const local = this.options.localShares;
    if (!local || !instance.localAccess || (await this.sessionUnavailable(instance.sessionId)))
      return;
    if (!(await managedRunApproved(this.options.store, instance))) {
      await this.unpublish(instance);
      return;
    }
    const existing = this.shareFor(instance);
    if (existing && existing.expiresAt.getTime() - this.now() > 86_400_000) return;
    if (existing) await this.options.localShares?.stop(existing.id).catch(() => false);
    if ((this.publishRetryAt.get(instance.id) ?? 0) > this.now()) return;
    const held = local.heldPorts();
    const externallyUsed = new Set(
      [...held.entries()]
        .filter(
          ([port, share]) =>
            port !== instance.networkPort || share.sessionId !== instance.sessionId,
        )
        .map(([port]) => port),
    );
    let reservation: { port: number; evictedInstanceId?: string };
    try {
      reservation = await this.servers.reserveNetworkPort(instance.id, this.options.networkPorts, {
        protect: this.options.protectedInstances?.() ?? new Set(),
        externallyUsed,
      });
    } catch (error) {
      if (error instanceof ManagedDevServerPortsFullError) {
        await this.servers.updateInstance(instance.id, {
          detail:
            'All network ports are in use. Stop another server or enlarge VERITY_LOCAL_PREVIEW_PORT_RANGE.',
        });
        return;
      }
      throw error;
    }
    await this.refreshReserved();
    try {
      await this.assertStartAllowed(instance.sessionId);
      const share = await local.create(instance.sessionId, {
        targetPort: instance.sandboxPort,
        ttlSeconds: MANAGED_SHARE_TTL_SECONDS,
        networkPort: reservation.port,
        managedInstanceId: instance.id,
      });
      if (
        (await this.sessionUnavailable(instance.sessionId)) ||
        !(await managedRunProviderCurrent(this.options.store, instance))
      ) {
        await local.stop(share.id);
        return;
      }
      this.publishRetryAt.delete(instance.id);
      if (instance.detail) await this.servers.updateInstance(instance.id, { detail: null });
    } catch (error) {
      await this.servers.releaseNetworkPort(instance.id);
      await this.refreshReserved();
      this.publishRetryAt.set(instance.id, this.now() + 30_000);
      await this.servers.updateInstance(instance.id, {
        detail:
          error instanceof PreviewNetworkProtectionError
            ? error.message
            : 'Could not open it on your network yet. Retrying shortly.',
      });
      this.options.log?.('verity: managed dev server could not publish locally', {
        projectId: project.id,
        instanceId: instance.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async unpublish(instance: ManagedDevServerInstanceRecord): Promise<void> {
    try {
      const share = this.shareFor(instance);
      if (share) await this.options.localShares?.stop(share.id);
      this.pendingUnpublish.delete(instance.id);
    } catch (error) {
      this.pendingUnpublish.set(instance.id, instance);
      throw error;
    }
  }

  /**
   * Stops tagged processes whose instance no longer exists, for example after a
   * delete path that removed the rows without stopping the processes first.
   * Fed by every listener scan of the project.
   */
  sweepOrphans(project: ProjectRecord, processes: readonly ListeningProcess[]): Promise<void> {
    this.listings.drop(project.id);
    const tags = new Set(
      processes.flatMap((process) => (process.instanceId ? [process.instanceId] : [])),
    );
    if (tags.size === 0 || this.closed) return Promise.resolve();
    return this.locked(project.id, () =>
      stopOrphanManagedProcesses(this.options, project, tags),
    ).catch(() => undefined);
  }

  /** `reuse` relies on a recent scan for servers it showed healthy. */
  tick(reuse = false): Promise<void> {
    if (this.closed || this.options.canSupervise?.() === false) return Promise.resolve();
    this.ticking ??= this.supervise(reuse).finally(() => {
      this.ticking = undefined;
    });
    return this.ticking;
  }

  private async supervise(reuse: boolean): Promise<void> {
    for (const instance of this.pendingUnpublish.values()) {
      await this.locked(instance.projectId, async () => {
        const current = await this.servers.getInstance(instance.id);
        if (current?.localAccess && current.desired === 'running') {
          this.pendingUnpublish.delete(instance.id);
          return;
        }
        await this.unpublish(current ?? instance);
      }).catch(() => undefined);
    }
    for (const [id, shareId] of this.pendingLinkEnds) await this.publicLinkEnded(id, shareId);
    let instances: ManagedDevServerInstanceRecord[];
    try {
      instances = await this.servers.listInstances({ desired: 'running' });
    } catch {
      return;
    }
    const byProject = new Map<string, ManagedDevServerInstanceRecord[]>();
    for (const instance of instances)
      byProject.set(instance.projectId, [...(byProject.get(instance.projectId) ?? []), instance]);
    this.liveness.reconcile(instances);
    this.activeSessions = new Set(instances.map((instance) => instance.sessionId));
    for (const [projectId, group] of byProject) {
      try {
        await this.locked(projectId, () => this.superviseProject(projectId, group, reuse));
      } catch (error) {
        this.options.log?.('verity: managed dev server supervision failed', {
          projectId,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  private async superviseProject(
    projectId: string,
    instances: ManagedDevServerInstanceRecord[],
    reuse: boolean,
  ): Promise<void> {
    const project = await this.options.store.getProject(projectId);
    if (!project || project.state !== 'active' || !project.containerName) return;
    const listing = this.listings.pass(project, this.options.runtime, reuse);
    let changed = false;
    for (const snapshot of instances) {
      const saved = await this.servers.getInstance(snapshot.id);
      if (!saved || saved.desired !== 'running') continue;
      const instance = await this.stopPriorRun(project, saved).catch(() => undefined);
      if (!instance) continue;
      if (!instance.localAccess) {
        await this.unpublish(instance).catch(() => undefined);
        const links = await this.options.store.listPublicPreviewShares(projectId);
        const live = links.some(
          (link) =>
            link.managedInstanceId === instance.id &&
            (link.state === 'active' || link.state === 'creating') &&
            link.expiresAt.getTime() > this.now(),
        );
        const ended = links.some(
          (link) =>
            link.managedInstanceId === instance.id &&
            (link.state === 'revoked' || link.state === 'expired' || link.state === 'failed') &&
            (instance.accessStartedAt ?? instance.startedAt) &&
            (link.revokedAt ?? link.updatedAt).getTime() >
              (instance.accessStartedAt ?? instance.startedAt)!.getTime(),
        );
        if (!live && ended) {
          await this.stopInstance(project, instance, null, true).catch(() => undefined);
          changed = true;
          continue;
        }
      }
      const entry = await this.servers.get(instance.serverId);
      if (!entry) continue;
      const waking = instance.state === 'starting' && instance.detail === WAKING_DETAIL;
      const authority = await managedRunProviderCurrent(this.options.store, instance);
      if (authority === undefined) {
        await this.unpublish(instance).catch(() => undefined);
        continue;
      }
      if (
        !authority ||
        (waking &&
          instance.lastRunSecretBindings.length > 0 &&
          instance.lastRunUserId !== null &&
          entry.approvedBy !== instance.lastRunUserId)
      ) {
        await this.stopInstance(
          project,
          instance,
          'Doppler access changed. Review and approve again.',
          true,
        ).catch(() => undefined);
        changed = true;
        continue;
      }
      if (waking) {
        changed = (await this.recover(project, instance, entry)) || changed;
        continue;
      }
      const target = await this.inSandbox(project, instance.lastRunUserId);
      const { at, processes } = await listing(target, instance);
      const tagged = processes.filter((process) => process.instanceId === instance.id);
      const onPort = tagged.find((process) => process.port === instance.sandboxPort);
      // After a Server restart its placeholders are no longer renewed: start it again.
      if (onPort && (await this.options.placeholderRestartDue?.(instance, target))) {
        changed = (await this.recover(project, instance, entry)) || changed;
        continue;
      }
      if (onPort) {
        this.liveness.verify(instance.id, at);
        this.missingSince.delete(instance.id);
        if (this.now() - (this.checkedAt.get(instance.id) ?? 0) > 60_000) {
          this.checkedAt.set(instance.id, this.now());
          await this.options.runtime
            .managedServerStatus(target, instance.id)
            .catch(() => undefined);
        }
        if (instance.state !== 'running') {
          await this.servers.updateInstance(instance.id, { state: 'running', detail: null });
          changed = true;
        }
        const current = (await this.servers.getInstance(instance.id)) ?? instance;
        await this.publish(project, current);
        continue;
      }
      this.liveness.invalidate(instance.id);
      const status = await this.options.runtime
        .managedServerStatus(target, instance.id)
        .catch(() => ({ alive: true, exitCode: null }));
      const elapsed = this.now() - (instance.startedAt?.getTime() ?? 0);
      if (!status.alive && status.exitCode === null && elapsed > 5_000) {
        // Nothing runs and no exit was recorded: the sandbox was recreated and its
        // /tmp is gone. Start again with what last ran; a pending update waits for
        // the operator's next restart.
        const recent = (this.recoveries.get(instance.id) ?? []).filter(
          (at) => this.now() - at < 10 * 60_000,
        );
        if (recent.length >= 3) {
          this.recoveries.delete(instance.id);
          await this.unpublish(instance).catch(() => undefined);
          await this.servers.updateInstance(instance.id, {
            desired: 'stopped',
            state: 'crashed',
            detail: 'The server was stopped from outside several times, possibly out of memory',
          });
          changed = true;
          continue;
        }
        this.recoveries.set(instance.id, [...recent, this.now()]);
        changed = (await this.recover(project, instance, entry)) || changed;
        continue;
      }
      // Just launched: the launcher may not be visible yet.
      if (!status.alive && status.exitCode === null) continue;
      const timedOut = instance.state === 'starting' && elapsed > MANAGED_STARTUP_DEADLINE_MS;
      let silent = false;
      if (instance.state === 'running' && status.alive) {
        // A restarting server is briefly off its port; one that stays off while
        // its processes live (a parent outliving its crashed child) is not running.
        const since = this.missingSince.get(instance.id) ?? this.now();
        this.missingSince.set(instance.id, since);
        silent = this.now() - since > MANAGED_SILENT_LIMIT_MS;
      }
      if (status.alive && !timedOut && !silent) continue;
      this.missingSince.delete(instance.id);
      const detail = managedExitDetail(status, silent, tagged[0]?.port);
      await this.unpublish(instance).catch(() => undefined);
      if (status.alive)
        await this.inSandbox(project, instance.lastRunUserId)
          .then((target) => this.options.runtime.stopManagedServer(target, instance.id))
          .catch(() => undefined);
      await this.servers.updateInstance(instance.id, {
        desired: 'stopped',
        state: 'crashed',
        detail,
        ...(instance.state === 'running' ? { lastRanAt: new Date(this.now()) } : {}),
      });
      changed = true;
    }
    if (changed) this.refreshQuietly(project);
  }
}
