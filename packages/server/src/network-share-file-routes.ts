// The files of a project's network share folders, for the people working in
// the project: the session explorer's Network shares tab. Each call acts for
// the signed-in person with their own level in the folder, through the same
// checks the agent tool runs (network-share-operations.ts).
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { EventStore } from '@verity/store';
import { z } from 'zod';

import { networkShareLevels } from './network-share-access.js';
import {
  createNetworkShareOperations,
  NetworkShareRefusal,
  networkShareRelativeTo,
  type NetworkShareItemRequest,
  type ResolvedNetworkShareItem,
} from './network-share-operations.js';
import { sendNetworkShareError } from './network-share-routes.js';
import {
  NETWORK_SHARE_MAX_FILE_BYTES,
  NetworkShareError,
  type NetworkShareClient,
} from './network-share-smb.js';

/** Upload streams its bytes; the server's upload parser hands it the raw request. */
export const NETWORK_SHARE_UPLOAD_ROUTE = '/projects/:id/network-shares/folders/:folderId/files';

const params = z.object({ id: z.string().min(1).max(200), folderId: z.string().min(1).max(200) });
const path = z.string().max(1024);
const file = z.string().min(1).max(1024);
const kind = z.enum(['file', 'folder']);
const version = z.string().min(1).max(200);
const pathQuery = z.object({ path: path.optional() }).strict();
const fileQuery = z.object({ path: file }).strict();
const uploadQuery = z.object({ path: path.optional(), name: z.string().min(1).max(255) }).strict();
const saveBody = z
  .object({ path: file, content: z.string(), expectedVersion: version.nullable() })
  .strict();
const folderBody = z.object({ path: file }).strict();
const renameBody = z.object({ path: file, kind, newName: z.string().min(1).max(255) }).strict();
const moveBody = z
  .object({ path: file, kind, toFolderId: z.string().min(1).max(200).optional(), toPath: file })
  .strict();
const deleteBody = z.object({ path: file, kind, expectedVersion: version.optional() }).strict();

/** A text edit is sent as JSON; about three times the file limit covers escaping. */
const SAVE_BODY_LIMIT = 3 * NETWORK_SHARE_MAX_FILE_BYTES + 100_000;

type ChangeAction = 'create' | 'update' | 'create_folder' | 'rename' | 'move' | 'delete';

export interface NetworkShareFileRouteContext {
  store: Pick<EventStore, 'getProject' | 'networkShares'>;
  client: NetworkShareClient;
  isSealed?: () => boolean;
  /** Whether the server has accounts; without them every call acts as the one operator. */
  accountsEnabled: () => boolean;
}

/** The reply for a refusal, in a person's terms rather than an agent's. */
function sendRefusal(reply: FastifyReply, refusal: NetworkShareRefusal) {
  switch (refusal.code) {
    case 'unavailable':
      return reply
        .code(404)
        .send({ error: 'This folder is not available to you.', code: 'unavailable' });
    case 'changed':
      return reply.code(409).send({
        error: 'Your access to this folder changed. Reload and try again.',
        code: 'changed',
      });
    case 'read_only':
      return reply.code(403).send({ error: 'You may only read this folder.', code: 'read_only' });
    case 'protected':
      return reply.code(409).send({ error: refusal.message, code: 'protected' });
    default:
      return reply.code(400).send({ error: refusal.message, code: refusal.code });
  }
}

function sendError(reply: FastifyReply, error: unknown) {
  if (error instanceof NetworkShareRefusal) return sendRefusal(reply, error);
  return sendNetworkShareError(reply, error);
}

/** Valid UTF-8 text, keeping a byte order mark so a save does not drop it. */
function text(content: Buffer): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content);
  } catch {
    return undefined;
  }
}

/** The request's bytes, refusing more than a network share file may hold. */
async function uploadedBytes(request: FastifyRequest): Promise<Buffer> {
  const body = request.body;
  const bounded = (bytes: Buffer) => {
    if (bytes.byteLength > NETWORK_SHARE_MAX_FILE_BYTES) throw new NetworkShareError('too_large');
    return bytes;
  };
  if (Buffer.isBuffer(body)) return bounded(body);
  if (typeof body === 'string') return bounded(Buffer.from(body));
  if (body === undefined || body === null || !(Symbol.asyncIterator in Object(body)))
    throw new NetworkShareRefusal('invalid', 'The upload has no content.');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body as AsyncIterable<Buffer | Uint8Array | string>) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.byteLength;
    if (size > NETWORK_SHARE_MAX_FILE_BYTES) throw new NetworkShareError('too_large');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

const fileName = (sharePath: string) => sharePath.split('/').at(-1) ?? 'file';

export function installNetworkShareFiles(
  app: FastifyInstance,
  ctx: NetworkShareFileRouteContext,
): void {
  const operations = createNetworkShareOperations(ctx);

  /**
   * The person's levels, read again for every check. Without accounts the one
   * operator holds the owners' level; with them, a call without a person has none.
   */
  const levelsFor = (projectId: string, request: FastifyRequest) => () =>
    networkShareLevels(
      ctx.store,
      projectId,
      request.localUserId
        ? { kind: 'user', userId: request.localUserId }
        : ctx.accountsEnabled()
          ? { kind: 'nobody' }
          : { kind: 'operator' },
    );

  /**
   * Resolves `item` in the route's folder for the signed-in person and hands
   * `work` what it needs; every refusal and share failure becomes a reply.
   */
  const handle = async (
    request: FastifyRequest,
    reply: FastifyReply,
    item: (folderId: string) => NetworkShareItemRequest | undefined,
    work: (call: {
      projectId: string;
      resolved: ResolvedNetworkShareItem;
      levels: () => ReturnType<typeof networkShareLevels>;
    }) => Promise<unknown>,
  ) => {
    const route = params.safeParse(request.params);
    if (!route.success) return reply.code(400).send({ error: 'invalid folder' });
    let addressed: NetworkShareItemRequest | undefined;
    try {
      addressed = item(route.data.folderId);
    } catch (error) {
      if (error instanceof z.ZodError) return reply.code(400).send({ error: 'invalid request' });
      throw error;
    }
    if (!addressed) return reply.code(400).send({ error: 'invalid request' });
    const levels = levelsFor(route.data.id, request);
    try {
      const resolved = await operations.resolve(route.data.id, levels, addressed);
      return await work({ projectId: route.data.id, resolved, levels });
    } catch (error) {
      return sendError(reply, error);
    }
  };

  /** Runs a change and logs it either way: a change cut short may still have altered the share. */
  const change = async <T>(
    request: FastifyRequest,
    projectId: string,
    resolved: ResolvedNetworkShareItem,
    action: ChangeAction,
    bytes: number,
    work: () => Promise<T>,
  ): Promise<T> => {
    const log = (failed: boolean) =>
      request.log.info(
        {
          projectId,
          ...(request.localUserId ? { userId: request.localUserId } : {}),
          folderId: resolved.folder.id,
          path: resolved.sharePath,
          ...(resolved.destination === undefined
            ? {}
            : {
                toFolderId: resolved.destination.folder.id,
                toPath: resolved.destination.sharePath,
              }),
          action,
          bytes,
          ...(failed ? { outcome: 'failed' } : {}),
        },
        'Person changed a network share',
      );
    try {
      const result = await work();
      log(false);
      return result;
    } catch (error) {
      // A refusal before the share was reached changed nothing.
      if (!(error instanceof NetworkShareRefusal)) log(true);
      throw error;
    }
  };

  app.get('/projects/:id/network-shares/folders/:folderId/entries', (request, reply) =>
    handle(
      request,
      reply,
      (folderId) => ({ action: 'list', folderId, path: pathQuery.parse(request.query).path }),
      async ({ resolved, levels }) => {
        const { folder, sharePath } = resolved;
        const entries = await operations.run(levels, 'read', folder, (target) =>
          ctx.client.list(target, sharePath),
        );
        const relative = networkShareRelativeTo(folder, sharePath);
        reply.header('cache-control', 'no-store');
        return {
          path: relative,
          entries: entries
            // Verity's own temporary files from an interrupted change.
            .filter((entry) => !entry.name.startsWith('.verity-'))
            .map((entry) => ({
              name: entry.name,
              kind: entry.kind,
              size: entry.size,
              path: relative ? `${relative}/${entry.name}` : entry.name,
            })),
        };
      },
    ),
  );

  app.get('/projects/:id/network-shares/folders/:folderId/content', (request, reply) =>
    handle(
      request,
      reply,
      (folderId) => ({ action: 'read', folderId, path: fileQuery.parse(request.query).path }),
      async ({ resolved, levels }) => {
        const { folder, sharePath } = resolved;
        const read = await operations.run(levels, 'read', folder, (target) =>
          ctx.client.read(target, sharePath),
        );
        const decoded = text(read.content);
        if (decoded === undefined)
          return reply.code(415).send({ error: 'This file is not text.', code: 'not_text' });
        reply.header('cache-control', 'no-store');
        return {
          path: networkShareRelativeTo(folder, sharePath),
          content: decoded,
          version: read.version,
          size: read.content.byteLength,
        };
      },
    ),
  );

  app.get('/projects/:id/network-shares/folders/:folderId/download', (request, reply) =>
    handle(
      request,
      reply,
      (folderId) => ({ action: 'read', folderId, path: fileQuery.parse(request.query).path }),
      async ({ resolved, levels }) => {
        const { folder, sharePath } = resolved;
        const read = await operations.run(levels, 'read', folder, (target) =>
          ctx.client.read(target, sharePath),
        );
        return reply
          .header('cache-control', 'no-store')
          .header('x-verity-version', read.version)
          .header(
            'content-disposition',
            `attachment; filename*=UTF-8''${encodeURIComponent(fileName(sharePath))}`,
          )
          .type('application/octet-stream')
          .send(read.content);
      },
    ),
  );

  // Edit text: replace a file read before, or create one with `expectedVersion: null`.
  app.put(
    '/projects/:id/network-shares/folders/:folderId/content',
    { bodyLimit: SAVE_BODY_LIMIT },
    (request, reply) => {
      const body = saveBody.safeParse(request.body);
      return handle(
        request,
        reply,
        (folderId) =>
          body.success
            ? body.data.expectedVersion === null
              ? { action: 'create', folderId, path: body.data.path }
              : {
                  action: 'update',
                  folderId,
                  path: body.data.path,
                  expectedVersion: body.data.expectedVersion,
                }
            : undefined,
        async ({ projectId, resolved, levels }) => {
          const { content, expectedVersion } = body.data!;
          const bytes = Buffer.from(content, 'utf8');
          if (bytes.byteLength > NETWORK_SHARE_MAX_FILE_BYTES)
            throw new NetworkShareError('too_large');
          const info = await change(
            request,
            projectId,
            resolved,
            expectedVersion === null ? 'create' : 'update',
            bytes.byteLength,
            () =>
              operations.run(levels, 'write', resolved.folder, (target) =>
                expectedVersion === null
                  ? ctx.client.create(target, resolved.sharePath, bytes)
                  : ctx.client.update(target, resolved.sharePath, bytes, expectedVersion),
              ),
          );
          return {
            path: networkShareRelativeTo(resolved.folder, resolved.sharePath),
            content,
            version: info.version,
            size: info.size,
          };
        },
      );
    },
  );

  // Upload files: a new file in a folder; an existing name is never replaced.
  app.post('/projects/:id/network-shares/folders/:folderId/files', (request, reply) =>
    handle(
      request,
      reply,
      (folderId) => {
        const query = uploadQuery.parse(request.query);
        if (query.name.includes('/') || query.name.includes('\\')) return undefined;
        return {
          action: 'create',
          folderId,
          path: query.path ? `${query.path}/${query.name}` : query.name,
        };
      },
      async ({ projectId, resolved, levels }) => {
        const bytes = await uploadedBytes(request);
        const info = await change(request, projectId, resolved, 'create', bytes.byteLength, () =>
          operations.run(levels, 'write', resolved.folder, (target) =>
            ctx.client.create(target, resolved.sharePath, bytes),
          ),
        );
        reply.code(201);
        return {
          path: networkShareRelativeTo(resolved.folder, resolved.sharePath),
          size: info.size,
          version: info.version,
        };
      },
    ),
  );

  app.post('/projects/:id/network-shares/folders/:folderId/directories', (request, reply) => {
    const body = folderBody.safeParse(request.body);
    return handle(
      request,
      reply,
      (folderId) =>
        body.success ? { action: 'create_folder', folderId, path: body.data.path } : undefined,
      async ({ projectId, resolved, levels }) => {
        await change(request, projectId, resolved, 'create_folder', 0, () =>
          operations.run(levels, 'write', resolved.folder, (target) =>
            ctx.client.createFolder(target, resolved.sharePath),
          ),
        );
        reply.code(201);
        return { path: networkShareRelativeTo(resolved.folder, resolved.sharePath) };
      },
    );
  });

  /** Rename and move: one rename on the share, never replacing what is there. */
  const relocate =
    (action: 'rename' | 'move') =>
    async ({
      projectId,
      resolved,
      levels,
      request,
      kind: itemKind,
    }: {
      projectId: string;
      resolved: ResolvedNetworkShareItem;
      levels: () => ReturnType<typeof networkShareLevels>;
      request: FastifyRequest;
      kind: 'file' | 'folder';
    }) => {
      const destination = resolved.destination!;
      await change(request, projectId, resolved, action, 0, () =>
        operations.run(
          levels,
          'write',
          resolved.folder,
          (target) =>
            ctx.client.rename(target, itemKind, resolved.sharePath, destination.sharePath),
          destination.folder === resolved.folder ? [] : [destination.folder],
        ),
      );
      return {
        folderId: destination.folder.id,
        path: networkShareRelativeTo(destination.folder, destination.sharePath),
      };
    };

  app.post('/projects/:id/network-shares/folders/:folderId/rename', (request, reply) => {
    const body = renameBody.safeParse(request.body);
    return handle(
      request,
      reply,
      (folderId) => (body.success ? { action: 'rename', folderId, ...body.data } : undefined),
      (call) => relocate('rename')({ ...call, request, kind: body.data!.kind }),
    );
  });

  app.post('/projects/:id/network-shares/folders/:folderId/move', (request, reply) => {
    const body = moveBody.safeParse(request.body);
    return handle(
      request,
      reply,
      (folderId) => (body.success ? { action: 'move', folderId, ...body.data } : undefined),
      (call) => relocate('move')({ ...call, request, kind: body.data!.kind }),
    );
  });

  // Delete removes a file as it is now, after the person confirmed it, or only
  // while it is `expectedVersion` when one is named; a folder only when it is
  // empty. A share has no trash to restore from.
  app.post('/projects/:id/network-shares/folders/:folderId/delete', (request, reply) => {
    const body = deleteBody.safeParse(request.body);
    return handle(
      request,
      reply,
      (folderId) =>
        body.success
          ? body.data.kind === 'folder' && body.data.expectedVersion !== undefined
            ? undefined
            : { action: 'delete', folderId, ...body.data }
          : undefined,
      async ({ projectId, resolved, levels }) => {
        const { kind: itemKind, expectedVersion } = body.data!;
        await change(request, projectId, resolved, 'delete', 0, () =>
          operations.run(levels, 'write', resolved.folder, async (target) => {
            if (itemKind === 'folder') return ctx.client.deleteFolder(target, resolved.sharePath);
            // Deleting from the list confirms the file as it is now.
            const version =
              expectedVersion ?? (await ctx.client.read(target, resolved.sharePath)).version;
            return ctx.client.deleteFile(target, resolved.sharePath, version);
          }),
        );
        return reply.code(204).send();
      },
    );
  });
}
