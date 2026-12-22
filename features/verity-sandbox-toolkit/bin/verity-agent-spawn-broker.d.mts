import type { ChildProcess, SpawnOptions } from 'node:child_process';

export const AGENT_SPAWN_PROTOCOL_VERSION: number;
export const DEFAULT_RUNTIME_DIR: string;
export const DEFAULT_CONTROL_DIR: string;
export const DEFAULT_WORKTREE_ROOT: string;
export const DEFAULT_SCRIPT_SANDBOX_PATH: string;
export function acquireRuntimeAdmissionLease(
  options: AgentSpawnBrokerOptions,
  exclusive?: boolean,
): Promise<import('node:fs/promises').FileHandle>;
export function reclaimPackageCachesOffline(
  request: { sessionIds: string[]; maxBytes: number },
  options: AgentSpawnBrokerOptions,
): ReturnType<typeof reclaimPackageCaches>;
export function acquirePackageCacheLease(
  options: AgentSpawnBrokerOptions,
  exclusive?: boolean,
): Promise<import('node:fs/promises').FileHandle>;
export function reclaimPackageCaches(
  request: { sessionIds: string[]; maxBytes: number },
  options: AgentSpawnBrokerOptions,
): Promise<{
  observedAt: string;
  sharedBytes: number | null;
  legacyBytes: number | null;
  removedBytes: number;
  legacyCachesRemoved: number;
  sharedCachePruned: boolean;
  usageComplete: boolean;
  blockers: string[];
  /** Homes retained because no requested session owns them; reported once per pass. */
  unownedSessionHomes?: number;
  /** Read-only usage of homes no requested session owns, measured after
   *  reclamation; null when the homes were not safe to list. */
  unownedHomeUsage?: {
    homes: number;
    measured: number;
    oversized: number;
    bytes: number;
    cacheBytes: number;
    withDeletedMarker: number;
    deletedMarkers: number;
    idleHomes: number;
    idleBytes: number;
    oldestChange: string | null;
    newestChange: string | null;
    complete: boolean;
  } | null;
}>;
export const SCRIPT_ISOLATION_UNAVAILABLE_ERROR: string;
export type ScriptSandboxProbe = { available: true } | { available: false; reason: string };
/** Run `verity-script-sandbox --probe`: whether this kernel enforces its filesystem policy. */
export function probeScriptSandbox(
  helperPath?: string,
  timeoutMs?: number,
  launchOptions?: AgentSpawnBrokerOptions,
): Promise<ScriptSandboxProbe>;
export const SHARED_SESSION_ROOT: string;
export const TRUSTED_CLI_ARGV_POLICY_SUFFIX: string;
export const LEGACY_TRUSTED_CLI_ARGV_POLICY_SUFFIX: string;
/** The privilege-reducing `setpriv` flags both launch specs are built from. */
export const PRIVILEGE_DROP_FLAGS: readonly string[];

export interface AgentSpawnBrokerOptions {
  /** Trusted test seam; never accepted from a protocol frame. */
  capacityLeaseRoot?: string;
  runtimeDir?: string;
  /** Internal inherited fence for an offline owner-operation child. */
  runtimeAdmissionLockFd?: number;
  controlDir?: string;
  enforceRoot?: boolean;
  /** Test seam for the `egress-readiness` request; production reads the container environment. */
  egressReadiness?: Parameters<typeof runnerEgressReadiness>[0];
  agentUid: number;
  agentGid: number;
  runnerUid?: number;
  runnerGid?: number;
  setprivPath?: string;
  claudeAcpPath?: string;
  codexPath?: string;
  codexAcpPath?: string;
  /** The root-owned `exec opencode acp "$@"` wrapper the Feature installs. Overridable
   *  for tests only — production resolves the one fixed path. */
  openCodeAcpPath?: string;
  scriptSandboxPath?: string;
  /** The result of {@link probeScriptSandbox}, for tests. Production probes the helper
   *  once at startup. */
  scriptIsolation?: ScriptSandboxProbe;
  worktreeRoot?: string;
  /** The one additional tree a Runner may be given. Production passes only
   *  {@link SHARED_SESSION_ROOT}, gated on VERITY_AGENT_SHARED_SESSION_ROOT;
   *  tests pass a directory they own. Absent → `/work` alone. */
  sharedSessionRoot?: string;
  /** Overrides the /run/verity-runner/secrets default; tests need a directory they own. */
  secretDir?: string;
  /** Overrides the sibling broker-owned entry-script snapshot directory. */
  trustedCliEntryScriptDir?: string;
  env?: NodeJS.ProcessEnv;
  connectorUrl?: string;
  /** Internal launch option populated only from a validated root-owned lease. */
  signalTraceSeconds?: number;
  connectorConfigPath?: string;
  /** Test seams for placeholder runs; production probes the connector and reads the
   *  system trust store. */
  egressProxyFetch?: typeof fetch;
  systemCaBundles?: readonly string[];
  shutdownGraceMs?: number;
  maxFrameBytes?: number;
  spawnChild?: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
}

type AgentSignalTraceRequest = {
  command: string;
  knowledgeIsolation?: boolean;
  sessionEnv?: Record<string, string>;
};
export function agentSignalTraceSeconds(
  controlDir: string,
  request: AgentSignalTraceRequest,
  now?: number,
): Promise<number | undefined>;
export function validateAgentSignalTraceLease(
  text: string,
  request: AgentSignalTraceRequest,
  now?: number,
): number | undefined;

export function agentLaunchSpec(
  request: {
    command: 'claude-agent-acp' | 'codex-acp' | 'opencode-acp';
    knowledgeIsolation?: boolean;
    planning?: boolean;
    gatewayToolsOnly?: boolean;
    gatewayToolsModel?: string;
    knowledgeHome?: string;
    managedHome?: string;
    args: string[];
    cwd: string;
  },
  options: AgentSpawnBrokerOptions,
): { command: string; args: string[]; spawnOptions: SpawnOptions };

export function materializeManagedAgentHome(
  request: {
    command: 'claude-agent-acp' | 'codex-acp' | 'opencode-acp';
    planning?: boolean;
    gatewayToolsOnly?: boolean;
    gatewayToolsModel?: string;
    sessionEnv?: Record<string, string>;
  },
  options: AgentSpawnBrokerOptions,
  connectorUrl: string,
): Promise<{ home: string; cleanup(): Promise<void> }>;

export function materializeKnowledgeIsolation(
  request: { command: 'claude-agent-acp' | 'codex-acp' | 'opencode-acp' },
  options: AgentSpawnBrokerOptions,
  connectorUrl: string,
): Promise<{ home: string; cleanup(): Promise<void> }>;

export function trustedCliLaunchSpec(
  request: {
    kind: 'trusted-cli';
    command: string;
    args: string[];
    cwd: string;
    secrets: { name: string; value: string; injection?: 'env' | 'file' }[];
    entrySandbox?: {
      root: string;
      cwd: string;
      loading: 'isolated' | 'dynamic';
      dynamicRoot?: string;
    };
    /** Set by the broker from {@link prepareTrustedCliEgressProxy}, never by a request. */
    egressProxyEnv?: TrustedCliEgressProxy;
  },
  options: AgentSpawnBrokerOptions,
): { command: string; args: string[]; spawnOptions: SpawnOptions };

/** What a placeholder run (ADR 0036) is started behind, from container configuration. */
export interface TrustedCliEgressProxy {
  proxyUrl: string;
  caFile: string;
  bundleFile: string;
}
export const EGRESS_PROXY_ENV_NAMES: ReadonlySet<string>;
export const EGRESS_PROXY_UNAVAILABLE_ERROR: string;
export function prepareTrustedCliEgressProxy(
  connectorUrl: string | undefined,
  options?: {
    env?: NodeJS.ProcessEnv;
    fetch?: typeof fetch;
    connectorTimeoutMs?: number;
    systemCaBundles?: readonly string[];
    secretDir?: string;
  },
): Promise<TrustedCliEgressProxy>;
export function trustedCliEgressProxyEnv(proxy: TrustedCliEgressProxy): Record<string, string>;

export function resolveAgentWorktreeRoots(
  options?: Pick<AgentSpawnBrokerOptions, 'worktreeRoot' | 'sharedSessionRoot'>,
): Promise<string[]>;

export function withinAgentWorktreeRoots(cwd: string, roots: readonly string[]): boolean;

export function validateTrustedCliArguments(
  command: string,
  args: readonly unknown[],
  cwd: string,
  executablePath?: string,
  mutableDataPaths?: readonly string[],
  approvedEntryScript?: {
    path: string;
    projectPath: string;
    sha256: string;
    loading: 'isolated' | 'dynamic';
    worktreeRoot?: string;
  },
  options?: {
    enforceRoot?: boolean;
    agentUid?: number;
    agentGid?: number;
    setprivPath?: string;
    /** Test seam. Production always uses the immutable adjacent sidecar loader. */
    loadArgvPolicy?: (resolvedCommand: string) => Promise<unknown | undefined>;
  },
): Promise<void>;
export function matchesTrustedCliArgvPolicy(policy: unknown, args: readonly string[]): boolean;
export function loadTrustedCliArgvPolicy(
  resolvedCommand: string,
  options?: {
    lstat?: (path: string) => Promise<{ isFile(): boolean; size: number }>;
    validateImmutablePath?: (path: string) => Promise<void>;
    readFile?: (path: string, encoding: 'utf8') => Promise<string>;
  },
): Promise<unknown | undefined>;
export function validateTrustedCliExecutable(command: string): Promise<void>;
export function materializeTrustedCliEntryScript(
  request: {
    command?: string;
    args: string[];
    cwd: string;
    entryScript?: {
      path: string;
      projectPath: string;
      sha256: string;
      loading: 'isolated' | 'dynamic';
      worktreeRoot: string;
    };
  },
  options: Pick<
    AgentSpawnBrokerOptions,
    | 'secretDir'
    | 'trustedCliEntryScriptDir'
    | 'agentUid'
    | 'agentGid'
    | 'setprivPath'
    | 'enforceRoot'
  >,
): Promise<{
  args: string[];
  entrySandbox?: {
    root: string;
    cwd: string;
    loading: 'isolated' | 'dynamic';
    dynamicRoot?: string;
  };
  cleanup: () => Promise<boolean>;
}>;

export const PROCESS_TREE_KILL_GRACE_MS: number;
/** Exported for the drift tripwire against `@verity/session`'s copy of the same walk. */
export function collectEscapedProcessTree(
  root: number,
  readProc?: (path: string) => string,
): Map<number, string>;
/** Clears the once-per-process "no children API on this kernel" latch. Tests only. */
export function resetProcessTreeWarnings(): void;
export function stopAgentProcessGroup(
  child: Pick<ChildProcess, 'pid' | 'exitCode' | 'signalCode' | 'kill'>,
  signal: 'SIGTERM' | 'SIGKILL',
  options?: {
    kill?: (pid: number, signal: NodeJS.Signals) => unknown;
    readProc?: (path: string) => string;
  },
): void;
export function killExitedTrustedCliProcessGroup(
  child: Pick<ChildProcess, 'pid'>,
  kill?: (pid: number, signal: NodeJS.Signals) => unknown,
): void;

export function validateRunnerRuntimeStats(
  stats: { uid: number; gid: number; mode: number },
  options: Pick<AgentSpawnBrokerOptions, 'runnerUid' | 'runnerGid'>,
): void;

export function brokerSocketOwnership(
  options: Pick<AgentSpawnBrokerOptions, 'runnerUid' | 'runnerGid' | 'enforceRoot'>,
): { uid: number | undefined; gid: number | undefined; mode: number };

export function runAgentSpawnBroker(options: AgentSpawnBrokerOptions): Promise<{
  socketPath: string;
  close(): Promise<void>;
}>;

export function probeAgentSpawnBroker(controlDir?: string, timeoutMs?: number): Promise<boolean>;

export function sessionHomePath(runtimeDir: string, sessionId: string): string;
/** Whether a session home was handed to the agent by an interrupted removal. */
export function sessionHomeHandedOver(
  metadata: { uid: number; isDirectory(): boolean; isSymbolicLink(): boolean },
  brokerUid: number,
  agentUid: number,
): boolean;
export function prepareSessionHome(
  sessionId: string,
  options: AgentSpawnBrokerOptions,
): Promise<string>;

export type EgressHopState =
  'ready' | 'refused' | 'unresolved' | 'timeout' | 'unreachable' | 'invalid' | 'not_configured';

export function runnerEgressReadiness(options?: {
  env?: NodeJS.ProcessEnv;
  connect?: (host: string, port: number, timeoutMs: number) => Promise<EgressHopState>;
  fetch?: typeof fetch;
  timeoutMs?: number;
}): Promise<{
  ok: true;
  egressReadinessVersion: 1;
  connector: EgressHopState;
  claude: EgressHopState;
  codex: EgressHopState;
  broker: EgressHopState;
}>;

export function runnerStackHealth(options?: {
  env?: NodeJS.ProcessEnv;
  controlDir?: string;
  readFile?: (path: string) => string;
  fetch?: typeof fetch;
}): Promise<{
  ok: true;
  stackHealthVersion: number;
  healthy: boolean;
  memoryGuard: boolean;
  connector: boolean;
}>;

export function restrictedCodexModelCatalog(model: string): { models: Record<string, unknown>[] };
export function restrictedOpenCodePermissions(): {
  action: string;
  resource: string;
  effect: string;
}[];
export function restrictedOpenCodePolicies(): {
  action: string;
  resource: string;
  effect: string;
}[];

export interface CapacityLeaseRequest {
  protocolVersion: 1;
  kind: 'capacity-lease';
  action: 'create' | 'status' | 'retire';
  operationId: string;
  generation: string;
}
/** Create the broker-owned lease directory so agent confinement can expose it. */
export function ensureCapacityLeaseRoot(options?: {
  capacityLeaseRoot?: string;
  enforceRoot?: boolean;
}): Promise<string>;
export function capacityLeaseRequest(
  request: CapacityLeaseRequest,
  options?: {
    capacityLeaseRoot?: string;
    enforceRoot?: boolean;
  },
): Promise<{
  ok: true;
  capacityLeaseVersion: 1;
  operationId: string;
  generation: string;
  state: 'held' | 'idle' | 'retired' | 'unknown';
  path: string;
  identity?: { device: string; inode: string };
}>;
