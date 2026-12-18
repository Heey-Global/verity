import type { knowledgeToolRequestSchema } from '@verity/events';
import type { EventStore } from '@verity/store';
import type { z } from 'zod';
import { lookupProjectDecisions } from './knowledge-decisions.js';
import {
  knowledgeLink,
  knowledgeMountPath,
  knowledgeSearchIndex,
  type KnowledgeSearchResult,
} from './knowledge-search.js';

type KnowledgeRequest = z.infer<typeof knowledgeToolRequestSchema>;

export { knowledgeApprovalPresentation } from './assistant-knowledge.js';

/** A hit as an agent receives it: where to read it, how to cite it. */
export function knowledgeHitForAgent(hit: KnowledgeSearchResult) {
  return {
    path: knowledgeMountPath(hit),
    title: hit.title,
    kind: hit.kind,
    ...(hit.status === undefined ? {} : { status: hit.status }),
    excerpt: hit.excerpt,
    link: knowledgeLink(hit),
  };
}

/** The read operations of `verity_knowledge` in a project session. */
export async function knowledgeLookup(
  store: Pick<EventStore, 'knowledgeSearch'>,
  dataRoot: string,
  projectId: string,
  request: Extract<KnowledgeRequest, { operation: 'lookup_decisions' | 'search' }>,
): Promise<Record<string, unknown>> {
  if (request.operation === 'lookup_decisions')
    return lookupProjectDecisions(dataRoot, projectId, request);
  const scope = request.scope ?? 'all';
  const hits = await knowledgeSearchIndex(store, dataRoot).search({
    projectIds: scope === 'shared' ? [] : [projectId],
    includeShared: scope !== 'project',
    query: request.query,
    limit: request.limit ?? 8,
    decisions: request.includeSuperseded ? 'all' : 'not_superseded',
  });
  return {
    results: hits.map(knowledgeHitForAgent),
    ...(hits.length === 0
      ? {
          note: 'No passage matched. Try other words or fewer of them, or look through the files; an empty result does not prove the knowledge is missing.',
        }
      : {}),
  };
}
