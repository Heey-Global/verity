import { offsiteBackupSpec } from './offsite-backup';
import { devServerAccessSpec } from './dev-server-access';
import { compactApprovalsSpec } from './compact-approvals';
import { assistantHandoffResultsSpec } from './assistant-handoff-results';
import { assistantHandoffApprovalSpec } from './assistant-handoff-approval';
import { permissionOverviewSpec } from './permission-overview';
import { nativeMcpAppsSpec } from './native-mcp-apps';
import { teamJoinRecoverySpec } from './team-join-recovery';
import { sandboxUpdatesSpec } from './sandbox-updates';
import { updateBlockersSpec } from './update-blockers';
import { updateFlowSpec } from './update-flow';
import { serverMonitoringSpec } from './server-monitoring';
import { approvalCardsSpec } from './approval-cards';
import { sessionProgressDetailsSpec } from './session-progress-details';
import { prProgressSpec } from './pr-progress';
import { accountSignInSpec } from './account-sign-in';
import { aiAccountsSpec } from './ai-accounts';
import { codeWorkspaceSpec } from './code-workspace';
import { connectionStatusSpec } from './connection-status';
import { sessionStabilitySpec } from './session-stability';
import { sessionCollaborationSpec } from './session-collaboration';
import { sessionGroupsSpec } from './session-groups';
import { factorySpec } from './factory-spec';
import { deviceSignedApprovalsSpec } from './device-signed-approvals';
import { secretProtectionSpec } from './secret-protection';
import { diagnosticsReworkSpec } from './diagnostics-rework';
import { dockerToolSpec } from './docker-tool';
import { dopplerConnectionsSpec } from './doppler-connections';
import { homeAnswersSpec } from './home-answers';
import { homeServerWidgetSpec } from './home-server-widget';
import { homeVerityEntrySpec } from './home-verity-entry';
import { fileExplorerSpec } from './file-explorer';
import { instructionSourcesSpec } from './instruction-sources';
import { mcpOAuthDetectionSpec } from './mcp-oauth-detection';
import { managedAiAccountsSpec } from './managed-ai-accounts';
import { memberAccessSpec } from './member-access';
import { mockupReviewSpec } from './mockup-review';
import { localNetworkSpec } from './local-network';
import { networkApprovalsSpec } from './network-approvals';
import { networkProtectionSpec } from './network-protection';
import { networkSharesSpec } from './network-shares';
import { openCodeUnifiedSpec } from './opencode-unified';
import { meetingRecoverySpec } from './meeting-recovery';
import { planCardSpec } from './plan-card';
import { planMockupsFlowSpec } from './plan-mockups-flow';
import { previewsSpec } from './previews';
import { projectDeleteSpec } from './project-delete';
import { projectInquiryApprovalSpec } from './project-inquiry-approval';
import { projectNamesSpec } from './project-names';
import { projectQASpec } from './project-qa';
import { projectStatusSpec } from './project-status';
import { repositoriesSpec } from './repositories';
import { replacedRepositorySpec } from './replaced-repository';
import { chatSecretPasteSpec } from './chat-secret-paste';
import { secretSafeSpec } from './secret-safe';
import { safeApprovalDevicesSpec } from './safe-approval-devices';
import { safeAutoCanarySpec } from './safe-auto-canary';
import { safeEmergencyStopSpec } from './safe-emergency-stop';
import { sourceActionsSpec } from './source-actions';
import { teamInvitationsSpec } from './team-invitations';
import type { MockupScreen, MockupSpec } from './types';
import { wikiSpec } from './wiki';
import { wikiMaintenanceSpec } from './wiki-maintenance';
import { knowledgeAnswersSpec } from './knowledge-answers';

/** Every spec with mockups. A new spec folder is added here. */
export const MOCKUP_SPECS: readonly MockupSpec[] = [
  devServerAccessSpec,
  previewsSpec,
  offsiteBackupSpec,
  projectDeleteSpec,
  approvalCardsSpec,
  sessionProgressDetailsSpec,
  prProgressSpec,
  compactApprovalsSpec,
  chatSecretPasteSpec,
  replacedRepositorySpec,
  accountSignInSpec,
  managedAiAccountsSpec,
  secretSafeSpec,
  safeApprovalDevicesSpec,
  safeEmergencyStopSpec,
  safeAutoCanarySpec,
  deviceSignedApprovalsSpec,
  secretProtectionSpec,
  dockerToolSpec,
  homeServerWidgetSpec,
  permissionOverviewSpec,
  assistantHandoffResultsSpec,
  assistantHandoffApprovalSpec,
  nativeMcpAppsSpec,
  teamJoinRecoverySpec,
  sandboxUpdatesSpec,
  updateBlockersSpec,
  updateFlowSpec,
  serverMonitoringSpec,
  diagnosticsReworkSpec,
  aiAccountsSpec,
  openCodeUnifiedSpec,
  codeWorkspaceSpec,
  sessionStabilitySpec,
  connectionStatusSpec,
  sessionCollaborationSpec,
  sessionGroupsSpec,
  factorySpec,
  dopplerConnectionsSpec,
  networkSharesSpec,
  networkProtectionSpec,
  localNetworkSpec,
  networkApprovalsSpec,
  homeAnswersSpec,
  homeVerityEntrySpec,
  memberAccessSpec,
  mockupReviewSpec,
  meetingRecoverySpec,
  instructionSourcesSpec,
  fileExplorerSpec,
  mcpOAuthDetectionSpec,
  planCardSpec,
  planMockupsFlowSpec,
  projectInquiryApprovalSpec,
  projectNamesSpec,
  projectQASpec,
  projectStatusSpec,
  repositoriesSpec,
  sourceActionsSpec,
  teamInvitationsSpec,
  wikiSpec,
  wikiMaintenanceSpec,
  knowledgeAnswersSpec,
];

export function findMockup(
  specId: string | undefined,
  screenId: string | undefined,
): { spec: MockupSpec; screen: MockupScreen } | null {
  const spec = MOCKUP_SPECS.find((candidate) => candidate.id === specId);
  if (!spec || screenId === undefined || !Object.hasOwn(spec.screens, screenId)) return null;
  const screen = spec.screens[screenId];
  return screen ? { spec, screen } : null;
}
