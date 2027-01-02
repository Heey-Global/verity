import type { ProjectPermission } from '@verity/store';

import { routeScopeKey } from './route-scopes.js';

type ResourceRule =
  | {
      readonly kind: 'project' | 'session';
      readonly parameter: string;
      readonly permission: ProjectPermission;
    }
  /** The project's creator, while still a member, or any administrator. */
  | { readonly kind: 'project_creator'; readonly parameter: string };
type PairedRoutePolicy =
  ResourceRule | { readonly kind: 'administrator' } | { readonly kind: 'active_user' };

/** Routes become available to members only after their resource and required
 * permission are declared here. Everything else remains administrator-only,
 * including collections and cross-project actions. Adding a session's changes
 * to the project's code (merging, saving, switching or opening repositories,
 * scanning for and acting on QA and vulnerability findings) needs the Code
 * permission, not only execute (ADR 0023 §1). */
const resourceRules: ReadonlyMap<string, ResourceRule> = new Map<string, ResourceRule>([
  // Deleting a project, or tearing down its sandboxes, ends everyone's work in it:
  // only the person who created it or an administrator may (members with manage
  // permission may not).
  [routeScopeKey('DELETE', '/projects/:id'), { kind: 'project_creator', parameter: 'id' }],
  [
    routeScopeKey('POST', '/projects/:id/deprovision'),
    { kind: 'project_creator', parameter: 'id' },
  ],
  // Every session shows the QA approval card, so anyone who can read the session
  // may ask; the handler lists proposals only to people with Code, the right that
  // decides them (ADR 0023 §1), and an empty list to everyone else.
  [
    routeScopeKey('GET', '/sessions/:id/qa-approvals'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/secret-approvals'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/secret-approvals/:approvalId/reopen'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/mockup-attachments/:hash'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/mockups'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/inquiry-grants'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('PATCH', '/projects/:id/profile'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('PUT', '/projects/:id/inquiry-grants'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/project-inquiries'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  // Peers are filtered per project inside the handler, so a member sees only
  // collaborators in projects they may work in.
  [
    routeScopeKey('GET', '/sessions/:id/collaboration'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/project-inquiries'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/project-inquiries/:inquiryId/decision'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  // Working in a shared project (ADR 0023 §1): reading a session, sending its
  // turns and handling its files and servers follow the project permission.
  [
    routeScopeKey('GET', '/sessions/:id/activity'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/branches'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  // The Server's code review of the session's branch, and a person's decision on one
  // that waits for them: deciding takes Code, like the push it releases.
  [
    routeScopeKey('GET', '/sessions/:id/code-review'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/code-review/:reviewId/decision'),
    { kind: 'session', parameter: 'id', permission: 'code' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/events'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/files'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/files/content'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/files/download'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/files/history'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/google-status'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/history/v1'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/live-meetings/:meetingId/insights'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/live-meetings/:meetingId/result'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/automation'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:sessionId/dev-servers'),
    { kind: 'session', parameter: 'sessionId', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:sessionId/managed-dev-servers'),
    { kind: 'session', parameter: 'sessionId', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:sessionId/managed-dev-servers/:serverId/logs'),
    { kind: 'session', parameter: 'sessionId', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:sessionId/local-shares'),
    { kind: 'session', parameter: 'sessionId', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:sessionId/public-static-directories'),
    { kind: 'session', parameter: 'sessionId', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/turns'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/cancel'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/permissions/:toolUseId'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/queue/:itemId/cancel'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/planning'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/files'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/files/move'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/files/folders'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/branch'),
    { kind: 'session', parameter: 'id', permission: 'code' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/merge'),
    { kind: 'session', parameter: 'id', permission: 'code' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/pull-request/merge'),
    { kind: 'session', parameter: 'id', permission: 'code' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/recover-worktree'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/code-workspace/restore'),
    { kind: 'session', parameter: 'id', permission: 'code' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/save-to-project'),
    { kind: 'session', parameter: 'id', permission: 'code' },
  ],
  // Submitting is how a member without Code hands changes to those with it.
  [
    routeScopeKey('GET', '/sessions/:id/change-submission'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/change-submission'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('DELETE', '/sessions/:id/change-submission'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/knowledge-sources'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/meetings/transcripts'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/meetings/transcripts/stream'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/live-meetings/:meetingId/result/retry'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('PUT', '/sessions/:id/files/content'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('DELETE', '/sessions/:id/files'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('PATCH', '/sessions/:id'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('PUT', '/sessions/:id/issue-link'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('PATCH', '/sessions/:id/live-meetings/:meetingId/result/tasks/:taskId'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('PUT', '/sessions/:id/automation'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('PATCH', '/sessions/:id/automation'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('DELETE', '/sessions/:id/automation'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:sessionId/managed-dev-servers/:serverId/start'),
    { kind: 'session', parameter: 'sessionId', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:sessionId/managed-dev-servers/:serverId/stop'),
    { kind: 'session', parameter: 'sessionId', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:sessionId/managed-dev-servers/:serverId/restart'),
    { kind: 'session', parameter: 'sessionId', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:sessionId/managed-dev-servers/:serverId/approve'),
    { kind: 'session', parameter: 'sessionId', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:sessionId/managed-dev-servers/:serverId/local'),
    { kind: 'session', parameter: 'sessionId', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:sessionId/managed-dev-server-instances/:instanceId/stop'),
    { kind: 'session', parameter: 'sessionId', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:sessionId/local-shares'),
    { kind: 'session', parameter: 'sessionId', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:sessionId/public-port-shares'),
    { kind: 'session', parameter: 'sessionId', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:sessionId/public-static-shares'),
    { kind: 'session', parameter: 'sessionId', permission: 'execute' },
  ],
  [
    routeScopeKey('DELETE', '/sessions/:sessionId/managed-dev-servers/:serverId'),
    { kind: 'session', parameter: 'sessionId', permission: 'execute' },
  ],
  // Deleting a shared session removes it for everyone in the project.
  [
    routeScopeKey('DELETE', '/sessions/:id'),
    { kind: 'session', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/projects/:projectId/local-shares'),
    { kind: 'project', parameter: 'projectId', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/projects/:projectId/public-shares'),
    { kind: 'project', parameter: 'projectId', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/projects/:projectId/secret-names'),
    { kind: 'project', parameter: 'projectId', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/wake'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/sleep'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/projects/:projectId/public-static-shares'),
    { kind: 'project', parameter: 'projectId', permission: 'execute' },
  ],
  // A project's settings, grants and connections are managed by its managers.
  [
    routeScopeKey('PATCH', '/projects/:id/setup-status'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/repair'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/secret-grants'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('DELETE', '/projects/:id/secret-grants/:grantId'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  // The MCP servers the reader's own turns may call there, by name only.
  [
    routeScopeKey('GET', '/projects/:id/mcp-servers'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/mcp-bindings'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('PUT', '/projects/:id/mcp-bindings/:connectionId'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('DELETE', '/projects/:id/mcp-bindings/:connectionId'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/integrations'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/projects/:projectId/secret-permissions'),
    { kind: 'project', parameter: 'projectId', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:projectId/secret-permissions'),
    { kind: 'project', parameter: 'projectId', permission: 'manage' },
  ],
  [
    routeScopeKey('DELETE', '/projects/:projectId/secret-permissions/:permissionId'),
    { kind: 'project', parameter: 'projectId', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/projects/:projectId/secret-providers/doppler/bindings'),
    { kind: 'project', parameter: 'projectId', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:projectId/secret-providers/doppler/bindings'),
    { kind: 'project', parameter: 'projectId', permission: 'manage' },
  ],
  // A project's team: members and invitations need the permission to manage it.
  [
    routeScopeKey('GET', '/projects/:id/team'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/invitations'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/invitations/:invitationId'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('DELETE', '/projects/:id/invitations/:invitationId'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('PATCH', '/projects/:id/members/:userId'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('DELETE', '/projects/:id/members/:userId'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  // A person's own default model for the project, bound to the signed-in person.
  [
    routeScopeKey('PUT', '/projects/:id/default-model'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  // A person's own Doppler token for the project, bound to the signed-in person
  // inside the handlers; using secrets needs execute permission, so does this.
  [
    routeScopeKey('GET', '/projects/:id/doppler/connection'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('PUT', '/projects/:id/doppler/connection'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('DELETE', '/projects/:id/doppler/connection'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  // Which network share folders a project's agents may use, and how.
  [
    routeScopeKey('GET', '/projects/:id/network-shares/folders'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  // The files in those folders, for the people working with agents there; the
  // handlers apply each person's own level in the folder (none, read, write).
  [
    routeScopeKey('GET', '/projects/:id/network-shares/folders/:folderId/entries'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/network-shares/folders/:folderId/content'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/network-shares/folders/:folderId/download'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('PUT', '/projects/:id/network-shares/folders/:folderId/content'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/network-shares/folders/:folderId/files'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/network-shares/folders/:folderId/directories'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/network-shares/folders/:folderId/rename'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/network-shares/folders/:folderId/move'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/network-shares/folders/:folderId/delete'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  // Which Doppler configs a project reads from (ADR 0031); members with Code see
  // them next to their own tokens, without the administrator's connection
  // label. Changing them stays with administrators, see below.
  [
    routeScopeKey('GET', '/projects/:id/doppler/bindings'),
    { kind: 'project', parameter: 'id', permission: 'code' },
  ],
  // Secrets stored in Verity (ADR 0035): members with Code see which exist, members
  // with Manage add, replace and delete them. Nobody reads a value back.
  [
    routeScopeKey('GET', '/projects/:id/safe-secrets'),
    { kind: 'project', parameter: 'id', permission: 'code' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/safe-secrets/emergency-stop'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/safe-secrets/emergency-stop'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/safe-secrets/emergency-stop/resume'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  // The trap secret Verity sets up (ADR 0038): seen, turned off and on with Manage.
  [
    routeScopeKey('GET', '/projects/:id/safe-secrets/decoy'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/safe-secrets/decoy'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('DELETE', '/projects/:id/safe-secrets/decoy'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/safe-secrets/import-key'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/safe-secrets/import-key/hybrid'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/safe-secrets'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/safe-secrets/:secretId/protection'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('PUT', '/projects/:id/safe-secrets/:secretId/protection'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('PUT', '/projects/:id/safe-secrets/:secretId/value'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('PUT', '/projects/:id/safe-secrets/:secretId/usage'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('DELETE', '/projects/:id/safe-secrets/:secretId'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  // Destinations (ADR 0036): where a secret may go is decided by those who manage it.
  [
    routeScopeKey('POST', '/projects/:id/safe-secrets/:secretId/destinations'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('DELETE', '/projects/:id/safe-secrets/:secretId/destinations/:destination'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  // "Use in other projects": Manage here; sharing also needs Manage in the target, which
  // the store checks. A target's managers end a share from their side.
  [
    routeScopeKey('PUT', '/projects/:id/safe-secrets/:secretId/shares/:targetId'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('DELETE', '/projects/:id/safe-secrets/:secretId/shares/:targetId'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('DELETE', '/projects/:id/shared-safe-secrets/:secretId'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  // Managing the project's repositories; sessions pick theirs through
  // `/sessions/:id/repositories`.
  [
    routeScopeKey('GET', '/projects/:id/repositories'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/repository-instructions'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/pull-requests'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/pull-requests/:repositoryId/:number/merge'),
    { kind: 'project', parameter: 'id', permission: 'code' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/pull-requests/:repositoryId/:number/fix'),
    { kind: 'project', parameter: 'id', permission: 'code' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/repositories'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  // What the add sheet offers; the instance-wide lists stay administrators'.
  [
    routeScopeKey('GET', '/projects/:id/available-repositories'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('DELETE', '/projects/:id/repositories/:repositoryId'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/repositories'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/repositories/:repositoryId/open'),
    { kind: 'session', parameter: 'id', permission: 'code' },
  ],
  // The person's own view of a project or session (fold, read mark, dismissed
  // Home items) is stored per user and changes nothing anyone else sees, so
  // reading the resource is enough. Resources the member cannot read are refused
  // exactly as their reads are, so no view state is written for them.
  [
    routeScopeKey('PATCH', '/projects/:id/collapsed'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('PATCH', '/projects/:id/inbox-dismissed'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('PATCH', '/sessions/:id/seen'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('PATCH', '/sessions/:id/inbox-dismissed'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('PATCH', '/sessions/:id/favorite'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/knowledge/files'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/knowledge/files/content'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/knowledge/wiki'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/knowledge/files/download'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('DELETE', '/projects/:id/knowledge/files'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('PUT', '/projects/:id/knowledge/files/content'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/knowledge/files/backlinks'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/knowledge/files/rename'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/knowledge/files/move'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/knowledge/files'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/knowledge/folders'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  // Proposed Wiki changes are read like the Wiki and decided like an edit of it.
  [
    routeScopeKey('GET', '/projects/:id/knowledge/proposals'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/knowledge/proposals/:proposalId'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/knowledge/proposals/:proposalId/apply'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/knowledge/proposals/:proposalId/reject'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/knowledge/maintenance'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/knowledge/conflicts/:conflictId'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/knowledge/conflicts/:conflictId/resolve'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/instructions'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('PUT', '/projects/:id/instructions'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/memory'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('PUT', '/projects/:id/memory'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/disconnect-github'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/previews'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/previews/:previewId/document'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/previews/:previewId/document'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/mcp-apps/:appId/document'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/mcp-apps/:appId'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/mcp-apps/:appId/call'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/assistant'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('PUT', '/projects/:id/assistant'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/repairs/approval'),
    { kind: 'project', parameter: 'id', permission: 'code' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/repairs'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('PUT', '/projects/:id/repairs'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  // A recreated, empty repository: anyone in the project sees the question; only
  // a manager decides whether the previous history is uploaded.
  [
    routeScopeKey('GET', '/projects/:id/replaced-repository'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/replaced-repository'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/qa'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/qa/metrics'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/qa/chat'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/qa/issues/:issueId/decision'),
    { kind: 'project', parameter: 'id', permission: 'code' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/qa/issues/:issueId/repair-now'),
    { kind: 'project', parameter: 'id', permission: 'code' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/repairs/retry'),
    { kind: 'project', parameter: 'id', permission: 'code' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/egress/host-block'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/egress/remove-request'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/egress/permanent'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/egress/activity'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/egress'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/egress/requests'),
    { kind: 'project', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/egress/decisions'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/egress/reopen'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/egress/revoke'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/vulnerability-scan/ignores'),
    { kind: 'project', parameter: 'id', permission: 'code' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/vulnerability-scan/ignores'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('DELETE', '/projects/:id/vulnerability-scan/ignores/:ignoreId'),
    { kind: 'project', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/vulnerability-scan'),
    { kind: 'project', parameter: 'id', permission: 'code' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/vulnerability-fix'),
    { kind: 'project', parameter: 'id', permission: 'code' },
  ],
  [
    routeScopeKey('POST', '/projects/:id/vulnerability-scan'),
    { kind: 'project', parameter: 'id', permission: 'code' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/live-meetings/online'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/live-meetings/:meetingId/online/stop'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/live-meetings/:meetingId/online/status'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('PATCH', '/sessions/:id/live-meetings/:meetingId/online/speakers'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [routeScopeKey('GET', '/projects/:id'), { kind: 'project', parameter: 'id', permission: 'read' }],
  [
    routeScopeKey('GET', '/projects/:id/github/issues'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/projects/:id/issues'),
    { kind: 'project', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/vulnerability-scan'),
    { kind: 'session', parameter: 'id', permission: 'code' },
  ],
  [routeScopeKey('GET', '/sessions/:id'), { kind: 'session', parameter: 'id', permission: 'read' }],
  [
    routeScopeKey('GET', '/sessions/:id/live-meetings'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    // Execute, not read: the view carries the guest's link with its PIN, which can book.
    routeScopeKey('GET', '/sessions/:id/scheduling-requests'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],

  [
    routeScopeKey('PUT', '/sessions/:id/live-meetings/:meetingId'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    // Finishing a recording files it like a stop does; it never discards content.
    routeScopeKey('POST', '/sessions/:id/live-meetings/:meetingId/finalize'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    // Discarding deletes what everyone in the session heard; like other destructive
    // replacements it needs management rights, not only the right to record.
    routeScopeKey('DELETE', '/sessions/:id/live-meetings/:meetingId'),
    { kind: 'session', parameter: 'id', permission: 'manage' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/live-meetings/:meetingId/addressed'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/live-meetings/:meetingId/speaker-name'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('PUT', '/sessions/:id/live-meetings/:meetingId/notes/:noteId'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/live-meetings/:meetingId/commands'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('POST', '/sessions/:id/live-meetings/:meetingId/commands'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    routeScopeKey('PUT', '/sessions/:id/live-meetings/:meetingId/commands/:commandId'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
  [
    // The projects a meeting may answer from; the assistant's grants are checked per user.
    routeScopeKey('GET', '/sessions/:id/live-meetings-knowledge'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('GET', '/sessions/:id/live-meetings/:meetingId/knowledge'),
    { kind: 'session', parameter: 'id', permission: 'read' },
  ],
  [
    routeScopeKey('PUT', '/sessions/:id/live-meetings/:meetingId/knowledge'),
    { kind: 'session', parameter: 'id', permission: 'execute' },
  ],
]);

const activeUserRoutes = new Set([
  // Enrollments and removal signers are bound to the active account in the handlers.
  routeScopeKey('GET', '/safe/approval-devices'),
  routeScopeKey('POST', '/safe/approval-devices'),
  routeScopeKey('POST', '/safe/approval-devices/remove'),
  // Pairing requests are bound to the requesting account or to the people asked to
  // confirm them inside the handlers; the Safe decides by the signatures that follow.
  routeScopeKey('POST', '/safe/approval-device-pairings'),
  routeScopeKey('GET', '/safe/approval-device-pairings'),
  routeScopeKey('GET', '/safe/approval-device-pairings/:id'),
  routeScopeKey('POST', '/safe/approval-device-pairings/:id/response'),
  routeScopeKey('POST', '/safe/approval-device-pairings/:id/reveal'),
  routeScopeKey('POST', '/safe/approval-device-pairings/:id/approval'),
  routeScopeKey('DELETE', '/safe/approval-device-pairings/:id'),
  // A device registers only its own push token: the handler refuses any id but
  // the authenticated device's. What it is then sent is targeted per user.
  routeScopeKey('POST', '/devices/:id/push-token'),
  // A device binds its installation key only to its own entry, proven by signature.
  routeScopeKey('POST', '/devices/current/installation-key'),
  // Whether public sharing is available on this server; nothing per project.
  routeScopeKey('GET', '/preview-capabilities'),
  // A share is named by its own id; the handler resolves its project and needs
  // execute there, the right that started it.
  routeScopeKey('DELETE', '/local-shares/:shareId'),
  routeScopeKey('DELETE', '/public-shares/:shareId'),
  // Results are limited to the projects the person may read inside the handler.
  routeScopeKey('GET', '/search/messages'),
  routeScopeKey('GET', '/project-inquiries/pending'),
  // Personal context is bound to the authenticated identity inside the handlers.
  routeScopeKey('GET', '/me/context'),
  routeScopeKey('PUT', '/me/context'),
  // The display name is bound to the authenticated identity inside the handlers.
  routeScopeKey('GET', '/me/profile'),
  routeScopeKey('PUT', '/me/profile'),
  // A person's own GitHub connection, bound to the authenticated identity inside the handlers.
  routeScopeKey('GET', '/me/github'),
  routeScopeKey('POST', '/me/github/authorize'),
  routeScopeKey('POST', '/me/github/authorize/complete'),
  routeScopeKey('DELETE', '/me/github'),
  // A person's own AI provider accounts, bound to the authenticated identity inside the handlers.
  routeScopeKey('GET', '/me/provider-connections'),
  routeScopeKey('POST', '/me/provider-connections/:provider/login'),
  routeScopeKey('GET', '/me/provider-connections/logins/:sessionId'),
  routeScopeKey('POST', '/me/provider-connections/logins/:sessionId/code'),
  routeScopeKey('PUT', '/me/provider-connections/opencode'),
  routeScopeKey('DELETE', '/me/provider-connections/:provider'),
  routeScopeKey('PUT', '/me/provider-connections/:provider/default'),
  routeScopeKey('PATCH', '/me/provider-connections/accounts/:connectionId'),
  routeScopeKey('DELETE', '/me/provider-connections/accounts/:connectionId'),
  routeScopeKey('PUT', '/me/provider-connections/accounts/:connectionId/models'),
  // A person's own commit identity and signing key, bound to the authenticated identity inside the handlers.
  routeScopeKey('GET', '/me/git-identity'),
  routeScopeKey('PUT', '/me/git-identity'),
  routeScopeKey('POST', '/me/git-identity/signing-key'),
  // Any active user may open the live connection; every session it subscribes
  // to is authorized individually, like `GET /sessions/:id`. The WebSocket
  // handshake consumes the ticket, not a paired-device bearer.
  routeScopeKey('POST', '/live/ticket'),
  // Control is filtered out for everyone but administrators inside the handler.
  routeScopeKey('GET', '/projects'),
  // Models are narrowed to the person's own accounts inside the handler; with a
  // `projectId` the handler also checks execute permission in that project.
  routeScopeKey('GET', '/models'),
  // Sessions are filtered to readable projects inside the handler, and creating
  // one is checked against the target project there.
  routeScopeKey('GET', '/sessions'),
  routeScopeKey('POST', '/sessions'),
  // An administrator orders the overview for everyone; a member keeps an order of
  // their own, for projects they may read, decided inside the handlers.
  routeScopeKey('PATCH', '/projects/order'),
  routeScopeKey('PATCH', '/sessions/order'),
  routeScopeKey('GET', '/auth/session'),
  routeScopeKey('POST', '/auth/logout'),
  // Tasks are owner-scoped inside the handler (docs/TASKS_AND_QUICK_CAPTURE_CONCEPT.md §7.2).
  routeScopeKey('GET', '/tasks'),
  // Scheduling requests are filtered and checked per project inside the handler.
  routeScopeKey('GET', '/scheduling-requests'),
  routeScopeKey('POST', '/scheduling-requests/:requestId/revoke'),
  // Running meetings are filtered per session inside the handler; unassigned ones are
  // listed for administrators only. Assigning and discarding stay administrator routes.
  routeScopeKey('GET', '/live-meetings/active'),
  routeScopeKey('GET', '/tasks/:id/attachments/:hash'),
  routeScopeKey('PUT', '/tasks/:id'),
  routeScopeKey('PATCH', '/tasks/:id'),
  routeScopeKey('DELETE', '/tasks/:id'),
]);

/**
 * Session and project routes that deliberately stay administrator-only: creating
 * projects, cross-session links and moves, diagnostics, and everything bound to
 * the administrator's own Google account. Every other session or project route
 * must declare its resource and permission above; a guard test holds that.
 */
export const ADMINISTRATOR_ONLY_RESOURCE_ROUTES: ReadonlySet<string> = new Set([
  // A project's settings include instance-wide choices; managers rename projects
  // and set their own default model through their own routes.
  routeScopeKey('PATCH', '/projects/:id/settings'),
  // Adding a Doppler binding reads Doppler with a connection's instance token.
  routeScopeKey('POST', '/projects/:id/doppler/bindings'),
  routeScopeKey('PATCH', '/projects/:id/doppler/bindings/:bindingId'),
  routeScopeKey('DELETE', '/projects/:id/doppler/bindings/:bindingId'),
  // Granting a network share folder browses the share with its stored account;
  // the access level decides what every agent of the project may write there.
  routeScopeKey('POST', '/projects/:id/network-shares/folders'),
  routeScopeKey('PATCH', '/projects/:id/network-shares/folders/:folderId'),
  routeScopeKey('DELETE', '/projects/:id/network-shares/folders/:folderId'),
  routeScopeKey('POST', '/projects'),
  routeScopeKey('POST', '/projects/:id/link'),
  routeScopeKey('POST', '/projects/:id/link-github'),
  routeScopeKey('POST', '/sessions/:id/project'),
  routeScopeKey('GET', '/sessions/:id/links'),
  routeScopeKey('GET', '/sessions/:id/linked-message-approvals'),
  routeScopeKey('GET', '/sessions/:id/diagnostics'),
  routeScopeKey('POST', '/sessions/:id/debug/scroll'),
  routeScopeKey('POST', '/sessions/:id/google-drive/import'),
  routeScopeKey('GET', '/sessions/:id/calendar'),
  routeScopeKey('PUT', '/sessions/:id/calendar'),
  routeScopeKey('DELETE', '/sessions/:id/calendar'),
  routeScopeKey('GET', '/sessions/:id/contacts'),
  routeScopeKey('PUT', '/sessions/:id/contacts'),
  routeScopeKey('DELETE', '/sessions/:id/contacts'),
  routeScopeKey('GET', '/sessions/:id/gmail'),
  routeScopeKey('PUT', '/sessions/:id/gmail'),
  routeScopeKey('DELETE', '/sessions/:id/gmail'),
  routeScopeKey('GET', '/sessions/:id/google-slides/deck'),
  routeScopeKey('PUT', '/sessions/:id/google-slides/deck'),
  routeScopeKey('DELETE', '/sessions/:id/google-slides/deck'),
  routeScopeKey('GET', '/sessions/:id/google-workspace/file'),
  routeScopeKey('PUT', '/sessions/:id/google-workspace/file'),
  routeScopeKey('DELETE', '/sessions/:id/google-workspace/file'),
  routeScopeKey('GET', '/sessions/:id/google/:service'),
  routeScopeKey('PUT', '/sessions/:id/google/:service'),
  routeScopeKey('GET', '/projects/:id/google/:service'),
  routeScopeKey('PUT', '/projects/:id/google/:service'),
  routeScopeKey('DELETE', '/projects/:id/google/:service'),
  routeScopeKey('PUT', '/projects/:id/google-drive/folder'),
  routeScopeKey('DELETE', '/projects/:id/google-drive/folder'),
  routeScopeKey('GET', '/projects/:id/google-drive/folders'),
  routeScopeKey('DELETE', '/projects/:id/google-drive/folders/:linkId'),
  routeScopeKey('GET', '/projects/:id/google-drive/folders/:folderId/files'),
  routeScopeKey('GET', '/projects/:id/google-drive/folders/:folderId/files/:fileId'),
  routeScopeKey('GET', '/projects/:id/google-drive/folders/:folderId/files/:fileId/download'),
  routeScopeKey('PATCH', '/projects/:id/google-drive/folders/:folderId/files/:fileId'),
  routeScopeKey('DELETE', '/projects/:id/google-drive/folders/:folderId/files/:fileId'),
  routeScopeKey('POST', '/projects/:id/google-drive/folders/:folderId/files/:fileId/import'),
  routeScopeKey('POST', '/projects/:id/google-drive/folders/:folderId/files/create'),
  routeScopeKey('POST', '/projects/:id/google-drive/folders/:folderId/files/upload'),
  routeScopeKey('PUT', '/projects/:id/google-drive/folders/:folderId/files/:fileId/content'),
]);

export function pairedRoutePolicy(method: string, routeUrl: string): PairedRoutePolicy {
  const key = routeScopeKey(method, routeUrl);
  if (activeUserRoutes.has(key)) return { kind: 'active_user' };
  return resourceRules.get(key) ?? { kind: 'administrator' };
}

export interface PairedRoutePolicyStore {
  isActiveLocalUser(userId: string): Promise<boolean>;
  isActiveAdministrator(userId: string): Promise<boolean>;
  hasProjectPermission(
    userId: string,
    projectId: string,
    permission: ProjectPermission,
  ): Promise<boolean>;
  getSession(sessionId: string): Promise<{ projectId: string | null } | undefined>;
  /** Whether the user created the project; absent, only administrators qualify. */
  isProjectCreator?(userId: string, projectId: string): Promise<boolean>;
}

export async function authorizePairedRoute(
  store: PairedRoutePolicyStore,
  userId: string,
  method: string,
  routeUrl: string,
  params: Record<string, unknown>,
): Promise<'allow' | 'forbidden' | 'not_found'> {
  const policy = pairedRoutePolicy(method, routeUrl);
  if (policy.kind === 'active_user') {
    return (await store.isActiveLocalUser(userId)) ? 'allow' : 'forbidden';
  }
  if (policy.kind === 'administrator') {
    return (await store.isActiveAdministrator(userId)) ? 'allow' : 'forbidden';
  }
  const resourceId = params[policy.parameter];
  if (typeof resourceId !== 'string') return 'not_found';
  if (policy.kind === 'project_creator') {
    if (await store.isActiveAdministrator(userId)) return 'allow';
    return (await store.isActiveLocalUser(userId)) &&
      (await store.isProjectCreator?.(userId, resourceId)) === true &&
      (await store.hasProjectPermission(userId, resourceId, 'read'))
      ? 'allow'
      : 'forbidden';
  }
  // These routes were the administrator's before members could use them; an
  // administrator keeps every one of them.
  if (await store.isActiveAdministrator(userId)) return 'allow';
  const projectId =
    policy.kind === 'project' ? resourceId : (await store.getSession(resourceId))?.projectId;
  if (projectId === undefined) return 'not_found';
  if (projectId === null) {
    return (await store.isActiveAdministrator(userId)) ? 'allow' : 'forbidden';
  }
  return (await store.hasProjectPermission(userId, projectId, policy.permission))
    ? 'allow'
    : 'forbidden';
}
