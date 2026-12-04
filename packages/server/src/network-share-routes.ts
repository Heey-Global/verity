import type { FastifyInstance, FastifyReply } from 'fastify';
import {
  InvalidNetworkSharePathError,
  NetworkShareMemberError,
  NetworkShareTargetChangedError,
  NetworkShareGrantBusyError,
  SealedError,
  normalizeNetworkSharePath,
  type EventStore,
  type NetworkShareConnectionRecord,
  type NetworkShareMemberLevel,
  type NetworkShareTeamMember,
  type ProjectNetworkShareFolderRecord,
} from '@verity/store';
import { z } from 'zod';

import { networkShareLevels, type NetworkShareLevelOf } from './network-share-access.js';
import { NetworkShareError, type NetworkShareClient, type SmbTarget } from './network-share-smb.js';

const GRANT_VERIFY_TIMEOUT_MS = 30_000;

const id = z.string().min(1).max(200);
const label = z.string().trim().min(1).max(100);
// smbclient reads USER as `user%password`; a `%` would split the name.
const username = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .refine((value) => !value.includes('%'), 'Usernames cannot contain %.')
  .refine((value) => !hasControlCharacter(value), 'Usernames cannot contain control characters.');
// Both reach smbclient through its environment, which cannot carry a NUL byte.
const password = z
  .string()
  .min(1)
  .max(1024)
  .refine((value) => !value.includes('\0'), 'Passwords cannot contain a NUL character.');
// The folder's own level is the one owners and administrators hold; it may close the folder to them.
const accessMode = z.enum(['none', 'read-only', 'read-write']);
// Team members' own levels; members not named keep theirs.
const memberLevels = z
  .array(z.object({ userId: id, accessMode }).strict())
  .max(500)
  .refine(
    (levels) => new Set(levels.map((level) => level.userId)).size === levels.length,
    'Name each member once.',
  );
const address = z.string().trim().min(3).max(600);

const createBody = z.object({ label, address, username, password }).strict();
const updateBody = z
  .object({
    label: label.optional(),
    address: address.optional(),
    username: username.optional(),
    password: password.optional(),
  })
  .strict();
const browseQuery = z.object({ path: z.string().max(1024).optional() }).strict();
const grantBody = z
  .object({
    connectionId: id,
    path: z.string().max(1024),
    accessMode: accessMode.optional(),
    members: memberLevels.optional(),
  })
  .strict();
const accessBody = z
  .object({ accessMode: accessMode.optional(), members: memberLevels.optional() })
  .strict()
  .refine((body) => body.accessMode !== undefined || body.members !== undefined);

const HOST =
  /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*$|^\d{1,3}(?:\.\d{1,3}){3}$/;
const SHARE = /^[^\\/:*?"<>|]{1,80}$/;
/** Returned instead of a tested revision when the saved password would follow to a new address. */
const PASSWORD_REQUIRED = Symbol('password required');
const hasControlCharacter = (value: string) =>
  [...value].some((character) => character.charCodeAt(0) < 0x20 || character === '\u007f');

class InvalidNetworkShareAddressError extends Error {
  constructor() {
    super('Enter the address as smb://server/shared-folder or \\\\server\\shared-folder.');
    this.name = 'InvalidNetworkShareAddressError';
  }
}

/**
 * The server and shared folder an address names, as Finder (`smb://nas/team`)
 * or Explorer (`\\nas\team`) write it. A path after the shared folder is not
 * part of the connection; projects choose folders inside it.
 */
export function parseNetworkShareAddress(input: string): {
  host: string;
  port: number | null;
  share: string;
} {
  const trimmed = input.trim();
  // Only the URL form percent-encodes; in `\\server\share` a `%` is literal.
  const url = /^smb:\/\//i.test(trimmed);
  let rest: string;
  if (url) rest = trimmed.slice(6);
  else if (trimmed.startsWith('\\\\')) rest = trimmed.slice(2).replaceAll('\\', '/');
  else rest = trimmed.replace(/^\/\//, '');
  const [authority, rawShare] = rest.split('/');
  if (!authority || !rawShare) throw new InvalidNetworkShareAddressError();
  if (authority.includes('@')) throw new InvalidNetworkShareAddressError();
  const match = /^([^:]+)(?::(\d{1,5}))?$/.exec(authority);
  const host = match?.[1]?.toLowerCase();
  const port = match?.[2] === undefined ? null : Number(match[2]);
  let share: string;
  try {
    share = url ? decodeURIComponent(rawShare) : rawShare;
  } catch {
    throw new InvalidNetworkShareAddressError();
  }
  if (
    !host ||
    !HOST.test(host) ||
    !SHARE.test(share) ||
    hasControlCharacter(share) ||
    (port !== null && (port < 1 || port > 65535))
  )
    throw new InvalidNetworkShareAddressError();
  return { host, port, share };
}

export function formatNetworkShareAddress(connection: {
  host: string;
  port: number | null;
  share: string;
}): string {
  // Encoded so the address reads back as the same share (`50%`, `Q%31`).
  return `smb://${connection.host}${connection.port === null ? '' : `:${connection.port}`}/${encodeURIComponent(connection.share)}`;
}

function connectionView(connection: NetworkShareConnectionRecord) {
  return {
    id: connection.id,
    label: connection.label,
    address: formatNetworkShareAddress(connection),
    username: connection.username,
    projectCount: connection.projectCount,
    createdAt: connection.createdAt.toISOString(),
  };
}

/**
 * A folder as the settings show it: the level of owners and administrators,
 * and each team member's own one. Members listed are the ones the viewer may
 * see: everyone for those who manage the project, otherwise only themselves.
 */
function networkShareFolderView(
  folder: ProjectNetworkShareFolderRecord,
  team: {
    members: readonly NetworkShareTeamMember[];
    levels: readonly NetworkShareMemberLevel[];
    levelOf: NetworkShareLevelOf;
  },
) {
  return {
    id: folder.id,
    connectionId: folder.connectionId,
    connectionLabel: folder.connectionLabel,
    path: folder.path,
    name: folder.name,
    accessMode: folder.accessMode,
    stale: folder.stale,
    /** What the viewer's own agents may do here. */
    viewerAccess: team.levelOf(folder),
    members: team.members.map((member) => ({
      userId: member.userId,
      displayName: member.displayName,
      accessMode:
        team.levels.find((level) => level.folderId === folder.id && level.userId === member.userId)
          ?.accessMode ?? ('none' as const),
    })),
  };
}

function addressable(parent: string, name: string): boolean {
  try {
    normalizeNetworkSharePath(parent ? `${parent}/${name}` : name);
    return !name.includes('"');
  } catch {
    return false;
  }
}

/** The reply for an adapter failure: a stable code and a message without NAS internals. */
export function sendNetworkShareError(reply: FastifyReply, error: unknown) {
  if (error instanceof NetworkShareError) {
    const status =
      error.code === 'not_found' || error.code === 'share_not_found'
        ? 404
        : error.code === 'conflict' ||
            error.code === 'already_exists' ||
            error.code === 'restore_failed' ||
            error.code === 'interrupted'
          ? 409
          : error.code === 'access_denied'
            ? 403
            : error.code === 'too_large'
              ? 413
              : error.code === 'not_a_file'
                ? 400
                : 502;
    return reply.code(status).send({ error: error.message, code: error.code });
  }
  if (error instanceof NetworkShareGrantBusyError)
    return reply.code(409).send({ error: error.message, code: 'grant_busy' });
  if (error instanceof NetworkShareTargetChangedError)
    return reply.code(409).send({ error: error.message, code: 'target_changed' });
  if (error instanceof NetworkShareMemberError)
    return reply.code(400).send({ error: error.message });
  if (
    error instanceof InvalidNetworkSharePathError ||
    error instanceof InvalidNetworkShareAddressError
  )
    return reply.code(400).send({ error: error.message });
  throw error;
}

type TestResult = { ok: true } | { ok: false; code: string; error: string };
const TEST_REUSE_MS = 5 * 60_000;

export interface NetworkShareRouteContext {
  store: Pick<EventStore, 'getProject' | 'networkShares'>;
  client: NetworkShareClient;
  /** Whether the secret store is sealed, so a share's password cannot be read. */
  isSealed?: () => boolean;
}

/** Runs `work` with a connection's decrypted target and erases the password afterwards. */
export async function withNetworkShareTarget<T>(
  ctx: { store: Pick<EventStore, 'networkShares'>; isSealed?: (() => boolean) | undefined },
  connectionId: string,
  work: (target: SmbTarget, targetRevision: string) => Promise<T>,
): Promise<T | undefined> {
  if (ctx.isSealed?.() === true) throw new SealedError();
  const credentials = await ctx.store.networkShares.credentials(connectionId);
  if (!credentials) return undefined;
  try {
    return await work(credentials, credentials.targetRevision);
  } finally {
    credentials.password.fill(0);
  }
}

/**
 * Settings › Connectors › Network shares and the folders projects may use.
 * Every route is for administrators except reading a project's folders, which
 * project readers may do (see paired-route-policy.ts).
 */
export function installNetworkShares(app: FastifyInstance, ctx: NetworkShareRouteContext): void {
  const shares = ctx.store.networkShares;
  // Every test is a real sign-in. Repeating it on each visit to the settings
  // could trip a NAS's lockout after a password change and cut off every agent,
  // so results are reused for a while unless a test is asked for explicitly.
  const tests = new Map<string, { at: number; result: TestResult }>();
  // Bumped after every saved change or disconnect. A test that loaded the
  // previous details may finish later; it must not cache a result for details
  // that no longer apply.
  const changes = new Map<string, number>();
  const changed = (connectionId: string) => {
    tests.delete(connectionId);
    changes.set(connectionId, (changes.get(connectionId) ?? 0) + 1);
  };

  app.get('/network-shares', async () => ({
    connections: (await shares.listConnections()).map(connectionView),
  }));

  app.post('/network-shares', async (request, reply) => {
    const body = createBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid network share' });
    try {
      const target = parseNetworkShareAddress(body.data.address);
      const secret = Buffer.from(body.data.password);
      try {
        await ctx.client.test({ ...target, username: body.data.username, password: secret });
      } finally {
        secret.fill(0);
      }
      const created = await shares.createConnection({
        label: body.data.label,
        ...target,
        username: body.data.username,
        password: body.data.password,
      });
      reply.code(201);
      const saved = await shares.getConnection(created);
      if (!saved) return reply.code(404).send({ error: 'network share not found' });
      return connectionView(saved);
    } catch (error) {
      return sendNetworkShareError(reply, error);
    }
  });

  app.patch('/network-shares/:connectionId', async (request, reply) => {
    const params = z.object({ connectionId: id }).strict().safeParse(request.params);
    const body = updateBody.safeParse(request.body);
    if (!params.success || !body.success)
      return reply.code(400).send({ error: 'invalid network share' });
    const connectionId = params.data.connectionId;
    const existing = await shares.getConnection(connectionId);
    if (!existing) return reply.code(404).send({ error: 'network share not found' });
    try {
      const target =
        body.data.address === undefined ? undefined : parseNetworkShareAddress(body.data.address);
      // The stored password is only ever sent to the server and account it was
      // entered for; a new server or account needs it entered again. Trying it
      // with another account would also count as a failed sign-in on the NAS.
      const movesSavedPassword = (saved: {
        host: string;
        port: number | null;
        share: string;
        username: string;
      }) =>
        body.data.password === undefined &&
        ((target !== undefined &&
          (target.host !== saved.host.toLowerCase() ||
            target.port !== saved.port ||
            target.share.toLowerCase() !== saved.share.toLowerCase())) ||
          (body.data.username !== undefined &&
            body.data.username.toLowerCase() !== saved.username.toLowerCase()));
      const passwordRequired = () =>
        reply.code(400).send({
          error: 'Enter the password again for a new address or account.',
          code: 'password_required',
        });
      if (movesSavedPassword(existing)) return passwordRequired();
      const reaches =
        target !== undefined ||
        body.data.username !== undefined ||
        body.data.password !== undefined;
      let tested: string | undefined;
      if (reaches) {
        // New sign-in details or a new target are only saved once they work.
        const outcome = await withNetworkShareTarget(
          ctx,
          connectionId,
          async (current, revision): Promise<string | typeof PASSWORD_REQUIRED> => {
            // Checked again on the loaded target: another change may have moved
            // the share since, and its password must not follow to this address.
            if (movesSavedPassword(current)) return PASSWORD_REQUIRED;
            const secret =
              body.data.password === undefined ? current.password : Buffer.from(body.data.password);
            try {
              await ctx.client.test({
                ...current,
                ...target,
                ...(body.data.username === undefined ? {} : { username: body.data.username }),
                password: secret,
              });
            } finally {
              if (secret !== current.password) secret.fill(0);
            }
            return revision;
          },
        );
        if (outcome === undefined)
          return reply.code(404).send({ error: 'network share not found' });
        if (outcome === PASSWORD_REQUIRED) return passwordRequired();
        tested = outcome;
      }
      await shares.updateConnection(connectionId, {
        // Save only onto the target the details were tested against.
        ...(tested === undefined ? {} : { expectedTargetRevision: tested }),
        ...(body.data.label === undefined ? {} : { label: body.data.label }),
        ...target,
        ...(body.data.username === undefined ? {} : { username: body.data.username }),
        ...(body.data.password === undefined ? {} : { password: body.data.password }),
      });
      changed(connectionId);
      const updated = await shares.getConnection(connectionId);
      if (!updated) return reply.code(404).send({ error: 'network share not found' });
      return connectionView(updated);
    } catch (error) {
      return sendNetworkShareError(reply, error);
    }
  });

  app.delete('/network-shares/:connectionId', async (request, reply) => {
    const params = z.object({ connectionId: id }).strict().safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'invalid network share' });
    if (!(await shares.deleteConnection(params.data.connectionId)))
      return reply.code(404).send({ error: 'network share not found' });
    changed(params.data.connectionId);
    return reply.code(204).send();
  });

  app.post('/network-shares/:connectionId/test', async (request, reply) => {
    const params = z.object({ connectionId: id }).strict().safeParse(request.params);
    const query = z
      .object({ fresh: z.enum(['1']).optional() })
      .strict()
      .safeParse(request.query ?? {});
    if (!params.success || !query.success)
      return reply.code(400).send({ error: 'invalid network share' });
    const connectionId = params.data.connectionId;
    const cached = tests.get(connectionId);
    if (query.data.fresh === undefined && cached && Date.now() - cached.at < TEST_REUSE_MS)
      return cached.result;
    const before = changes.get(connectionId) ?? 0;
    let result: TestResult;
    try {
      const tested = await withNetworkShareTarget(ctx, connectionId, async (target) => {
        await ctx.client.test(target);
        return true;
      });
      if (!tested) return reply.code(404).send({ error: 'network share not found' });
      result = { ok: true };
    } catch (error) {
      if (!(error instanceof NetworkShareError)) throw error;
      result = { ok: false, code: error.code, error: error.message };
    }
    if ((changes.get(connectionId) ?? 0) === before)
      tests.set(connectionId, { at: Date.now(), result });
    return result;
  });

  // The folder picker: folders only, browsed on the server with the share's account.
  app.get('/network-shares/:connectionId/folders', async (request, reply) => {
    const params = z.object({ connectionId: id }).strict().safeParse(request.params);
    const query = browseQuery.safeParse(request.query ?? {});
    if (!params.success || !query.success)
      return reply.code(400).send({ error: 'invalid folder request' });
    try {
      const path = normalizeNetworkSharePath(query.data.path ?? '');
      const entries = await withNetworkShareTarget(ctx, params.data.connectionId, (target) =>
        ctx.client.list(target, path),
      );
      if (!entries) return reply.code(404).send({ error: 'network share not found' });
      return {
        path,
        folders: entries
          // Only folders Verity can address; others would fail once chosen.
          .filter((entry) => entry.kind === 'folder' && addressable(path, entry.name))
          .map((entry) => ({
            name: entry.name,
            path: path ? `${path}/${entry.name}` : entry.name,
          })),
      };
    } catch (error) {
      return sendNetworkShareError(reply, error);
    }
  });

  const projectParams = z.object({ id }).strict();
  const folderParams = z.object({ id, folderId: id }).strict();
  /** The team the viewer may see in folder settings; without accounts, everyone. */
  const teamFor = async (projectId: string, viewer: string | undefined) => {
    const [members, levels, levelOf] = await Promise.all([
      shares.members.teamMembers(projectId),
      shares.members.levels(projectId),
      networkShareLevels(
        ctx.store,
        projectId,
        viewer === undefined ? { kind: 'operator' } : { kind: 'user', userId: viewer },
      ),
    ]);
    if (viewer === undefined || (await shares.members.role(projectId, viewer)) === 'owner')
      return { members, levels, levelOf };
    return {
      members: members.filter((member) => member.userId === viewer),
      levels: levels.filter((level) => level.userId === viewer),
      levelOf,
    };
  };

  app.get('/projects/:id/network-shares/folders', async (request, reply) => {
    const params = projectParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'invalid project id' });
    if (!(await ctx.store.getProject(params.data.id)))
      return reply.code(404).send({ error: 'project not found' });
    const team = await teamFor(params.data.id, request.localUserId ?? undefined);
    return {
      folders: (await shares.projectFolders(params.data.id)).map((folder) =>
        networkShareFolderView(folder, team),
      ),
      // Who can be given a level, also for a folder not added yet.
      members: team.members,
    };
  });

  app.post('/projects/:id/network-shares/folders', async (request, reply) => {
    const params = projectParams.safeParse(request.params);
    const body = grantBody.safeParse(request.body);
    if (!params.success || !body.success)
      return reply.code(400).send({ error: 'invalid folder access' });
    if (!(await ctx.store.getProject(params.data.id)))
      return reply.code(404).send({ error: 'project not found' });
    try {
      const path = normalizeNetworkSharePath(body.data.path);
      const connection = await shares.getConnection(body.data.connectionId);
      if (!connection) return reply.code(404).send({ error: 'network share not found' });
      const folderId = await withNetworkShareTarget(
        ctx,
        body.data.connectionId,
        (target, targetRevision) =>
          shares.grantFolder(
            {
              projectId: params.data.id,
              connectionId: body.data.connectionId,
              path,
              name: path.split('/').at(-1) || connection.share,
              accessMode: body.data.accessMode,
              memberAccess: body.data.members,
              targetRevision,
            },
            async () => {
              // Runs under the grant lock; a slow NAS must not hold it for long.
              let timer: NodeJS.Timeout | undefined;
              try {
                await Promise.race([
                  ctx.client.list(target, path),
                  new Promise<never>((_resolve, reject) => {
                    timer = setTimeout(
                      () => reject(new NetworkShareError('unreachable')),
                      GRANT_VERIFY_TIMEOUT_MS,
                    );
                  }),
                ]);
              } finally {
                clearTimeout(timer);
              }
            },
          ),
      );
      if (!folderId) return reply.code(404).send({ error: 'network share not found' });
      // Gone again if the folder or share was removed right after the grant.
      const granted = await shares.projectFolder(params.data.id, folderId);
      if (!granted) return reply.code(404).send({ error: 'folder not found' });
      reply.code(201);
      return networkShareFolderView(
        granted,
        await teamFor(params.data.id, request.localUserId ?? undefined),
      );
    } catch (error) {
      return sendNetworkShareError(reply, error);
    }
  });

  app.patch('/projects/:id/network-shares/folders/:folderId', async (request, reply) => {
    const params = folderParams.safeParse(request.params);
    const body = accessBody.safeParse(request.body);
    if (!params.success || !body.success)
      return reply.code(400).send({ error: 'invalid folder access' });
    const { id: projectId, folderId } = params.data;
    try {
      // Members first: they are the part that can be refused, and a refused
      // change must leave the owners' level as it was.
      if (
        body.data.members !== undefined &&
        !(await shares.members.setLevels(projectId, folderId, body.data.members))
      )
        return reply.code(404).send({ error: 'folder not found' });
      if (
        body.data.accessMode !== undefined &&
        !(await shares.setFolderAccess(projectId, folderId, body.data.accessMode))
      )
        return reply.code(404).send({ error: 'folder not found' });
    } catch (error) {
      return sendNetworkShareError(reply, error);
    }
    const changed = await shares.projectFolder(projectId, folderId);
    if (!changed) return reply.code(404).send({ error: 'folder not found' });
    return networkShareFolderView(
      changed,
      await teamFor(projectId, request.localUserId ?? undefined),
    );
  });

  app.delete('/projects/:id/network-shares/folders/:folderId', async (request, reply) => {
    const params = folderParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: 'invalid folder' });
    if (!(await shares.removeFolder(params.data.id, params.data.folderId)))
      return reply.code(404).send({ error: 'folder not found' });
    return reply.code(204).send();
  });
}
