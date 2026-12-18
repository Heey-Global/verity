import { z } from 'zod';
import {
  wikiCatalogSchema,
  wikiProposalDecisionSchema,
  wikiProposalListSchema,
  wikiProposalSchema,
  type WikiCatalog,
  type WikiProposal,
  type WikiProposalDecision,
  type WikiProposalSummary,
} from '@verity/events';
import { VerityApiError } from './api-error.js';
import type { TransportRequestInit } from './request-init.js';
import {
  sessionDirectorySchema,
  sessionFileContentSchema,
  type SessionDirectory,
  type SessionFileContent,
} from './session-file-schemas.js';

/** Response of `GET /knowledge/shared/recent`: the latest pages, newest first. */
const recentSharedKnowledgeSchema = z.object({
  entries: z.array(
    z.object({
      path: z.string().min(1),
      title: z.string(),
      area: z.enum(['decisions', 'wiki', 'sources']),
      modifiedAt: z.string(),
      // Only a confirmed decision records where it came from.
      decision: z.object({ sessionId: z.string(), confirmedAt: z.string() }).optional(),
    }),
  ),
  /** More files than the server scans; newer pages may be missing from the list. */
  truncated: z.boolean().default(false),
});
export type RecentSharedKnowledgeList = z.infer<typeof recentSharedKnowledgeSchema>;
export type RecentSharedKnowledge = z.infer<typeof recentSharedKnowledgeSchema>['entries'][number];

const knowledgeFolderSchema = z.object({
  role: z.enum(['project', 'general', 'sources']).optional(),
  projectId: z.string().optional(),
  archived: z.boolean().optional(),
  id: z.string(),
  parentId: z.string().nullable(),
  name: z.string(),
});
export type KnowledgeFolder = z.infer<typeof knowledgeFolderSchema>;
const knowledgeDocumentSchema = z.object({
  stale: z.boolean().optional(),
  id: z.string(),
  folderId: z.string(),
  title: z.string(),
  currentRevisionId: z.string(),
  bodyMarkdown: z.string().optional(),
});
export type KnowledgeDocument = z.infer<typeof knowledgeDocumentSchema>;
const knowledgeRevisionSchema = z.object({
  id: z.string(),
  documentId: z.string(),
  title: z.string().optional(),
  bodyMarkdown: z.string(),
  authorIdentity: z.string(),
  projectId: z.string().nullable().optional(),
  sessionId: z.string().nullable().optional(),
  turnId: z.string().nullable().optional(),
  createdAt: z.union([z.string(), z.number()]),
});
export type KnowledgeRevision = z.infer<typeof knowledgeRevisionSchema>;
const knowledgeGrantSchema = z.object({
  fixed: z.enum(['project', 'general']).optional(),
  folderId: z.string(),
  mode: z.enum(['read', 'read_write']),
});
export type KnowledgeGrant = z.infer<typeof knowledgeGrantSchema>;
const knowledgeExportSchema = z.object({
  documents: z.array(z.object({ path: z.string(), bodyMarkdown: z.string() })),
});
export type KnowledgeExport = z.infer<typeof knowledgeExportSchema>;

const knowledgeMovePreviewSchema = z.object({
  policyToken: z.string(),
  affectedProjects: z.array(
    z.object({
      projectId: z.string(),
      lostRead: z.number(),
      gainedRead: z.number(),
      lostWrite: z.number(),
      gainedWrite: z.number(),
    }),
  ),
});
export type KnowledgeMovePreview = z.infer<typeof knowledgeMovePreviewSchema>;

const knowledgeSourceSchema = z.object({
  revisionId: z.string(),
  filename: z.string(),
  mediaType: z.string(),
  size: z.number(),
  sha256: z.string(),
  processingState: z.enum(['ready', 'unsupported', 'failed']),
  processingNote: z.string().nullable(),
  locators: z.array(z.object({ label: z.string(), text: z.string() })),
  previews: z.array(z.object({ label: z.string(), mediaType: z.string(), base64: z.string() })),
});
export type KnowledgeSource = z.infer<typeof knowledgeSourceSchema>;

const knowledgeSourceBundleSchema = z.object({
  version: z.literal(1),
  documents: z.array(
    z.object({
      path: z.string(),
      bodyMarkdown: z.string(),
      original: z
        .object({
          filename: z.string(),
          mediaType: z.string(),
          base64: z.string(),
          sha256: z.string(),
          processingState: z.enum(['ready', 'unsupported', 'failed']),
          processingNote: z.string().nullable(),
          locators: z.array(z.object({ label: z.string(), text: z.string() })),
          previews: z.array(
            z.object({ label: z.string(), mediaType: z.string(), base64: z.string() }),
          ),
        })
        .optional(),
    }),
  ),
});

/** Knowledge resources share the facade's authenticated request transport. */
const wikiMaintenanceStatusSchema = z.object({
  lastRunAt: z.string().nullable(),
  open: z.number().int().nonnegative(),
  waitingReason: z.string().nullable(),
  waitingSince: z.string().nullable(),
});
export type WikiMaintenanceStatus = z.infer<typeof wikiMaintenanceStatusSchema>;

const wikiConflictSchema = z.object({
  id: z.string(),
  path: z.string(),
  current: z.object({ content: z.string(), version: z.string() }).nullable(),
  proposed: z.string().nullable(),
  deletion: z.boolean(),
  binary: z.boolean(),
  sessionId: z.string().optional(),
  createdAt: z.string(),
});
export type WikiConflict = z.infer<typeof wikiConflictSchema>;

export class KnowledgeClient {
  constructor(
    private readonly request: (path: string, init: TransportRequestInit) => Promise<Response>,
    private readonly baseUrl: () => string,
  ) {}

  private async knowledgeRequest(path: string, method = 'GET', body?: unknown): Promise<unknown> {
    const response = await this.request(path, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    return response.json();
  }
  async exportKnowledgeSourceBundle(folderId: string) {
    return knowledgeSourceBundleSchema.parse(
      await this.knowledgeRequest(
        `/knowledge/source-bundle?folderId=${encodeURIComponent(folderId)}`,
      ),
    );
  }
  async importKnowledgeSourceBundle(folderId: string, bundle: unknown): Promise<void> {
    const parsed = knowledgeSourceBundleSchema.parse(bundle);
    await this.knowledgeRequest('/knowledge/source-bundle', 'POST', { folderId, ...parsed });
  }
  async uploadKnowledgeSource(input: {
    folderId: string;
    filename: string;
    base64: string;
  }): Promise<KnowledgeDocument> {
    return z
      .object({ document: knowledgeDocumentSchema })
      .parse(await this.knowledgeRequest('/knowledge/sources', 'POST', input)).document;
  }
  async saveSessionKnowledge(
    sessionId: string,
    input: {
      messageId?: string;
      text?: string;
      attachments?: { filename: string; base64: string }[];
    },
  ): Promise<string[]> {
    return z
      .object({ paths: z.array(z.string()) })
      .parse(
        await this.knowledgeRequest(
          `/sessions/${encodeURIComponent(sessionId)}/knowledge-sources`,
          'POST',
          input,
        ),
      ).paths;
  }
  async replaceKnowledgeSource(
    id: string,
    input: { expectedRevisionId: string; filename: string; base64: string },
  ): Promise<KnowledgeDocument> {
    return z
      .object({ document: knowledgeDocumentSchema })
      .parse(
        await this.knowledgeRequest(
          `/knowledge/documents/${encodeURIComponent(id)}/source`,
          'PUT',
          input,
        ),
      ).document;
  }
  async getKnowledgeSource(id: string, revisionId: string): Promise<KnowledgeSource | null> {
    return z
      .object({ source: knowledgeSourceSchema.nullable() })
      .parse(
        await this.knowledgeRequest(
          `/knowledge/documents/${encodeURIComponent(id)}/source?revisionId=${encodeURIComponent(revisionId)}`,
        ),
      ).source;
  }
  async downloadKnowledgeOriginal(id: string, revisionId: string): Promise<ArrayBuffer> {
    const response = await this.request(
      `/knowledge/documents/${encodeURIComponent(id)}/original?revisionId=${encodeURIComponent(revisionId)}`,
      { method: 'GET' },
    );
    return response.arrayBuffer();
  }
  async listKnowledgeFolders(): Promise<KnowledgeFolder[]> {
    return z
      .object({ folders: z.array(knowledgeFolderSchema) })
      .parse(await this.knowledgeRequest('/knowledge/folders')).folders;
  }
  async createKnowledgeFolder(input: {
    name: string;
    parentId: string | null;
  }): Promise<KnowledgeFolder> {
    return z
      .object({ folder: knowledgeFolderSchema })
      .parse(await this.knowledgeRequest('/knowledge/folders', 'POST', input)).folder;
  }
  async updateKnowledgeFolder(
    id: string,
    input: { name?: string; parentId?: string | null; expectedPolicyToken?: string },
  ): Promise<KnowledgeFolder> {
    return z
      .object({ folder: knowledgeFolderSchema })
      .parse(
        await this.knowledgeRequest(`/knowledge/folders/${encodeURIComponent(id)}`, 'PATCH', input),
      ).folder;
  }
  async previewKnowledgeFolderMove(
    id: string,
    parentId: string | null,
  ): Promise<KnowledgeMovePreview> {
    return knowledgeMovePreviewSchema.parse(
      await this.knowledgeRequest(
        `/knowledge/folders/${encodeURIComponent(id)}/move-preview`,
        'POST',
        { parentId },
      ),
    );
  }
  async previewKnowledgeDocumentMove(id: string, folderId: string): Promise<KnowledgeMovePreview> {
    return knowledgeMovePreviewSchema.parse(
      await this.knowledgeRequest(
        `/knowledge/documents/${encodeURIComponent(id)}/move-preview`,
        'POST',
        { folderId },
      ),
    );
  }
  async deleteKnowledgeFolder(id: string): Promise<void> {
    await this.knowledgeRequest(`/knowledge/folders/${encodeURIComponent(id)}`, 'DELETE');
  }
  async listKnowledgeDocuments(
    folderId?: string,
    query?: string,
    offset = 0,
    limit = 100,
  ): Promise<KnowledgeDocument[]> {
    const params = new URLSearchParams();
    if (folderId) params.set('folderId', folderId);
    if (query) params.set('query', query);
    params.set('offset', String(offset));
    params.set('limit', String(limit));
    return z
      .object({ documents: z.array(knowledgeDocumentSchema) })
      .parse(await this.knowledgeRequest(`/knowledge/documents?${params.toString()}`)).documents;
  }
  async getKnowledgeDocument(id: string, revisionId?: string): Promise<KnowledgeDocument> {
    return z
      .object({ document: knowledgeDocumentSchema })
      .parse(
        await this.knowledgeRequest(
          `/knowledge/documents/${encodeURIComponent(id)}${revisionId ? `?revisionId=${encodeURIComponent(revisionId)}` : ''}`,
        ),
      ).document;
  }
  async createKnowledgeDocument(input: {
    folderId: string;
    title: string;
    bodyMarkdown: string;
  }): Promise<KnowledgeDocument> {
    return z
      .object({ document: knowledgeDocumentSchema })
      .parse(await this.knowledgeRequest('/knowledge/documents', 'POST', input)).document;
  }
  async saveKnowledgeDocument(
    id: string,
    input: { title: string; bodyMarkdown: string; expectedRevisionId: string },
  ): Promise<KnowledgeDocument> {
    return z
      .object({ document: knowledgeDocumentSchema })
      .parse(
        await this.knowledgeRequest(`/knowledge/documents/${encodeURIComponent(id)}`, 'PUT', input),
      ).document;
  }
  async moveKnowledgeDocument(
    id: string,
    folderId: string,
    expectedPolicyToken: string,
  ): Promise<KnowledgeDocument> {
    return z.object({ document: knowledgeDocumentSchema }).parse(
      await this.knowledgeRequest(`/knowledge/documents/${encodeURIComponent(id)}`, 'PATCH', {
        folderId,
        expectedPolicyToken,
      }),
    ).document;
  }
  async deleteKnowledgeDocument(id: string): Promise<void> {
    await this.knowledgeRequest(`/knowledge/documents/${encodeURIComponent(id)}`, 'DELETE');
  }
  async listKnowledgeRevisions(id: string, offset = 0, limit = 100): Promise<KnowledgeRevision[]> {
    return z
      .object({ revisions: z.array(knowledgeRevisionSchema) })
      .parse(
        await this.knowledgeRequest(
          `/knowledge/documents/${encodeURIComponent(id)}/revisions?offset=${offset}&limit=${limit}`,
        ),
      ).revisions;
  }
  async restoreKnowledgeRevision(
    id: string,
    revisionId: string,
    expectedRevisionId: string,
  ): Promise<KnowledgeDocument> {
    return z
      .object({ document: knowledgeDocumentSchema })
      .parse(
        await this.knowledgeRequest(
          `/knowledge/documents/${encodeURIComponent(id)}/restore`,
          'POST',
          { revisionId, expectedRevisionId },
        ),
      ).document;
  }
  async listKnowledgeGrants(projectId: string): Promise<KnowledgeGrant[]> {
    return z
      .object({ grants: z.array(knowledgeGrantSchema) })
      .parse(
        await this.knowledgeRequest(`/projects/${encodeURIComponent(projectId)}/knowledge-grants`),
      ).grants;
  }
  async saveKnowledgeGrants(
    projectId: string,
    grants: KnowledgeGrant[],
  ): Promise<KnowledgeGrant[]> {
    return z
      .object({ grants: z.array(knowledgeGrantSchema) })
      .parse(
        await this.knowledgeRequest(
          `/projects/${encodeURIComponent(projectId)}/knowledge-grants`,
          'PUT',
          { grants },
        ),
      ).grants;
  }
  async exportKnowledge(folderId: string): Promise<KnowledgeExport> {
    return knowledgeExportSchema.parse(
      await this.knowledgeRequest(`/knowledge/export?folderId=${encodeURIComponent(folderId)}`),
    );
  }
  async importKnowledge(
    folderId: string,
    documents: KnowledgeExport['documents'],
  ): Promise<number> {
    return z
      .object({ imported: z.number() })
      .parse(await this.knowledgeRequest('/knowledge/import', 'POST', { folderId, documents }))
      .imported;
  }

  /** The project Wiki's catalog for its start page, or null from a server that
   *  predates it — the app then shows the Wiki as a folder, as before. */
  async getProjectWiki(projectId: string): Promise<WikiCatalog | null> {
    try {
      const res = await this.request(`/projects/${encodeURIComponent(projectId)}/knowledge/wiki`, {
        method: 'GET',
      });
      return wikiCatalogSchema.parse(await res.json());
    } catch (err) {
      // Only the router's own not-found means an older server; a missing
      // project is a 404 that names it, and stays an error.
      if (err instanceof VerityApiError && err.status === 404 && err.message === 'Not Found')
        return null;
      throw err;
    }
  }

  /** Proposed Wiki changes waiting for review, or null from a server without proposals. */
  async listWikiProposals(projectId: string): Promise<WikiProposalSummary[] | null> {
    try {
      const res = await this.request(
        `/projects/${encodeURIComponent(projectId)}/knowledge/proposals`,
        { method: 'GET' },
      );
      return wikiProposalListSchema.parse(await res.json()).proposals;
    } catch (err) {
      if (err instanceof VerityApiError && err.status === 404 && err.message === 'Not Found')
        return null;
      throw err;
    }
  }

  /** How the project's Wiki maintenance is doing, or null from a server without the status. */
  async getWikiMaintenance(projectId: string): Promise<WikiMaintenanceStatus | null> {
    try {
      const res = await this.request(
        `/projects/${encodeURIComponent(projectId)}/knowledge/maintenance`,
        { method: 'GET' },
      );
      return wikiMaintenanceStatusSchema.parse(await res.json());
    } catch (err) {
      if (err instanceof VerityApiError && err.status === 404 && err.message === 'Not Found')
        return null;
      throw err;
    }
  }

  /** An edit conflict with both versions of the page. */
  async getWikiConflict(projectId: string, conflictId: string): Promise<WikiConflict> {
    const res = await this.request(
      `/projects/${encodeURIComponent(projectId)}/knowledge/conflicts/${encodeURIComponent(conflictId)}`,
      { method: 'GET' },
    );
    return wikiConflictSchema.parse(await res.json());
  }

  /** Keeps one version as the page; `version` is the page version that was shown. */
  async resolveWikiConflict(
    projectId: string,
    conflictId: string,
    keep: 'current' | 'proposed',
    version: string | null,
  ): Promise<void> {
    await this.request(
      `/projects/${encodeURIComponent(projectId)}/knowledge/conflicts/${encodeURIComponent(conflictId)}/resolve`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ keep, version }),
      },
    );
  }

  /** One proposal with each page's proposed and current text. */
  async getWikiProposal(projectId: string, proposalId: string): Promise<WikiProposal> {
    const res = await this.request(
      `/projects/${encodeURIComponent(projectId)}/knowledge/proposals/${encodeURIComponent(proposalId)}`,
      { method: 'GET' },
    );
    return wikiProposalSchema.parse(await res.json());
  }

  /** Applies or rejects a proposal's pending pages, or only the `paths` named. */
  async decideWikiProposal(
    projectId: string,
    proposalId: string,
    decision: 'apply' | 'reject',
    paths?: readonly string[],
  ): Promise<WikiProposalDecision> {
    const res = await this.request(
      `/projects/${encodeURIComponent(projectId)}/knowledge/proposals/${encodeURIComponent(proposalId)}/${decision}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(paths ? { paths } : {}),
      },
    );
    return wikiProposalDecisionSchema.parse(await res.json());
  }

  async listProjectKnowledgeFiles(projectId: string, path = ''): Promise<SessionDirectory> {
    const res = await this.request(
      `/projects/${encodeURIComponent(projectId)}/knowledge/files?path=${encodeURIComponent(path)}`,
      {
        method: 'GET',
      },
    );
    const directory = sessionDirectorySchema.parse(await res.json());
    if (directory.root !== 'knowledge')
      throw new Error('Update the Verity server to browse project knowledge');
    return directory;
  }

  async getProjectKnowledgeFile(projectId: string, path: string): Promise<SessionFileContent> {
    const res = await this.request(
      `/projects/${encodeURIComponent(projectId)}/knowledge/files/content?path=${encodeURIComponent(path)}`,
      { method: 'GET' },
    );
    return sessionFileContentSchema.parse(await res.json());
  }

  /** Where a native download of a project knowledge file reads from; the
   * caller sends the bearer itself (React Native's Blob has no arrayBuffer). */
  projectKnowledgeFileDownloadUrl(projectId: string, path: string): string {
    return `${this.baseUrl()}/projects/${encodeURIComponent(projectId)}/knowledge/files/download?path=${encodeURIComponent(path)}`;
  }

  async downloadProjectKnowledgeFile(projectId: string, path: string): Promise<Blob> {
    const res = await this.request(
      `/projects/${encodeURIComponent(projectId)}/knowledge/files/download?path=${encodeURIComponent(path)}`,
      { method: 'GET' },
    );
    return res.blob();
  }

  async deleteProjectKnowledgeFile(projectId: string, path: string): Promise<void> {
    await this.request(
      `/projects/${encodeURIComponent(projectId)}/knowledge/files?path=${encodeURIComponent(path)}`,
      { method: 'DELETE' },
    );
  }

  /** Gives a Sources file or folder a new name in its folder; resolves to its
   *  new path, with a warning when its search text could not follow. A name
   *  that is taken is refused (409), never replaced. */
  async renameProjectKnowledgeFile(
    projectId: string,
    path: string,
    name: string,
  ): Promise<{ path: string; warning?: string | undefined }> {
    try {
      const res = await this.request(
        `/projects/${encodeURIComponent(projectId)}/knowledge/files/rename`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, name }),
        },
      );
      return z.object({ path: z.string(), warning: z.string().optional() }).parse(await res.json());
    } catch (err) {
      // The router's own 404, not a missing file: a server without this route.
      if (err instanceof VerityApiError && err.status === 404 && err.message === 'Not Found')
        throw new Error('Update the Verity server to rename Sources', { cause: err });
      throw err;
    }
  }

  async writeProjectKnowledgeFile(
    projectId: string,
    path: string,
    content: string,
    expectedVersion: string | null,
  ): Promise<SessionFileContent> {
    const res = await this.request(
      `/projects/${encodeURIComponent(projectId)}/knowledge/files/content`,
      {
        method: 'PUT',
        body: JSON.stringify({ root: 'knowledge', path, content, expectedVersion }),
      },
    );
    return sessionFileContentSchema.parse(await res.json());
  }

  /** The most recently changed Shared pages, for Verity's page. */
  async listRecentSharedKnowledge(limit = 8): Promise<RecentSharedKnowledgeList> {
    const res = await this.request(`/knowledge/shared/recent?limit=${String(limit)}`, {
      method: 'GET',
    });
    return recentSharedKnowledgeSchema.parse(await res.json());
  }

  async listSharedKnowledgeFiles(path = ''): Promise<SessionDirectory> {
    const res = await this.request(`/knowledge/shared/files?path=${encodeURIComponent(path)}`, {
      method: 'GET',
    });
    const directory = sessionDirectorySchema.parse(await res.json());
    if (directory.root !== 'shared')
      throw new Error('Update the Verity server to browse Shared knowledge');
    return directory;
  }

  async getSharedKnowledgeFile(path: string): Promise<SessionFileContent> {
    const res = await this.request(
      `/knowledge/shared/files/content?path=${encodeURIComponent(path)}`,
      { method: 'GET' },
    );
    return sessionFileContentSchema.parse(await res.json());
  }

  /** Where a native download of a Shared knowledge file reads from. */
  sharedKnowledgeFileDownloadUrl(path: string): string {
    return `${this.baseUrl()}/knowledge/shared/files/download?path=${encodeURIComponent(path)}`;
  }

  async downloadSharedKnowledgeFile(path: string): Promise<Blob> {
    const res = await this.request(
      `/knowledge/shared/files/download?path=${encodeURIComponent(path)}`,
      { method: 'GET' },
    );
    return res.blob();
  }

  async writeSharedKnowledgeFile(
    path: string,
    content: string,
    expectedVersion: string | null,
  ): Promise<SessionFileContent> {
    const res = await this.request('/knowledge/shared/files/content', {
      method: 'PUT',
      body: JSON.stringify({ root: 'shared', path, content, expectedVersion }),
    });
    return sessionFileContentSchema.parse(await res.json());
  }
}
