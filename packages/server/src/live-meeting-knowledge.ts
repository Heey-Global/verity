import type { KnowledgeSearchIndex } from './knowledge-search.js';

export interface MeetingKnowledgeExcerpt {
  path: string;
  text: string;
}

const MAX_EXCERPTS = 4;
const MAX_TERMS = 24;
const STOP_WORDS = new Set([
  'this',
  'that',
  'with',
  'from',
  'have',
  'what',
  'will',
  'dass',
  'eine',
  'einer',
  'nicht',
  'haben',
  'wird',
  'auch',
  'aber',
  'oder',
]);

/** The distinct words of the recent transcript, as an "any of these" search. */
export function meetingKnowledgeQuery(transcript: string): string {
  const words = new Set(
    (
      transcript
        .slice(-1_500)
        .toLocaleLowerCase()
        .match(/[\p{L}\p{N}]{4,}/gu) ?? []
    ).filter((word) => !STOP_WORDS.has(word)),
  );
  return [...words].slice(-MAX_TERMS).join(' or ');
}

/**
 * Passages of the meeting's project the recent talk may contradict. Only current
 * decisions take part: a superseded one is history, not the state to compare with.
 */
export async function meetingKnowledgeExcerpts(
  index: Pick<KnowledgeSearchIndex, 'search'>,
  projectId: string,
  transcript: string,
): Promise<MeetingKnowledgeExcerpt[]> {
  const query = meetingKnowledgeQuery(transcript);
  if (!query) return [];
  const hits = await index.search({
    projectIds: [projectId],
    includeShared: true,
    query,
    limit: MAX_EXCERPTS,
    decisions: 'current',
  });
  return hits.map((hit) => ({
    path: hit.projectId === null ? `shared/${hit.path}` : hit.path,
    text: hit.excerpt,
  }));
}
