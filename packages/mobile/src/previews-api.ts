import { z } from 'zod';
import { VerityApiError } from './api-error.js';

const sessionPreviewSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** `helper` serves another preview from behind and is never shown. */
  kind: z.enum(['page', 'folder', 'website', 'api', 'helper']),
  path: z.string().nullable(),
  serverId: z.string().nullable(),
  startPage: z.string().regex(/^\/(?![/\\])/u),
  updatedAt: z.string(),
});
/** What an agent reported as something to look at (docs/PREVIEWS.md). */
export type SessionPreview = z.infer<typeof sessionPreviewSchema>;

export function previewsClient(
  request: (path: string, init: RequestInit) => Promise<Response>,
  baseUrl: () => string,
) {
  const path = (sessionId: string) => `/sessions/${encodeURIComponent(sessionId)}/previews`;
  const document = (sessionId: string, previewId: string) =>
    `${path(sessionId)}/${encodeURIComponent(previewId)}/document`;
  return {
    /** Null from a Server whose agents cannot report previews yet. */
    async listSessionPreviews(
      this: void,
      sessionId: string,
      signal?: AbortSignal,
    ): Promise<SessionPreview[] | null> {
      let response: Response;
      try {
        response = await request(path(sessionId), { method: 'GET', ...(signal ? { signal } : {}) });
      } catch (error) {
        if (
          error instanceof VerityApiError &&
          error.status === 404 &&
          error.message !== 'session not found'
        )
          return null;
        throw error;
      }
      return z.object({ previews: z.array(sessionPreviewSchema) }).parse(await response.json())
        .previews;
    },
    async getPreviewPage(this: void, sessionId: string, previewId: string): Promise<string> {
      const response = await request(document(sessionId, previewId), { method: 'GET' });
      return z.object({ document: z.string() }).parse(await response.json()).document;
    },
    /** A single-use address for a browser frame, which cannot send the login. */
    async createPreviewPageUrl(this: void, sessionId: string, previewId: string): Promise<string> {
      const response = await request(document(sessionId, previewId), { method: 'POST' });
      const { path: ticket } = z
        .object({ path: z.string().regex(/^\/preview-document\?ticket=[A-Za-z0-9_-]{43}$/) })
        .parse(await response.json());
      return `${baseUrl()}${ticket}`;
    },
  };
}
