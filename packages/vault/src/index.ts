// Public surface of the Safe service. The process entry point is `./main`.
export * from './agent-gateway-control.js';
export * from './agent-gateway-personal.js';
export * from './agent-gateway-runtime.js';
export * from './agent-gateway-spill.js';
export * from './agent-gateway-url.js';
export * from './claude-egress-gateway.js';
export * from './claude-egress-mtls.js';
export * from './claude-egress-policy.js';
export * from './codex-credential-authority.js';
export * from './codex-credential-spill.js';
export * from './codex-egress-gateway.js';
export * from './codex-egress-policy.js';
export * from './codex-sign-in-error.js';
export * from './control-socket.js';
export * from './egress-stream.js';
export * from './opencode-egress-policy.js';
export {
  openCodeTurnGrantSocketPath,
  deriveOpenCodeTurnBadge,
  type ControlProvider,
  type ControlProviderTurnGrant,
  openCodeTurnBadgeDigest,
  type OpenCodeTurnGrant,
} from './opencode-turn-grants.js';
export * from './provider-connection-placeholder.js';
export * from './spill-cipher.js';
export * from './doppler-secret-download.js';
export * from './brokered-jwt.js';
export * from './restricted-http-json-connector.js';
export * from './secret-http-service.js';
export {
  SecretPlaceholderRegistry,
  SecretPlaceholderRegistryFullError,
} from './secret-placeholder-registry.js';
export { SecretPlaceholderRefusedError } from './secret-placeholder-socket.js';
export {
  SafeKeyringError,
  safeMasterKeyId,
  safeMasterKeyOpensOwnerKey,
  type SafeValueIdentity,
  type SealedValue,
  type WrappedOwnerKey,
} from './safe-keyring.js';
export {
  SafeKeyEscrowRefusedError,
  recipientFingerprint,
  requireRestoredSafeState,
  restoreSafeMasterKey,
  safeKeyEscrowPinPath,
  type SafeKeyEscrowReason,
} from './safe-key-escrow.js';
export {
  SAFE_RELEASE_LOG_LIMIT,
  SafeReleaseLogDamagedError,
  readSafeReleaseLog,
  safeReleaseLogPath,
  type SafeReleaseLog,
  type SafeReleaseLogEntry,
} from './safe-release-log.js';
export {
  SAFE_APPROVAL_REFUSALS,
  SafeApprovalRefusedError,
  SafeApprovalStateDamagedError,
  safeApprovalFingerprint,
  type SafeApprovalLogEntry,
  type SafeApprovalRefusal,
} from './safe-approval-devices.js';
/** The sandbox connector opens a tunnel directly only after this mark (ADR 0036). */
export { PLACEHOLDER_UNCOVERED_HEADER } from './secret-placeholder-gateway.js';
export { BACKUP_RECIPIENT_REQUEST_MAX_BYTES, isBackupRecipient } from './backup-recipient.js';
export * from './secret-safe-emergency-client.js';
export * from './secret-safe-decoy-client.js';
export {
  RecoveryKeyTransportError,
  createRecoveryKeyTransportKey,
  openRecoveryKey,
  recoveryKeyProof,
  sealRecoveryKey,
  type RecoveryKeyTransportKey,
} from './recovery-key-transport.js';
