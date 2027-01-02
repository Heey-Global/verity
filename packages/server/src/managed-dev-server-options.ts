import type { ManagedDeliverySnapshot } from './managed-dev-server-secrets.js';
import type {
  ManagedDevServerDeviceApproval,
  ManagedDevServerRun,
} from './managed-dev-server-device-approval.js';
import type {
  EventStore,
  ManagedDevServerInstanceRecord,
  ManagedDevServerSecretBinding,
  ProjectRecord,
} from '@verity/store';
import type { ListeningProcess } from './listening-ports.js';
import type { LocalPreviewShare } from './local-preview-manager.js';

export interface ManagedDevServerRuntime {
  startManagedServer(
    project: ProjectRecord,
    input: {
      instanceId: string;
      command: string;
      worktree: string;
      workdir: string;
      env: Record<string, string>;
      secrets?: { env: string; value: string }[];
      /** Start behind the Sandbox's egress connector: the secrets include placeholders
       *  (ADR 0036). A Sandbox that cannot do that refuses the start. */
      egressProxy?: true;
    },
  ): Promise<{ ok: true } | { ok: false; reason: string }>;
  stopManagedServer(project: ProjectRecord, instanceId: string): Promise<void>;
  /** Whether the sandbox can start a server holding placeholders; absent means no. */
  supportsManagedPlaceholders?(project: ProjectRecord, instanceId: string): Promise<boolean>;
  managedServerStatus(
    project: ProjectRecord,
    instanceId: string,
  ): Promise<{ alive: boolean; exitCode: number | null }>;
  managedServerLogs(project: ProjectRecord, instanceId: string, lines?: number): Promise<string>;
  listListeningProcesses(
    project: ProjectRecord,
    options?: { fresh?: boolean },
  ): Promise<ListeningProcess[]>;
}

/** The subset of the local preview manager a managed instance publishes through. */
export interface ManagedLocalShares {
  create(
    sessionId: string,
    input: {
      targetPort: number;
      ttlSeconds: number;
      networkPort: number;
      managedInstanceId?: string;
    },
  ): Promise<LocalPreviewShare>;
  stop(id: string): Promise<boolean>;
  list(sessionId: string): LocalPreviewShare[];
  heldPorts(): Map<number, LocalPreviewShare>;
  portOf(shareId: string): number | undefined;
}

export interface ManagedDevServerManagerOptions {
  store: EventStore;
  runtime: ManagedDevServerRuntime;
  providerSnapshot?: (
    projectId: string,
    bindings: readonly ManagedDevServerSecretBinding[],
  ) => Promise<ManagedDeliverySnapshot | undefined>;
  authorizeBuiltinSecrets?: (
    projectId: string,
    bindings: readonly ManagedDevServerSecretBinding[],
    resolvePerson: () => Promise<string | null>,
  ) => Promise<'execute' | 'code' | undefined>;
  resolveSecrets?: (
    projectId: string,
    bindings: readonly ManagedDevServerSecretBinding[],
    providerAuthority: string,
    startedBy: string | null,
    instanceId: string,
    run: ManagedDevServerRun,
  ) => Promise<{ env: string; value: string }[]>;
  /** Device-signed approvals of protected secrets (ADR 0038); absent without a Safe. */
  deviceApproval?: Pick<ManagedDevServerDeviceApproval, 'check' | 'view'>;
  /** Whether a running instance has to start again to receive placeholders, as after a
   *  Server restart (ADR 0036). */
  placeholderRestartDue?: (
    instance: ManagedDevServerInstanceRecord,
    target: ProjectRecord,
  ) => Promise<boolean>;
  /** Revokes what `resolveSecrets` issued for a start that then did not launch. */
  releaseSecrets?: (instanceId: string) => Promise<void>;
  /**
   * The person an agent's request acts for: the initiator of the session's running
   * turn, null for a turn without one, undefined when no turn runs. Its Doppler
   * connection resolves the server's secrets (ADR 0023 §3).
   */
  agentPerson?: ((sessionId: string) => Promise<string | null | undefined>) | undefined;
  /**
   * The container of the sandbox a server runs in (ADR 0023 §4): the original
   * sandbox for its owner and for no person, the person's own sandbox otherwise.
   * With `start`, a person's sandbox is started when it is not running. Absent,
   * every server runs in the project's container.
   */
  sandboxContainer?:
    | ((project: ProjectRecord, userId: string | null, start: boolean) => Promise<string>)
    | undefined;
  /** Defer supervision until durable preview ownership is loaded and the store is unlocked. */
  canSupervise?: () => boolean;
  sandboxRunning?: (containerName: string) => Promise<boolean>;
  /** Absent when local previews are unavailable; entries then run without an address. */
  localShares?: ManagedLocalShares | undefined;
  /** The local preview range, the only ports anyone sees. */
  networkPorts: readonly number[];
  /** The session worktree as the sandbox sees it. */
  sandboxWorktree(project: ProjectRecord, worktree: string): string;
  /** Instances whose public link is live and must keep their network port. */
  protectedInstances?: () => ReadonlySet<string>;
  /** Pushes a refreshed listener snapshot to the app. */
  refreshListeners?: (project: ProjectRecord) => Promise<void> | void;
  /** Wakes a sleeping sandbox (ADR 0020) so a start does not fail on it. */
  wakeSandbox?: (projectId: string, sessionId: string) => Promise<unknown>;
  now?: () => number;
  log?: (message: string, detail?: Record<string, unknown>) => void;
}

/** IDs needed to stop processes after the session's FK cascade removed their rows. */
export interface ManagedSessionCleanupSnapshot {
  sessionId: string;
  projectId: string | null;
  instanceIds: string[];
}

export interface ManagedSessionContext {
  project: ProjectRecord;
  sessionId: string;
  worktree: string;
}

/**
 * Marks a server Verity stopped because nobody used it. Only this stop may be undone by
 * the next visit (preview-lifecycle.ts); stopping it on request clears the mark.
 */
export const PAUSED_DETAIL = 'Paused while nobody uses it';

/** Stopped by Verity, not on request: a visit starts it again on the same sandbox port. */
export const isPausedServer = (
  instance: Pick<ManagedDevServerInstanceRecord, 'state' | 'detail'>,
): boolean => instance.state === 'stopped' && instance.detail === PAUSED_DETAIL;
