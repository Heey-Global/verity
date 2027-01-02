import { createHash } from 'node:crypto';
import { PAGE_POLICY } from '@verity/preview-tunnel';
import type { EventStore } from '@verity/store';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { createMcpAppDocumentTickets } from './mcp-apps-tickets.js';
import { MAX_PAGE_BYTES } from './preview-tool.js';
import { readWorktreeFile } from './worktree-file.js';

export const PREVIEW_DOCUMENT_PATH = '/preview-document';

const sessionParams = z.object({ id: z.string().min(1) });
const previewParams = sessionParams.extend({ previewId: z.string().uuid() });

/** The policy comes before all of the page; one the page brings can only restrict it. */
export function pageDocument(html: string): string {
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}"><meta name="referrer" content="no-referrer">${html}`;
}

export interface PreviewRouteDeps {
  eventStore: Pick<EventStore, 'getSession' | 'sessionPreviews'>;
  /** Whether the requester still has the access they had when the ticket was issued. */
  captureAccess(request: FastifyRequest): () => Promise<boolean>;
}

/** What a session's agent showed, and the pages among it (docs/PREVIEWS.md). */
export function registerPreviewRoutes(app: FastifyInstance, deps: PreviewRouteDeps): void {
  const tickets = createMcpAppDocumentTickets();
  app.addHook('onClose', (_instance, done) => {
    tickets.clear();
    done();
  });

  const loadPage = async (sessionId: string, previewId: string): Promise<string | undefined> => {
    const [session, preview] = await Promise.all([
      deps.eventStore.getSession(sessionId),
      deps.eventStore.sessionPreviews.get(sessionId, previewId),
    ]);
    if (!session?.worktree || preview?.kind !== 'page' || preview.path === null) return undefined;
    const bytes = await readWorktreeFile(session.worktree, preview.path, {
      label: 'page',
      maxBytes: MAX_PAGE_BYTES,
      tooLarge: 'page is too large',
    }).catch(() => undefined);
    return bytes && pageDocument(bytes.toString('utf8'));
  };

  app.get('/sessions/:id/previews', async (request, reply) => {
    const { id: sessionId } = sessionParams.parse(request.params);
    if (!(await deps.eventStore.getSession(sessionId)))
      return reply.code(404).send({ error: 'session not found' });
    const previews = await deps.eventStore.sessionPreviews.list(sessionId);
    return {
      previews: previews
        .filter((preview) => preview.kind !== 'helper')
        .map(({ id, name, kind, path, serverId, startPage, updatedAt }) => ({
          id,
          name,
          kind,
          path,
          serverId,
          startPage,
          updatedAt: updatedAt.toISOString(),
        })),
    };
  });

  app.get('/sessions/:id/previews/:previewId/document', async (request, reply) => {
    const { id, previewId } = previewParams.parse(request.params);
    reply.header('Cache-Control', 'no-store');
    const document = await loadPage(id, previewId);
    if (document === undefined) return reply.code(404).send({ error: 'page unavailable' });
    return { document, revision: createHash('sha256').update(document).digest('hex') };
  });

  // A browser frame cannot send the login, and a `srcdoc` frame would inherit the web
  // app's policy, which refuses the page's own script. So it loads a single-use address.
  app.post('/sessions/:id/previews/:previewId/document', async (request, reply) => {
    const { id, previewId } = previewParams.parse(request.params);
    reply.header('Cache-Control', 'no-store');
    if ((await deps.eventStore.sessionPreviews.get(id, previewId))?.kind !== 'page')
      return reply.code(404).send({ error: 'page unavailable' });
    const ticket = tickets.mint({
      sessionId: id,
      appId: previewId,
      userId: request.localUserId ?? undefined,
      authorized: deps.captureAccess(request),
    });
    return { path: `${PREVIEW_DOCUMENT_PATH}?ticket=${ticket}` };
  });

  // Authenticates only the single-use ticket above, which grants nothing else.
  app.get('/preview-document', { exposeHeadRoute: false }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('X-Content-Type-Options', 'nosniff');
    const query = z
      .object({ ticket: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })
      .safeParse(request.query);
    const access = query.success ? tickets.consume(query.data.ticket) : undefined;
    const document =
      access && (await access.authorized())
        ? await loadPage(access.sessionId, access.appId)
        : undefined;
    if (document === undefined) return reply.code(404).send({ error: 'page unavailable' });
    // The response sandbox also isolates a direct top-level navigation.
    reply.header(
      'Content-Security-Policy',
      `${PAGE_POLICY}; sandbox allow-scripts; frame-ancestors 'self'`,
    );
    return reply.type('text/html; charset=utf-8').send(document);
  });
}
