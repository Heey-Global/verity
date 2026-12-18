import type { FastifyInstance } from 'fastify';
import { createHash, randomUUID } from 'node:crypto';
import { type EventStore, KnowledgeError } from '@verity/store';
import { z } from 'zod';
import {
  ensureProjectKnowledge,
  KNOWLEDGE_DOCUMENTS_DIR,
  KNOWLEDGE_INSIGHTS_DIR,
} from './knowledge-folder.js';
import { ingestKnowledgeBytes } from './knowledge-file-ingest.js';
import { knowledgeRef, noteWikiOccasion } from './wiki-occasions.js';

const id = z.string().min(1).max(128);
const file = { filename: z.string().min(1).max(150), base64: z.string().min(4).max(13_981_016) };
function decode(value: string): Buffer {
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value)
    throw new KnowledgeError('invalid', 'File must use canonical base64 encoding');
  return bytes;
}

function truncateUtf8(value: string, maxBytes: number): string {
  let result = '';
  for (const character of value) {
    if (Buffer.byteLength(result) + Buffer.byteLength(character) > maxBytes) break;
    result += character;
  }
  return result;
}

/**
 * "Save to Knowledge" from a session: the message text and attachments become
 * files in the project's Knowledge folder. Inherits the paired-device gate.
 */
export function registerKnowledgeSourceRoutes(
  app: FastifyInstance,
  deps: {
    store?: Pick<EventStore, 'getSession' | 'wikiOccasions'>;
    dataRoot?: string | undefined;
  },
): void {
  void app.register((instance, _options, done) => {
    instance.setErrorHandler((error, _request, reply) => {
      if (error instanceof z.ZodError)
        return reply.code(400).send({ error: 'Invalid source request' });
      if (error instanceof KnowledgeError)
        return reply.code(error.statusCode).send({ error: error.message, code: error.code });
      throw error;
    });
    instance.post('/sessions/:id/knowledge-sources', { bodyLimit: 14_100_000 }, async (request) => {
      if (!deps.store) throw new KnowledgeError('not_found');
      const { id: sessionId } = z.object({ id }).parse(request.params);
      const body = z
        .object({
          messageId: id.optional(),
          text: z.string().trim().min(1).max(262_144).optional(),
          attachments: z
            .array(z.object({ filename: file.filename, base64: file.base64 }).strict())
            .max(10)
            .default([]),
        })
        .strict()
        .refine((value) => value.text !== undefined || value.attachments.length > 0)
        .parse(request.body);
      const session = await deps.store.getSession(sessionId);
      if (!session?.projectId)
        throw new KnowledgeError('forbidden', 'Project Knowledge requires a project session');
      if (!deps.dataRoot) throw new KnowledgeError('conflict', 'Knowledge storage is unavailable');
      // Validate the entire batch before creating the first file. A malformed
      // second attachment must not leave the preceding note behind.
      const decodedAttachments = body.attachments.map((attachment) => ({
        ...attachment,
        bytes: decode(attachment.base64),
      }));
      const root = await ensureProjectKnowledge(deps.dataRoot, session.projectId);
      const paths: string[] = [];
      if (body.text) {
        const stamp = new Date().toISOString().replace(/[:.]/gu, '-');
        const suffix = body.messageId
          ? `-${body.messageId.replace(/[^A-Za-z0-9_-]/gu, '').slice(0, 24)}`
          : `-${randomUUID()}`;
        const path = `${KNOWLEDGE_INSIGHTS_DIR}/${stamp}${suffix}.md`;
        paths.push(
          await ingestKnowledgeBytes(
            root,
            path,
            Buffer.from(
              `From session ${sessionId}${body.messageId ? `, message ${body.messageId}` : ''}.\n\n${body.text}\n`,
              'utf8',
            ),
          ),
        );
      }
      for (const attachment of decodedAttachments) {
        const { bytes } = attachment;
        const safeName = attachment.filename
          .normalize('NFC')
          .replace(/[^\p{L}\p{N}._ -]/gu, '_')
          .slice(0, 150);
        const extensionIndex = safeName.lastIndexOf('.');
        const rawStem = extensionIndex > 0 ? safeName.slice(0, extensionIndex) : safeName;
        const rawExtension = extensionIndex > 0 ? safeName.slice(extensionIndex) : '';
        const digest = createHash('sha256').update(bytes).digest('hex').slice(0, 8);
        const extension = truncateUtf8(rawExtension, 40);
        const stem = truncateUtf8(rawStem, 200 - Buffer.byteLength(extension)) || 'file';
        const path = await ingestKnowledgeBytes(
          root,
          `${KNOWLEDGE_DOCUMENTS_DIR}/${stem}-${digest}${extension}`,
          bytes,
        );
        paths.push(path);
        await noteWikiOccasion(
          deps.store,
          {
            projectId: session.projectId,
            kind: 'source',
            ref: knowledgeRef(path),
            title: attachment.filename,
          },
          request.log,
        );
      }
      return { paths };
    });
    done();
  });
}
