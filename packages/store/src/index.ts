export type { CapacityLeaseDatabase, CapacityLeasesTable } from './schema-capacity-leases.js';
export {
  CapacityLeaseStore,
  CapacityLeaseBindingConflictError,
  CapacityLeaseInputError,
  CAPACITY_LEASE_INVENTORY_LIMIT,
  type CapacityLease,
  type CapacityLeaseInput,
  type CapacityLeaseInventory,
  type CapacityLeaseKind,
  type CapacityLeaseState,
} from './capacity-leases.js';
export type { PendingSandboxUpdateRecord } from './pending-sandbox-updates.js';
export { SandboxUpdateStateStore, type SandboxUpdateState } from './sandbox-update-state.js';
export {
  ProjectEgressStore,
  ProjectEgressError,
  canonicalEgressTarget,
  egressTargetKey,
  egressGrantCovers,
  EGRESS_ONCE_MS,
  type EgressTarget,
  type EgressPolicy,
  type EgressRequest,
  type EgressGrant,
} from './project-egress.js';
export type { ProjectEgressAuditWriter } from './project-egress-audit.js';
export {
  ForgeConnectionStore,
  type ForgeConnection,
  type ForgeConnectionProvider,
  type ForgeConnectionCredentials,
  type ForgeConnectionInput,
} from './forge-connections.js';
export {
  MatrixOutboundStore,
  type MatrixSendSnapshot,
  type MatrixDelivery,
  type MatrixDispatch,
} from './matrix-outbound.js';
export {
  createRequestLatencyTrace,
  withRequestLatencyTrace,
  measureLatencyPhase,
  recordRequestQuery,
  type RequestLatencyTrace,
} from './request-latency.js';
export {
  createPostgresDb,
  withUnpairedDeviceFence,
  migrateToLatest,
  holdPostgresControlPlaneLock,
  isPostgresConnectionClassError,
  CONTROL_PLANE_RECONNECT_BUDGET_MS,
  CONTROL_PLANE_RECONNECT_INTERVAL_MS,
  PostgresAdvisoryLockHeldError,
  PostgresControlPlaneGenerationTakenError,
  PostgresControlPlaneUnreachableError,
  SchemaGenerationAheadError,
  type ControlPlaneGenerationProof,
  type MigrateOptions,
  type PostgresAdvisoryLock,
  type PostgresControlPlaneFence,
  type PostgresControlPlaneLockOptions,
} from './db.js';
export {
  IntegrationStore,
  integrationImportCodes,
  type IntegrationImportDiagnostic,
  type IntegrationAccount,
  type IntegrationSource,
  type IntegrationEvent,
  type IntegrationEventKind,
  type IntegrationSourceStatus,
} from './integrations.js';
// NOTE: `createEmbeddedDb` (pglite) is deliberately NOT exported here. pglite is
// a devDependency and must stay out of every production import graph; the test
// harness reaches it through `@verity/store/testing`.
export {
  EventStore,
  defaultProjectName,
  InvalidProjectNameError,
  PROJECT_NAME_MAX_CHARS,
  SESSION_AUTOMATION_MAX_CONSECUTIVE_ERRORS,
  type PlanningConsent,
  RUNNER_FRAME_PROTOCOL_VERSION,
  type RunnerFrameIngest,
  type RunnerFrameIngestResult,
  type AttachmentBlob,
  type SequencedEvent,
  type SessionProjectionFacts,
  type SessionEventStats,
  type SessionRecord,
  type SessionPlanning,
  type ProjectDesignLevel,
  type SessionSlideDeckRecord,
  type SessionWorkspaceFileRecord,
  type SessionGmailConnection,
  type SessionCalendarConnection,
  type SessionContactsConnection,
  type GoogleWorkspaceFileKind,
  type GoogleSlideImageCleanupRecord,
  type RunningTurnRecord,
  type RunnerTurnOwnership,
  type RunnerTurnOwnershipRequest,
  type QueuedTurnRecord,
  type QueuedTurnInput,
  type ProjectRecord,
  type VeritySettingsPatch,
  type VeritySettingsRecord,
  type ProjectSettingsPatch,
  type ProjectAgent,
  PROJECT_AGENTS,
  ProjectDefaultModelNotAllowedError,
  type ProjectSettingsRecord,
  type HttpMcpConnectionRecord,
  httpMcpConnectionUsableBy,
  type ProjectMcpBindingRecord,
  type DevServerRecord,
  type DevServerCreateInput,
  type DevServerPatch,
  type DevServerDetectionStateRecord,
  type PublicPreviewShareRecord,
  type LocalPreviewShareRecord,
  type PublicPreviewShareCreateInput,
  type PublicPreviewShareState,
  type ClaudeEgressCaRecord,
  type ClaudeEgressClientCertRecord,
  DEV_SERVER_HOST_PORT_RANGES,
  DeletedProjectError,
  DevServerPortRangeExhaustedError,
  PROJECT_MEMORY_MAX_CHARS,
  ProjectMemoryTooLargeError,
  type ProjectUpsertInput,
  type ProjectReleaseStatus,
  type ProjectSetupState,
  type ProjectState,
  type ProjectKind,
  LOCAL_PROJECT_OWNER,
  isLocalProject,
  isInstallationPlaceholder,
  ProjectIdentityClaimConflict,
  type SessionAutomationRecord,
  type SessionAutomationStatus,
  type SessionAutomationInput,
  SessionAutomationWorkspaceChangedError,
  type SessionAutomationOutcome,
  type SecretKeyMetaRecord,
  type AuthTokenRecord,
  type AuthTokenConfirmation,
  type DevicePushTokenRecord,
  type PushReceiptRecord,
} from './store.js';
export type { EventSink, SessionInput } from './event-sink.js';
export { TranscriptStore } from './transcript.js';
export {
  ManagedDevServerStore,
  ManagedDevServerConflictError,
  ManagedDevServerInputError,
  ManagedDevServerPortsFullError,
  managedDevServerNameKey,
  normalizeManagedDevServerWorkdir,
  normalizeManagedDevServerSecretBindings,
  managedDevServerBindingsEqual,
  managedApprovalCovers,
  MANAGED_APPROVAL_ONCE_MS,
  type ManagedDevServerSecretBinding,
  type ManagedDevServerRecord,
  type ManagedDevServerInstanceRecord,
  type ManagedDevServerDesired,
  type ManagedDevServerState,
  type ManagedDevServerInstancePatch,
} from './managed-dev-servers.js';
export {
  TaskStore,
  TaskNotFoundError,
  TaskRevisionConflictError,
  TaskInputError,
  TASK_STATUSES,
  OPEN_TASK_STATUSES,
  TASK_TITLE_MAX,
  TASK_DETAIL_MAX,
  TASK_RESULT_MAX,
  TASK_ATTACHMENTS_MAX,
  type TaskRecord,
  type TaskInput,
  type TaskPatch,
  type TaskListFilter,
  type TaskAttachment,
  type TaskOrigin,
  type TaskStatus,
} from './tasks.js';
export {
  LiveMeetingStore,
  type LiveMeetingSyncRecord,
  type LiveMeetingNoteSyncRecord,
  type LiveMeetingInsight,
} from './live-meetings.js';
export {
  migrationProvider,
  latestMigrationKey,
  earliestMigrationKey,
  schemaCompatibilityWindow,
  type SchemaCompatibilityWindow,
  getExecutedMigrations,
  executedSchemaGeneration,
} from './migrations.js';
export { computeNextRun, validateSchedule, MIN_INTERVAL_MINUTES } from './schedule.js';
export {
  type SecretCipher,
  type SealableSecretCipher,
  createSecretCipher,
  createPassthroughCipher,
  createSealableSecretCipher,
  isEncrypted,
  SealedError,
} from './crypto.js';
export {
  deriveKeyFromPassword,
  generateSalt,
  createKeyVerifier,
  keyMatchesVerifier,
} from './secret-key.js';
export type {
  Database,
  EventsTable,
  SessionsTable,
  TranscriptLinesTable,
  QueuedTurnsTable,
  QueuedTurnOpts,
  VeritySettingsTable,
  ProjectSettingsTable,
  HttpMcpConnectionsTable,
  ProjectMcpBindingsTable,
  SecretKeyMetaTable,
  AuthTokenTable,
  DevicePushTokensTable,
  ProjectsTable,
  SessionBackendStateTable,
  SessionAutomationsTable,
  SecretRunGrantsTable,
  SecretApprovalsTable,
  SecretRevocationsTable,
  DevServerDetectionStateTable,
  PublicPreviewSharesTable,
  UplinkPendingShareRemovalsTable,
  ScheduleConfig,
} from './schema.js';

export * from './knowledge.js';

export * from './knowledge-sources.js';

export { redactSecrets, redactProcessStderr } from './redact.js';

export * from './google-accounts.js';
export * from './calendar-watch.js';

export * from './vulnerability-scan.js';

export type {
  LiveMeetingResult,
  LiveMeetingResultItem,
  LiveMeetingResultTask,
} from './live-meetings.js';

export {
  AssistantStore,
  type AssistantGrant,
  type AssistantHandoff,
  type AssistantHandoffResult,
  ASSISTANT_HANDOFF_SUMMARY_MAX,
  type AssistantMode,
  type AssistantRequest,
  type AssistantRequestClaim,
  type AssistantRequestKind,
  type AssistantSettings,
} from './assistant.js';

export {
  CLOSED_SCHEDULING_STATES,
  SchedulingStore,
  type CreateSchedulingDraft,
  type SchedulingColleague,
  type SchedulingHold,
  type SchedulingHoldState,
  type SchedulingRequest,
  type SchedulingDraftContent,
  type SchedulingRequestPatch,
  type SchedulingRequestState,
  type SchedulingShareBinding,
} from './scheduling.js';

export {
  RepairSupervisionStore,
  type RepairMandate,
  type ManualRepairProposal,
  type RepairIncident,
  type RepairMode,
  type QAState,
} from './repair-supervision.js';

export {
  QA_METRICS_KEEP_DAYS,
  QAMetricsStore,
  type QAMetricsMerge,
  type QAMetricsRun,
  type QAMetricsState,
  type QAMetricsWorkflow,
} from './qa-metrics.js';
export {
  PROCESS_REPORT_KEEP_DAYS,
  SessionProcessReportStore,
  type ProcessFailureKind,
  type SessionProcessReport,
  type SessionTurnEvent,
} from './session-process-reports.js';
export { QAAssignmentStore, type QAAssignment, type QAAssignmentState } from './qa-assignments.js';
export {
  ProjectQAStore,
  QA_EMERGENCY_BRAKE_STARTS,
  QA_PARALLEL_REPAIRS,
  QA_REPAIR_NOW_MS,
  QA_REPAIR_ROUNDS,
  type ProjectQARole,
  type ProjectQASummary,
  type QAIssue,
  type QAIssueDecision,
  type QAIssueReason,
  type QAIssueState,
} from './project-qa.js';
export { qaEvidenceTitle, type QAActivity, type QAActivityKind } from './qa-activity.js';

export {
  UserContextStore,
  ContextConflictError,
  INSTRUCTIONS_MAX_CHARS,
  USER_MEMORY_MAX_CHARS,
  validateContext,
  type UserContext,
} from './user-context.js';
export {
  UserProfileStore,
  DISPLAY_NAME_MAX_CHARS,
  normalizeDisplayName,
  type UserProfile,
} from './user-profile.js';
export { UserGitIdentityStore, type UserGitIdentity } from './user-git-identity.js';
export {
  DopplerBindingsChangedError,
  DopplerProjectAccessChangedError,
  DopplerTokenRevalidationRequiredError,
  type DopplerTokenBindingScope,
  UserDopplerConnectionStore,
} from './user-doppler-connection.js';
export {
  AmbiguousDopplerConnectionError,
  DopplerConnectionStore,
  DopplerConnectionTokenChangedError,
  DopplerConnectionUsageChangedError,
  lockDopplerTopology,
  type DopplerConnectionRecord,
  type DopplerConnectionUsage,
  type DopplerWorkplace,
} from './doppler-connections.js';
export {
  DopplerBindingDefaultChangedError,
  DuplicateDopplerBindingError,
  ProjectDopplerBindingStore,
  UnknownDopplerConnectionError,
  type ProjectDopplerBindingRecord,
} from './project-doppler-bindings.js';
export {
  DuplicateSafeSecretError,
  SafeOwnerKeyChangedError,
  SafeSecretChangedError,
  SafeSecretIdTakenError,
  SafeSecretManageRequiredError,
  SafeSecretShareRefusedError,
  SafeSecretSharedError,
  SAFE_SECRET_SHARE_LIMIT,
  SafeSecretOwnerNotMemberError,
  SafeSecretProjectGoneError,
  SafeSecretStore,
  type SafeKeyOwnerRef,
  type SafeOwnerKeyRecord,
  type SafeSealedValue,
  type SafeSecretChangeRecorder,
  type SafeSecretRow,
  type SafeSecretUsageRule,
} from './safe-secrets.js';
export { SafeDecoyNotDueError, SafeDecoyStore, type SafeDecoyRow } from './safe-decoys.js';
export {
  SECRET_DESTINATION_LIMIT,
  SecretDestinationLimitError,
  SecretDestinationStore,
  SecretDestinationTargetGoneError,
  dopplerDestinationKey,
  type SecretDestinationChangeRecorder,
  type SecretDestinationTarget,
} from './secret-destinations.js';
export {
  SafeKeyEscrowStore,
  type SafeKeyEscrowEvent,
  type SafeKeyEscrowReason,
  type SafeKeyEscrowRecord,
} from './safe-key-escrow.js';
export {
  dopplerBindingGrantId,
  legacyDopplerBindingGrantId,
  type DopplerBindingIdentity,
} from './doppler-binding-identity.js';
export { LEGACY_DOPPLER_CONNECTION_ID } from './doppler-connections-migration.js';
export {
  SharedOpenCodeConflict,
  SharedOpenCodeDecryptionError,
  SharedOpenCodeStore,
  type SharedOpenCodeCredential,
  type SharedOpenCodeCredentialUpdate,
  type SharedOpenCodeInput,
  type SharedOpenCodeStatus,
  type SharedOpenCodeTokens,
  type SharedOpenCodeUsageRow,
} from './shared-opencode-access.js';
export {
  UserProviderConnectionStore,
  type ProviderConnectionKind,
  type UserProviderConnection,
  type UserProviderConnectionStatus,
  type ProviderSignInState,
  type ProviderConnection,
  type ProviderConnectionInput,
  type ProviderConnectionOwnership,
  type DefaultChoice,
} from './user-provider-connections.js';
export {
  ProjectSandboxStore,
  type ProjectSandboxRecord,
  type ProjectSandboxState,
} from './project-sandboxes.js';
export { SessionMoveStore, type SessionRelayoutInput } from './session-moves.js';
export {
  UserGithubAuthorizationStore,
  type UserGithubAuthorization,
} from './user-github-authorization.js';

export {
  ViewStateStore,
  INBOX_DISMISSED_MAX,
  INBOX_KEY_MAX_CHARS,
  nextInboxDismissed,
  type ProjectViewState,
  type SessionViewState,
  type ViewSubject,
} from './view-state.js';

export {
  ProjectRepositoryStore,
  defaultProjectRepository,
  projectForRepository,
  type ProjectRepositoryRecord,
  type AddProjectRepositoryInput,
  type SessionRepositoryWorkspaceRecord,
} from './project-repositories.js';

export {
  SANDBOX_REPAIR_MESSAGE_LIMIT,
  SandboxRepairIntentStore,
  type SandboxRepairIntent,
} from './sandbox-repair-intents.js';

export {
  KnowledgeSearchStore,
  SHARED_KNOWLEDGE_SCOPE,
  type KnowledgeChunk,
  type KnowledgeChunkKind,
  type KnowledgeSearchHit,
} from './knowledge-search.js';

export {
  WIKI_OCCASION_BODY_LIMIT,
  WikiMaintenanceStore,
  WikiOccasionStore,
  type WikiMaintenanceRecord,
  type RecordWikiOccasion,
  type WikiOccasion,
  type WikiOccasionKind,
} from './wiki-occasions.js';

export {
  ProjectInquiryStore,
  type ProjectInquiry,
  type ProjectInquiryGrant,
} from './project-inquiries.js';
export type { SessionCoordinationEntry } from './session-coordination.js';
export {
  INVITATION_MAX_TTL_MS,
  ProjectTeamError,
  ProjectTeamStore,
  rightsAreConsistent,
  type InvitationState,
  type MemberRights,
  type ProjectInvitation,
  type ProjectMember,
  type ProjectPermission,
  type TeamOutboxEntry,
} from './project-team.js';
export { type ProjectRights } from './project-access.js';
export {
  type SessionMockupState,
  type SessionMockupReview,
  type SessionMockups,
  MOCKUP_HTML_ATTACHMENT,
  attachmentContentAddress,
  type MockupScreenRecord,
  type MockupVerdict,
  storedMockupScreens,
  storedMockupState,
} from './session-mockups.js';
export { isSessionLinkProject } from './project-session-links.js';
export type { ChangeSubmission, ChangeSubmissionState } from './change-submissions.js';
export {
  AmbiguousGitHubRepositoryError,
  type CheckoutReplacement,
  GitHubRepositoryIdentityStore,
  type GitHubRepositoryObservation,
  type GitHubRepositoryReconciliation,
} from './github-repository-identity.js';
export {
  DEFAULT_SERVER_MONITORING_SETTINGS,
  ServerMonitoringSettingsStore,
  type DetailModeStarter,
  type ServerMonitoringSettings,
} from './server-monitoring-settings.js';
export { ProjectChangeFeed } from './project-changes.js';
export {
  InvalidNetworkSharePathError,
  NetworkShareStore,
  NetworkShareTargetChangedError,
  NetworkShareGrantBusyError,
  networkSharePathWithin,
  normalizeNetworkSharePath,
  type NetworkShareAccessMode,
  type NetworkShareFolderAccess,
  type NetworkShareConnectionRecord,
  type NetworkShareCredentials,
  type ProjectNetworkShareFolderRecord,
} from './network-shares.js';
export {
  NetworkShareMemberAccessStore,
  NetworkShareMemberError,
  type NetworkShareMemberLevel,
  type NetworkShareRole,
  type NetworkShareTeamMember,
} from './network-share-member-access.js';

export type { PublicPreviewShareTransitionPatch } from './preview-shares.js';
export {
  CODE_REVIEW_AWAITING_DECISION,
  CODE_REVIEW_PASSABLE,
  CODE_REVIEW_CLEARED,
  CodeReviewRunningError,
  CodeReviewAwaitingDecisionError,
  CodeReviewStore,
  type CodeReview,
  type CodeReviewFinding,
  type CodeReviewSecretFinding,
  type CodeReviewSeverity,
  type CodeReviewStart,
  type CodeReviewState,
  type CodeReviewTriage,
} from './code-reviews.js';
export {
  SessionIssueLinkStore,
  type SessionIssueKey,
  type SessionIssueLinkState,
} from './session-issue-links.js';
export {
  pruneSettledRunnerFrames,
  RUNNER_FRAME_RETENTION_MS,
  type RunnerFramePrune,
} from './runner-frame-retention.js';
export {
  SessionPreviewStore,
  type SessionPreviewKind,
  type SessionPreviewRecord,
} from './session-previews.js';
