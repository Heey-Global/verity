import type { AuditRecorder } from './audit-recorder.js';
import type { FastifyInstance } from 'fastify';
import {
  ProjectTeamError,
  type Database,
  type EventStore,
  type ProjectInvitation,
  type ProjectMember,
} from '@verity/store';
import type { Transaction } from 'kysely';
import { z } from 'zod';
import './fastify-augmentation.js';
import { teamInvitationsPossible, type TeamAvailability } from './uplink-feature-state.js';
import { revokeBuiltinSecretGrants } from './brokered-http-grants.js';
import { viewerId } from './view-state-routes.js';

type Store = Pick<EventStore, 'projectTeam' | 'userProfiles' | 'userProviderConnections'>;

const projectParams = z.object({ id: z.string().min(1).max(200) }).strict();
const invitationParams = projectParams.extend({ invitationId: z.string().uuid() }).strict();
const memberParams = projectParams.extend({ userId: z.string().min(1).max(200) }).strict();
const inviteBody = z
  .object({
    inviteeName: z.string().trim().min(1).max(80),
    /** "Can edit"; without it the person can read. */
    canExecute: z.boolean(),
    /** "Can work with code"; only with `canExecute`. Absent from apps that predate it. */
    canCode: z.boolean().optional(),
    /** Levels in the project's network share folders; folders not named start without access. */
    networkShareAccess: z
      .array(
        z
          .object({
            folderId: z.string().min(1).max(200),
            accessMode: z.enum(['none', 'read-only', 'read-write']),
          })
          .strict(),
      )
      .max(500)
      .refine(
        (levels) => new Set(levels.map((level) => level.folderId)).size === levels.length,
        'Name each folder once.',
      )
      .optional(),
    /** The inviter's own name, as invited people see it (asked once). */
    inviterName: z.string().trim().min(1).max(80).optional(),
    /** A free managed AI account the invitee holds once they join (ADR 0023 §3a). */
    managedConnectionId: z.string().uuid().optional(),
  })
  .strict();
// Without `canCode` (an app that predates it) the store keeps the member's Code
// where their other rights still allow it.
const rightsBody = z
  .object({ canExecute: z.boolean(), canCode: z.boolean().optional(), canManage: z.boolean() })
  .strict();

const publicInvitation = (invitation: ProjectInvitation) => ({
  id: invitation.id,
  inviteeName: invitation.inviteeName,
  canExecute: invitation.canExecute,
  canCode: invitation.canCode,
  state: invitation.state,
  expiresAt: invitation.expiresAt.toISOString(),
  createdAt: invitation.createdAt.toISOString(),
});

const publicMember = (member: ProjectMember) => ({
  userId: member.userId,
  displayName: member.displayName,
  canRead: member.canRead,
  canExecute: member.canExecute,
  canCode: member.canCode,
  canManage: member.canManage,
  creator: member.creator,
  joinedAt: member.joinedAt.toISOString(),
});

/**
 * A project's team: its members and open invitations (ADR 0023 §1). Every route
 * needs the permission to manage the project, which the route policy enforces.
 */
export function registerProjectTeamRoutes(
  app: FastifyInstance,
  deps: {
    store: Store;
    /**
     * What Core knows of an invitation's join link (team contract D5): its own
     * identity and the Uplink installation, or undefined while Uplink is not
     * connected. The inviter's app adds the pin and its server address.
     */
    linkIdentity?: () =>
      | {
          serverId: string;
          identityKey: string;
          uplinkOrigin: string;
          installationId: string;
          installationHandle: string;
        }
      | undefined;
    /**
     * Whether invitations can get their link from Uplink, or why not. Absent
     * → not reported, and invitations are never refused for it.
     */
    teamSharing?: () => TeamAvailability;
    projectName: (projectId: string) => Promise<string | undefined>;
    /** Ends the person's access to the project at once (ADR 0023 §6). */
    onMemberRemoved?: (projectId: string, userId: string) => Promise<void>;
    /** Removes and records the person's private secrets within the membership transaction. */
    deleteMemberSecrets?: (
      tx: Transaction<Database>,
      projectId: string,
      userId: string,
      actorId: string,
    ) => Promise<void>;
    /** Records that an administrator gave a managed AI account with an invitation. */
    auditOffer?: AuditRecorder['managedAccountOffered'];
  },
): void {
  const team = () => deps.store.projectTeam;
  // The app hides inviting, or explains a link that cannot come, from this.
  const sharing = () => (deps.teamSharing === undefined ? {} : { teamSharing: deps.teamSharing() });
  const refusal = (error: unknown) => {
    if (!(error instanceof ProjectTeamError)) throw error;
    const status =
      error.code === 'member_not_found' ? 404 : error.code === 'invalid_rights' ? 400 : 409;
    return { status, body: { error: error.message, code: error.code } };
  };
  const linkFields = async (invitation: ProjectInvitation, projectId: string, viewer: string) => {
    if (invitation.state !== 'open' || invitation.invitationId === null) return null;
    // The secret is for the one who invited: another manager sees the
    // invitation, but cannot send it on in the inviter's name.
    if (invitation.inviterUserId !== viewer) return null;
    const identity = deps.linkIdentity?.();
    if (identity === undefined) return null;
    const secret = await team().invitationSecret(projectId, invitation.id);
    if (secret === undefined) return null;
    const inviterName = (await deps.store.userProfiles.read(viewer))?.displayName ?? 'Verity';
    const projectName = (await deps.projectName(projectId)) ?? 'Project';
    return {
      version: 1,
      purpose: 'team-member',
      invitationId: invitation.invitationId,
      secret,
      expiresAt: invitation.expiresAt.getTime(),
      ...identity,
      display: { inviterName, projectName },
    };
  };

  app.get('/projects/:id/team', async (request, reply) => {
    const { id } = projectParams.parse(request.params);
    reply.header('cache-control', 'no-store');
    const [members, invitations] = await Promise.all([
      team().listMembers(id),
      team().listInvitations(id),
    ]);
    return {
      members: members.map(publicMember),
      invitations: invitations.map(publicInvitation),
      ...sharing(),
    };
  });

  app.post('/projects/:id/invitations', async (request, reply) => {
    const { id } = projectParams.parse(request.params);
    const body = inviteBody.parse(request.body);
    const viewer = viewerId(request);
    const availability = deps.teamSharing?.();
    // Refused before anything is stored: the link could never appear, and the
    // inviter would wait for it until the invitation expired.
    if (availability !== undefined && !teamInvitationsPossible(availability))
      return reply.code(409).send({
        error: "Team sharing isn't available for this installation",
        code: 'team_sharing_unavailable',
        reason: availability,
      });
    if (body.inviterName !== undefined)
      await deps.store.userProfiles.setDisplayName(viewer, body.inviterName);
    try {
      const { invitation } = await team().createInvitation({
        projectId: id,
        inviterUserId: viewer,
        inviteeName: body.inviteeName,
        canExecute: body.canExecute,
        ...(body.canCode === undefined ? {} : { canCode: body.canCode }),
        ...(body.networkShareAccess === undefined
          ? {}
          : { networkShareAccess: body.networkShareAccess }),
        ...(body.managedConnectionId === undefined
          ? {}
          : { managedConnectionId: body.managedConnectionId }),
      });
      if (body.managedConnectionId !== undefined) {
        const account = await deps.store.userProviderConnections.getById(body.managedConnectionId);
        if (account?.provider === 'claude' || account?.provider === 'codex')
          await deps.auditOffer?.({
            connectionId: body.managedConnectionId,
            provider: account.provider,
            invitationId: invitation.id,
            projectId: id,
            initiator: { kind: 'user', userId: viewer },
          });
      }
      reply.header('cache-control', 'no-store').code(201);
      return {
        invitation: publicInvitation(invitation),
        linkFields: null,
        ...(availability === undefined ? {} : { teamSharing: availability }),
      };
    } catch (error) {
      const { status, body: answer } = refusal(error);
      return reply.code(status).send(answer);
    }
  });

  app.get('/projects/:id/invitations/:invitationId', async (request, reply) => {
    const { id, invitationId } = invitationParams.parse(request.params);
    const invitation = (await team().listInvitations(id)).find(
      (candidate) => candidate.id === invitationId,
    );
    if (invitation === undefined) return reply.code(404).send({ error: 'invitation not found' });
    reply.header('cache-control', 'no-store');
    return {
      invitation: publicInvitation(invitation),
      // Only for the inviter's own app, which adds tlsPin and coreOrigin.
      linkFields: await linkFields(invitation, id, viewerId(request)),
      ...sharing(),
    };
  });

  app.delete('/projects/:id/invitations/:invitationId', async (request, reply) => {
    const { id, invitationId } = invitationParams.parse(request.params);
    if (!(await team().revokeInvitation(id, invitationId)))
      return reply.code(404).send({ error: 'invitation not found' });
    return reply.code(204).send();
  });

  app.patch('/projects/:id/members/:userId', async (request, reply) => {
    const { id, userId } = memberParams.parse(request.params);
    const rights = rightsBody.parse(request.body);
    let member: ProjectMember;
    try {
      member = await team().setMemberRights(id, userId, rights, (tx, permission) =>
        revokeBuiltinSecretGrants(tx, id, userId, permission),
      );
    } catch (error) {
      const { status, body } = refusal(error);
      return reply.code(status).send(body);
    }
    // Down to reading: whatever they started to run ends now, as on removal.
    if (!member.canExecute) await deps.onMemberRemoved?.(id, userId);
    return { member: publicMember(member) };
  });

  app.delete('/projects/:id/members/:userId', async (request, reply) => {
    const { id, userId } = memberParams.parse(request.params);
    try {
      const deleteSecrets = deps.deleteMemberSecrets;
      const actorId = viewerId(request);
      await team().removeMember(id, userId, undefined, async (tx) => {
        await revokeBuiltinSecretGrants(tx, id, userId, 'execute');
        await deleteSecrets?.(tx, id, userId, actorId);
      });
    } catch (error) {
      const { status, body } = refusal(error);
      // A retry after the membership was already gone still ends their access:
      // the first attempt may have failed after removing it.
      if (error instanceof ProjectTeamError && error.code === 'member_not_found')
        await deps.onMemberRemoved?.(id, userId);
      return reply.code(status).send(body);
    }
    await deps.onMemberRemoved?.(id, userId);
    return reply.code(204).send();
  });
}
