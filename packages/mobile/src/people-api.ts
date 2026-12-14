import { z } from 'zod';

import type { TransportRequestInit } from './api.js';

// The calls of shared projects (ADR 0023): a project's team and invitations,
// joining a team, and the signed-in person's own provider accounts. `VerityClient`
// carries them as its own methods (docs/adr/0029-module-boundaries-and-file-size.md).

export const agentLoginProviderSchema = z.enum(['claude', 'codex']);
export type AgentLoginProvider = z.infer<typeof agentLoginProviderSchema>;
export const agentLoginSchema = z.object({
  sessionId: z.string().min(1),
  provider: agentLoginProviderSchema,
  status: z.enum(['starting', 'ready', 'waiting', 'complete', 'failed']),
  verificationUri: z.string().nullable(),
  userCode: z.string().nullable(),
  needsCode: z.boolean(),
  configured: z.boolean(),
  message: z.string().nullable(),
});
export type AgentLogin = z.infer<typeof agentLoginSchema>;
export const agentLoginResponseSchema = z.object({ login: agentLoginSchema });

/** What the requesting person may do in a project (ADR 0023 §1). The whole
 *  object is absent from servers that left every change to administrators;
 *  `canExecute` and `canCode` from servers that predate the Code permission. */
export const projectViewerSchema = z.object({
  canExecute: z.boolean().optional(),
  canCode: z.boolean().optional(),
  canManage: z.boolean(),
  /** Whether the person administers the instance. Absent from older servers. */
  isAdministrator: z.boolean().optional(),
  /** Whether the person may delete the project: its creator or an
   *  administrator. Absent from older servers. */
  canDelete: z.boolean().optional(),
});

/** A project's team (ADR 0023 §1): members and open invitations. */
const projectMemberSchema = z.object({
  userId: z.string(),
  displayName: z.string().nullable(),
  canRead: z.boolean(),
  canExecute: z.boolean(),
  /** "Can work with code". Absent from servers that predate it. */
  canCode: z.boolean().optional(),
  canManage: z.boolean(),
  creator: z.boolean(),
  joinedAt: z.string(),
});
export type ProjectMember = z.infer<typeof projectMemberSchema>;
const projectInvitationSchema = z.object({
  id: z.string(),
  inviteeName: z.string(),
  canExecute: z.boolean(),
  canCode: z.boolean().optional(),
  /** `failed`: the join or the invitation did not go through; invite again. */
  state: z.enum(['creating', 'open', 'redeemed', 'revoked', 'expired', 'failed']),
  expiresAt: z.string(),
  createdAt: z.string(),
});
export type ProjectInvitation = z.infer<typeof projectInvitationSchema>;
/**
 * Whether invitations can get their link from Uplink, or why not. Absent from
 * older servers, and an unknown value reads as absent: neither hides anything.
 */
const teamSharingSchema = z
  .enum(['available', 'uplink_offline', 'not_entitled', 'not_negotiated', 'unavailable'])
  .optional()
  .catch(undefined);
export type TeamSharing = NonNullable<z.infer<typeof teamSharingSchema>>;
/** Inviting cannot work here: the link would never appear. Offline only waits. */
export function teamSharingUnavailable(sharing: TeamSharing | undefined): boolean {
  return sharing === 'not_entitled' || sharing === 'not_negotiated' || sharing === 'unavailable';
}
export const projectTeamSchema = z.object({
  members: z.array(projectMemberSchema),
  invitations: z.array(projectInvitationSchema),
  teamSharing: teamSharingSchema,
});
export type ProjectTeam = z.infer<typeof projectTeamSchema>;
/** What the server holds of a join link; the inviter's app adds pin and address. */
export const invitationLinkFieldsSchema = z.object({
  version: z.literal(1),
  purpose: z.literal('team-member'),
  invitationId: z.string(),
  secret: z.string(),
  expiresAt: z.number(),
  serverId: z.string(),
  identityKey: z.string(),
  uplinkOrigin: z.string(),
  installationId: z.string(),
  installationHandle: z.string(),
  display: z.object({ inviterName: z.string(), projectName: z.string() }).optional(),
});
export type InvitationLinkFields = z.infer<typeof invitationLinkFieldsSchema>;
const invitationResponseSchema = z.object({
  invitation: projectInvitationSchema,
  linkFields: invitationLinkFieldsSchema.nullable(),
  teamSharing: teamSharingSchema,
});
type InvitationResponse = z.infer<typeof invitationResponseSchema>;

/** A provider account of the signed-in person's own (ADR 0023 §3). */
const providerConnectionKindSchema = z.enum(['claude', 'codex', 'opencode']);
export type ProviderConnectionKind = z.infer<typeof providerConnectionKindSchema>;
/**
 * Whether the provider still accepts an account's sign-in (ADR 0023 §3a). An
 * older server reports none, and a state this client does not know reads as
 * working: claiming an account expired would send someone to sign it in again.
 */
export const signInStateSchema = z.enum(['ok', 'expired']).catch('ok');
export type SignInState = z.infer<typeof signInStateSchema>;

const providerConnectionSchema = z.object({
  /** Absent for the administrator's instance sign-in, and from older servers. */
  id: z.string().optional(),
  provider: providerConnectionKindSchema,
  baseUrl: z.string().nullable(),
  models: z.array(z.string()),
  updatedAt: z.string(),
  /** The account's name, such as its plan; null when it has none. */
  label: z.string().nullable().default(null),
  /** Signed in by the administrator and given to this person (ADR 0023 §3a). */
  managed: z.boolean().default(false),
  /** The administrator's shared OpenCode access, granted to this person (§3b).
   *  Managed like an assigned account, but serving others too. */
  shared: z.boolean().default(false),
  /** The account new sessions start on; older servers had one per provider. */
  isDefault: z.boolean().default(true),
  signIn: signInStateSchema,
  /** Of the person's own OpenCode accounts: everything the provider listed
   *  (`models` holds the enabled ones) and what they switched off. */
  catalogModels: z.array(z.string()).optional(),
  disabledModels: z.array(z.string()).optional(),
});
export type ProviderConnection = z.infer<typeof providerConnectionSchema>;
export const providerConnectionsSchema = z.preprocess(
  (raw) => {
    if (typeof raw !== 'object' || raw === null || !('connections' in raw)) return raw;
    const { connections } = raw;
    if (!Array.isArray(connections)) return raw;
    // A server that names accounts sends `managed` with every one, the instance
    // sign-in included; an older server never does, and refuses a second account.
    const namesAccounts = connections.some(
      (connection: unknown) =>
        typeof connection === 'object' && connection !== null && 'managed' in connection,
    );
    return { ...raw, namesAccounts };
  },
  z.object({
    connections: z.array(providerConnectionSchema),
    /** The administrator's turns fall back to the instance logins. */
    usesInstanceLogins: z.boolean(),
    /** The server takes several accounts per provider; false from older servers. */
    namesAccounts: z.boolean().optional(),
    openCodeNamedAccounts: z.boolean().optional(),
  }),
);
export type ProviderConnections = z.infer<typeof providerConnectionsSchema>;
const openCodeConnectionSchema = z.object({
  provider: z.literal('opencode'),
  baseUrl: z.string(),
  models: z.array(z.string()),
  /** The account that was saved; older servers do not name it. */
  id: z.string().optional(),
});

const teamJoinedSchema = z.object({
  completionExpiresAt: z.number().int().positive(),
  token: z.string().min(1),
  tokenId: z.string().min(1),
  userId: z.string().min(1),
  projectId: z.string().min(1),
});
export type TeamJoined = z.infer<typeof teamJoinedSchema>;

/** The client's own request, which these calls go through. */
type Request = (path: string, init: TransportRequestInit) => Promise<Response>;

/** The signed-in person (`GET /me/profile`). */
const myProfileSchema = z.object({
  userId: z.string(),
  role: z.string(),
  displayName: z.string().nullable(),
});
export type MyProfile = z.infer<typeof myProfileSchema>;

/** The signed-in person's own GitHub account (ADR 0023 §3). */
const myGitHubSchema = z.object({
  /** Whether the administrator gave Verity the App's OAuth client. */
  configured: z.boolean(),
  connected: z.boolean(),
  login: z.string().nullable(),
});
export type MyGitHub = z.infer<typeof myGitHubSchema>;

/** The team and personal connection calls, bound to the client's `request`. */
export function peopleClient(request: Request) {
  return {
    teamJoinCapabilities: async (): Promise<{ completion: 1 }> => {
      const res = await request('/team/join/capabilities', { method: 'GET' });
      return z.object({ completion: z.literal(1) }).parse(await res.json());
    },
    completeTeamJoin: async (): Promise<{ projectId: string; confirmed: boolean }> => {
      const res = await request('/team/join/complete', { method: 'POST' });
      return z
        .object({ projectId: z.string().min(1), confirmed: z.boolean() })
        .parse(await res.json());
    },
    getProjectTeam: async (projectId: string): Promise<ProjectTeam> => {
      const res = await request(`/projects/${encodeURIComponent(projectId)}/team`, {
        method: 'GET',
      });
      return projectTeamSchema.parse(await res.json());
    },

    /** Invite a person to read, or to read and send messages ("Can edit"),
     *  optionally working with code. */
    createProjectInvitation: async (
      projectId: string,
      input: {
        inviteeName: string;
        canExecute: boolean;
        canCode?: boolean;
        /** Levels in the project's network folders, given on joining; others are no access. */
        networkShareAccess?: {
          folderId: string;
          accessMode: 'none' | 'read-only' | 'read-write';
        }[];
        inviterName?: string;
        /** A free managed AI account the person gets on joining; administrators only. */
        managedConnectionId?: string;
      },
    ): Promise<InvitationResponse> => {
      const res = await request(`/projects/${encodeURIComponent(projectId)}/invitations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
      return invitationResponseSchema.parse(await res.json());
    },

    getProjectInvitation: async (
      projectId: string,
      invitationId: string,
    ): Promise<InvitationResponse> => {
      const res = await request(
        `/projects/${encodeURIComponent(projectId)}/invitations/${encodeURIComponent(invitationId)}`,
        { method: 'GET' },
      );
      return invitationResponseSchema.parse(await res.json());
    },

    revokeProjectInvitation: async (projectId: string, invitationId: string): Promise<void> => {
      await request(
        `/projects/${encodeURIComponent(projectId)}/invitations/${encodeURIComponent(invitationId)}`,
        { method: 'DELETE' },
      );
    },

    setProjectMemberRights: async (
      projectId: string,
      userId: string,
      rights: { canExecute: boolean; canCode?: boolean; canManage: boolean },
    ): Promise<ProjectMember> => {
      const res = await request(
        `/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
        {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(rights),
        },
      );
      return z.object({ member: projectMemberSchema }).parse(await res.json()).member;
    },

    removeProjectMember: async (projectId: string, userId: string): Promise<void> => {
      await request(
        `/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`,
        { method: 'DELETE' },
      );
    },

    /** The signed-in person and their role on the instance. */
    myProfile: async (): Promise<MyProfile> => {
      const res = await request('/me/profile', { method: 'GET' });
      return myProfileSchema.parse(await res.json());
    },

    /** The signed-in person's own GitHub account. */
    myGitHub: async (): Promise<MyGitHub> => {
      const res = await request('/me/github', { method: 'GET' });
      return myGitHubSchema.parse(await res.json());
    },

    /** Starts GitHub's sign-in for the signed-in person; open the returned URL. */
    authorizeMyGitHub: async (): Promise<{ authorizeUrl: string }> => {
      const res = await request('/me/github/authorize', { method: 'POST' });
      return z.object({ authorizeUrl: z.string().url() }).parse(await res.json());
    },

    /** Hands GitHub's `code` and `state` back to the server after the sign-in. */
    completeMyGitHub: async (input: {
      code: string;
      state: string;
    }): Promise<{ login: string }> => {
      const res = await request('/me/github/authorize/complete', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
      return z.object({ login: z.string() }).parse(await res.json());
    },

    disconnectMyGitHub: async (): Promise<void> => {
      await request('/me/github', { method: 'DELETE' });
    },

    /** The signed-in person's own provider accounts; never any credential. */
    listProviderConnections: async (): Promise<ProviderConnections> => {
      const res = await request('/me/provider-connections', { method: 'GET' });
      return providerConnectionsSchema.parse(await res.json());
    },

    /** Starts a login whose result becomes the signed-in person's own account. */
    startProviderConnectionLogin: async (provider: AgentLoginProvider): Promise<AgentLogin> => {
      const res = await request(`/me/provider-connections/${provider}/login`, {
        method: 'POST',
      });
      return agentLoginResponseSchema.parse(await res.json()).login;
    },

    getProviderConnectionLogin: async (sessionId: string): Promise<AgentLogin> => {
      const res = await request(
        `/me/provider-connections/logins/${encodeURIComponent(sessionId)}`,
        { method: 'GET' },
      );
      return agentLoginResponseSchema.parse(await res.json()).login;
    },

    submitProviderConnectionLoginCode: async (
      sessionId: string,
      code: string,
    ): Promise<AgentLogin> => {
      const res = await request(
        `/me/provider-connections/logins/${encodeURIComponent(sessionId)}/code`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code }),
        },
      );
      return agentLoginResponseSchema.parse(await res.json()).login;
    },

    /** Saves the person's own OpenCode provider after it answered with its models. */
    setOpenCodeConnection: async (input: {
      baseUrl: string;
      apiKey?: string;
      account?: string;
      label?: string | null;
    }): Promise<z.infer<typeof openCodeConnectionSchema>> => {
      const res = await request('/me/provider-connections/opencode', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
      return openCodeConnectionSchema.parse(await res.json());
    },

    disconnectProviderConnection: async (provider: ProviderConnectionKind): Promise<void> => {
      await request(`/me/provider-connections/${provider}`, { method: 'DELETE' });
    },

    /** Sets the signed-in person's own default model for a project. */
    setOwnProjectDefaultModel: async (
      projectId: string,
      model: string | null,
    ): Promise<{ defaultModel: string | null }> => {
      const res = await request(`/projects/${encodeURIComponent(projectId)}/default-model`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model }),
      });
      return z.object({ defaultModel: z.string().nullable() }).parse(await res.json());
    },

    /**
     * Join a project with a team invitation, pairing this device to the invited
     * person (ADR 0023 §7). Unauthenticated: the invitation secret is the
     * credential. A retry with the same `redemptionId` is a replay.
     */
    joinTeam: async (body: {
      invitationId: string;
      secret: string;
      redemptionId: string;
      displayName: string;
      deviceLabel?: string;
    }): Promise<TeamJoined> => {
      const res = await request('/team/join', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, completionProtocol: 1 }),
      });
      return teamJoinedSchema.parse(await res.json());
    },
  };
}
