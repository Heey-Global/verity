import './fastify-augmentation.js';
import { viewerId } from './view-state-routes.js';
import { googleDriveRequestSchema } from './google-drive-request.js';
import { chmod } from 'node:fs/promises';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';

import {
  GoogleDriveError,
  createDriveFile,
  getDriveFileSnapshot,
  mutateDriveFile,
  downloadDriveFile,
  exportDriveFile,
  getDriveFile,
  listDriveFiles,
  planDriveImport,
  referenceDocFileName,
  type DriveFile,
} from './google-drive.js';
import { ensureProjectKnowledge, KNOWLEDGE_DOCUMENTS_DIR } from './knowledge-folder.js';
import { extractKnowledgeFile } from './knowledge-file-ingest.js';
import { writeReferenceDocFile } from './reference-docs.js';

const params = z.object({ id: z.string().min(1), folderId: z.string().min(1) });
const fileParams = params.extend({ fileId: z.string().min(1) });
const listQuery = z.object({
  parentId: z.string().min(1).optional(),
  pageToken: z.string().min(1).optional(),
});
const createBody = z.object({
  parentId: z.string().min(1).optional(),
  name: z.string().trim().min(1).max(255),
  kind: z.enum(['folder', 'docs', 'sheets', 'slides']),
});
const updateBody = z
  .object({
    name: z.string().trim().min(1).max(255).optional(),
    parentId: z.string().min(1).optional(),
    expectedVersion: z.string().min(1).max(1024),
    confirmed: z.literal(true),
  })
  .refine((body) => body.name !== undefined || body.parentId !== undefined);
const uploadQuery = z.object({
  parentId: z.string().min(1).optional(),
  name: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(255),
});

interface ProjectGoogleDriveFolder {
  revision?: string;
  linkId?: string;
  accountId?: string;
  projectId: string;
  folderId: string;
  name: string;
  accessMode?: 'read-only' | 'read-write';
}

export interface ProjectGoogleDriveRouteDeps {
  /** A folder linked with an account of `userId`; another person's link is absent. */
  getLinkedFolder(
    projectId: string,
    folderId: string,
    userId: string | undefined,
  ): Promise<ProjectGoogleDriveFolder | undefined>;
  googleAccessToken(accountId?: string): Promise<string | undefined>;
  googleAccountIdentity?(accountId?: string): Promise<string | undefined>;
  dataRoot?: string;
  /** Tells the Wiki that a source arrived; best effort, never fails the import. */
  noteSource?(projectId: string, path: string, title: string): Promise<void>;
}

export class GoogleDriveFolderAuthorityError extends Error {}

/** Prove that a file is the linked root or has it in its current parent chain. */
export async function assertDriveFileInLinkedFolder(
  accessToken: string,
  linkedFolderId: string,
  fileId: string,
  seen = new Set<string>(),
  getFile: (accessToken: string, fileId: string) => Promise<DriveFile> = getDriveFile,
): Promise<DriveFile> {
  if (seen.size >= 100)
    throw new GoogleDriveFolderAuthorityError('Google Drive ancestry is too deep');
  if (seen.has(fileId)) throw new GoogleDriveFolderAuthorityError('cyclic Google Drive ancestry');
  seen.add(fileId);
  const file = await getFile(accessToken, fileId);
  if (file.id === linkedFolderId) return file;
  for (const parentId of file.parents ?? []) {
    try {
      await assertDriveFileInLinkedFolder(accessToken, linkedFolderId, parentId, seen, getFile);
      return file;
    } catch (error) {
      if (!(error instanceof GoogleDriveFolderAuthorityError)) throw error;
    }
  }
  throw new GoogleDriveFolderAuthorityError('Google Drive file is outside the linked folder');
}

async function bytesFromRequest(request: FastifyRequest, maxBytes = 50_000_000): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  const body = request.body;
  if (Buffer.isBuffer(body)) return body;
  if (typeof body === 'string') return Buffer.from(body);
  if (body === undefined || body === null || !(Symbol.asyncIterator in Object(body))) {
    throw new GoogleDriveError('upload body is unavailable', 'malformed');
  }
  for await (const chunk of body as AsyncIterable<Buffer | Uint8Array | string>) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) throw new GoogleDriveError('Google Drive file is too large', 'too_large');
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

const NATIVE_MIME = {
  folder: 'application/vnd.google-apps.folder',
  docs: 'application/vnd.google-apps.document',
  sheets: 'application/vnd.google-apps.spreadsheet',
  slides: 'application/vnd.google-apps.presentation',
} as const;

/** Project-scoped Drive explorer and mutations. Every target is ancestry-checked. */
export function registerProjectGoogleDriveRoutes(
  app: FastifyInstance,
  deps: ProjectGoogleDriveRouteDeps,
): void {
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof GoogleDriveFolderAuthorityError) {
      return reply.code(403).send({ error: error.message });
    }
    if (error instanceof GoogleDriveError && error.reason === 'conflict')
      return reply.code(409).send({ error: error.message });
    return reply.send(error);
  });

  // Browsing a project folder uses the requesting person's own link and account,
  // never the credentials of whoever else linked the same folder.
  const context = async (projectId: string, folderId: string, userId: string | undefined) => {
    const folder = await deps.getLinkedFolder(projectId, folderId, userId);
    if (!folder) return undefined;
    const account = await deps.googleAccountIdentity?.(folder.accountId);
    const accessToken = await deps.googleAccessToken(folder.accountId);
    return accessToken ? { folder, accessToken, account, userId } : undefined;
  };

  const recheckWrite = async (value: NonNullable<Awaited<ReturnType<typeof context>>>) => {
    const current = await context(
      value.folder.projectId,
      value.folder.linkId ?? value.folder.folderId,
      value.userId,
    );
    if (
      !current ||
      current.folder.accessMode === 'read-only' ||
      current.account !== value.account ||
      current.folder.revision !== value.folder.revision ||
      current.folder.accountId !== value.folder.accountId ||
      current.folder.folderId !== value.folder.folderId
    )
      throw new GoogleDriveFolderAuthorityError(
        'Google Drive access changed during this operation',
      );
  };

  app.get('/projects/:id/google-drive/folders/:folderId/files', async (request, reply) => {
    const { id, folderId } = params.parse(request.params);
    const query = listQuery.parse(request.query);
    const value = await context(id, folderId, viewerId(request));
    if (!value) return reply.code(404).send({ error: 'linked Google Drive folder not found' });
    const parentId = query.parentId ?? value.folder.folderId;
    try {
      await assertDriveFileInLinkedFolder(value.accessToken, value.folder.folderId, parentId);
      return listDriveFiles({
        accessToken: value.accessToken,
        parentId,
        pageToken: query.pageToken,
      });
    } catch (error) {
      if (error instanceof GoogleDriveFolderAuthorityError)
        return reply.code(403).send({ error: error.message });
      throw error;
    }
  });

  app.get('/projects/:id/google-drive/folders/:folderId/files/:fileId', async (request, reply) => {
    const { id, folderId, fileId } = fileParams.parse(request.params);
    const value = await context(id, folderId, viewerId(request));
    if (!value) return reply.code(404).send({ error: 'linked Google Drive folder not found' });
    return {
      file: await assertDriveFileInLinkedFolder(
        value.accessToken,
        value.folder.folderId,
        fileId,
        new Set(),
        getDriveFileSnapshot,
      ),
    };
  });

  app.post('/projects/:id/google-drive/folders/:folderId/files/create', async (request, reply) => {
    const { id, folderId } = params.parse(request.params);
    const body = createBody.parse(request.body);
    const value = await context(id, folderId, viewerId(request));
    if (!value) return reply.code(404).send({ error: 'linked Google Drive folder not found' });
    if (value.folder.accessMode === 'read-only')
      return reply.code(403).send({ error: 'Google Drive folder is read-only' });
    const parentId = body.parentId ?? value.folder.folderId;
    await assertDriveFileInLinkedFolder(value.accessToken, value.folder.folderId, parentId);
    await recheckWrite(value);
    return {
      file: await createDriveFile(value.accessToken, {
        name: body.name,
        mimeType: NATIVE_MIME[body.kind],
        parentId,
      }),
    };
  });

  app.post('/projects/:id/google-drive/folders/:folderId/files/upload', async (request, reply) => {
    const { id, folderId } = params.parse(request.params);
    const query = uploadQuery.parse(request.query);
    const value = await context(id, folderId, viewerId(request));
    if (!value) return reply.code(404).send({ error: 'linked Google Drive folder not found' });
    if (value.folder.accessMode === 'read-only')
      return reply.code(403).send({ error: 'Google Drive folder is read-only' });
    const parentId = query.parentId ?? value.folder.folderId;
    await assertDriveFileInLinkedFolder(value.accessToken, value.folder.folderId, parentId);
    if (query.mimeType.startsWith('application/vnd.google-apps.'))
      return reply
        .code(415)
        .send({ error: 'Upload creates regular files; use Workspace tools for native contents' });
    const bytes = await bytesFromRequest(request);
    await recheckWrite(value);
    return {
      file: await createDriveFile(value.accessToken, {
        name: query.name,
        mimeType: query.mimeType,
        parentId,
        bytes,
      }),
    };
  });

  app.patch(
    '/projects/:id/google-drive/folders/:folderId/files/:fileId',
    async (request, reply) => {
      const { id, folderId, fileId } = fileParams.parse(request.params);
      const body = updateBody.parse(request.body);
      const value = await context(id, folderId, viewerId(request));
      if (!value) return reply.code(404).send({ error: 'linked Google Drive folder not found' });
      if (value.folder.accessMode === 'read-only')
        return reply.code(403).send({ error: 'Google Drive folder is read-only' });
      const file = await assertDriveFileInLinkedFolder(
        value.accessToken,
        value.folder.folderId,
        fileId,
      );
      if (file.id === value.folder.folderId)
        return reply.code(403).send({ error: 'the linked folder cannot be changed here' });
      if (body.parentId) {
        const destination = await assertDriveFileInLinkedFolder(
          value.accessToken,
          value.folder.folderId,
          body.parentId,
        );
        if (destination.mimeType !== NATIVE_MIME.folder)
          return reply.code(415).send({ error: 'Destination must be a folder' });
        try {
          await assertDriveFileInLinkedFolder(value.accessToken, fileId, body.parentId);
          return reply
            .code(409)
            .send({ error: 'A folder cannot be moved into itself or its descendants' });
        } catch (error) {
          if (!(error instanceof GoogleDriveFolderAuthorityError)) throw error;
        }
      }
      await recheckWrite(value);
      return {
        file: await mutateDriveFile(value.accessToken, fileId, {
          expectedVersion: body.expectedVersion,
          ...(body.name ? { name: body.name } : {}),
          ...(body.parentId && body.parentId !== file.parents?.[0]
            ? {
                addParentId: body.parentId,
                ...(file.parents?.[0] ? { removeParentId: file.parents.join(',') } : {}),
              }
            : {}),
        }),
      };
    },
  );

  app.put(
    '/projects/:id/google-drive/folders/:folderId/files/:fileId/content',
    // JSON escaping can require six wire bytes per accepted content byte.
    { bodyLimit: 60_010_000 },
    async (request, reply) => {
      const { id, folderId, fileId } = fileParams.parse(request.params);
      const body = z
        .object({
          content: z.string().max(10_000_000),
          encoding: z.enum(['utf8', 'base64']).default('utf8'),
          expectedVersion: z.string().min(1).max(1024),
          confirmed: z.literal(true),
        })
        .parse(request.body);
      const value = await context(id, folderId, viewerId(request));
      if (!value) return reply.code(404).send({ error: 'linked Google Drive folder not found' });
      if (value.folder.accessMode === 'read-only')
        return reply.code(403).send({ error: 'Google Drive folder is read-only' });
      const file = await assertDriveFileInLinkedFolder(
        value.accessToken,
        value.folder.folderId,
        fileId,
        new Set(),
        getDriveFileSnapshot,
      );
      if (
        file.id === value.folder.folderId ||
        file.mimeType.startsWith('application/vnd.google-apps.')
      )
        return reply
          .code(415)
          .send({ error: 'Use Workspace tools to edit native document contents' });
      const operation = googleDriveRequestSchema.parse({
        action: 'overwrite',
        fileId,
        name: file.name,
        expectedVersion: body.expectedVersion,
        content: body.content,
        encoding: body.encoding,
      });
      if (operation.action !== 'overwrite') throw new Error('Invalid overwrite operation');
      await recheckWrite(value);
      return {
        file: await mutateDriveFile(value.accessToken, fileId, {
          expectedVersion: operation.expectedVersion,
          bytes: Buffer.from(operation.content, operation.encoding ?? 'utf8'),
          mimeType: file.mimeType,
        }),
      };
    },
  );

  app.delete(
    '/projects/:id/google-drive/folders/:folderId/files/:fileId',
    async (request, reply) => {
      const { id, folderId, fileId } = fileParams.parse(request.params);
      const value = await context(id, folderId, viewerId(request));
      if (!value) return reply.code(404).send({ error: 'linked Google Drive folder not found' });
      if (value.folder.accessMode === 'read-only')
        return reply.code(403).send({ error: 'Google Drive folder is read-only' });
      const file = await assertDriveFileInLinkedFolder(
        value.accessToken,
        value.folder.folderId,
        fileId,
      );
      if (file.id === value.folder.folderId)
        return reply.code(403).send({ error: 'the linked folder cannot be deleted here' });
      const body = z
        .object({ expectedVersion: z.string().min(1).max(1024), confirmed: z.literal(true) })
        .parse(request.body);
      await recheckWrite(value);
      await mutateDriveFile(value.accessToken, fileId, {
        expectedVersion: body.expectedVersion,
        trashed: true,
      });
      return reply.code(204).send();
    },
  );

  app.get(
    '/projects/:id/google-drive/folders/:folderId/files/:fileId/download',
    async (request, reply) => {
      const { id, folderId, fileId } = fileParams.parse(request.params);
      const value = await context(id, folderId, viewerId(request));
      if (!value) return reply.code(404).send({ error: 'linked Google Drive folder not found' });
      const file = await assertDriveFileInLinkedFolder(
        value.accessToken,
        value.folder.folderId,
        fileId,
      );
      const plan = planDriveImport(file.mimeType, file.name);
      const bytes =
        plan.kind === 'export' && plan.exportMimeType
          ? await exportDriveFile(value.accessToken, fileId, plan.exportMimeType)
          : await downloadDriveFile(value.accessToken, fileId);
      reply.header('content-type', plan.exportMimeType ?? file.mimeType);
      return reply.send(Buffer.from(bytes));
    },
  );

  app.post(
    '/projects/:id/google-drive/folders/:folderId/files/:fileId/import',
    async (request, reply) => {
      const { id, folderId, fileId } = fileParams.parse(request.params);
      if (!deps.dataRoot)
        return reply.code(503).send({ error: 'Knowledge storage is unavailable' });
      const value = await context(id, folderId, viewerId(request));
      if (!value) return reply.code(404).send({ error: 'linked Google Drive folder not found' });
      const file = await assertDriveFileInLinkedFolder(
        value.accessToken,
        value.folder.folderId,
        fileId,
      );
      const plan = planDriveImport(file.mimeType, file.name);
      const bytes =
        plan.kind === 'export' && plan.exportMimeType
          ? await exportDriveFile(value.accessToken, fileId, plan.exportMimeType)
          : await downloadDriveFile(value.accessToken, fileId);
      const fileName = referenceDocFileName(file.name, plan.extension, fileId);
      const root = await ensureProjectKnowledge(deps.dataRoot, id);
      const importsDir = `${root}/${KNOWLEDGE_DOCUMENTS_DIR}`;
      await writeReferenceDocFile(importsDir, fileName, bytes);
      await chmod(`${importsDir}/${fileName}`, 0o644);
      await extractKnowledgeFile(root, `${KNOWLEDGE_DOCUMENTS_DIR}/${fileName}`);
      await deps.noteSource?.(id, `${KNOWLEDGE_DOCUMENTS_DIR}/${fileName}`, file.name);
      return { path: `${KNOWLEDGE_DOCUMENTS_DIR}/${fileName}`, fileName };
    },
  );
}
