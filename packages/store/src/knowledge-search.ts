import { sql, type Kysely } from 'kysely';
import type { Database } from './schema.js';

/** The kind of knowledge a chunk comes from; decisions carry a status computed elsewhere. */
export type KnowledgeChunkKind = 'overview' | 'wiki' | 'decision' | 'source';

export interface KnowledgeChunk {
  title: string;
  kind: KnowledgeChunkKind;
  text: string;
}

export interface KnowledgeSearchHit {
  /** A project id, or `shared` for the knowledge every project reads. */
  scope: string;
  path: string;
  title: string;
  kind: KnowledgeChunkKind;
  /** The matching passage with the matched words in it, not the whole chunk. */
  excerpt: string;
  rank: number;
}

/** The scope name of shared knowledge; project ids never take it. */
export const SHARED_KNOWLEDGE_SCOPE = 'shared';

/**
 * The full-text index over knowledge files. The files stay the truth: the server
 * compares fingerprints before it searches and replaces what changed, so this
 * holds nothing that cannot be rebuilt from the folders.
 */
export class KnowledgeSearchStore {
  constructor(private readonly db: Kysely<Database>) {}

  /** The fingerprint of every indexed file in `scope`, by path. */
  async fingerprints(scope: string): Promise<Map<string, string>> {
    const rows = await this.db
      .selectFrom('knowledge_search_files')
      .select(['path', 'fingerprint'])
      .where('scope', '=', scope)
      .execute();
    return new Map(rows.map((row) => [row.path, row.fingerprint]));
  }

  /** Replaces one file's chunks; an empty list still records the file as seen. */
  async replaceFile(input: {
    scope: string;
    projectId: string | null;
    path: string;
    fingerprint: string;
    chunks: readonly KnowledgeChunk[];
  }): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      await trx
        .deleteFrom('knowledge_search_files')
        .where('scope', '=', input.scope)
        .where('path', '=', input.path)
        .execute();
      await trx
        .insertInto('knowledge_search_files')
        .values({
          scope: input.scope,
          path: input.path,
          project_id: input.projectId,
          fingerprint: input.fingerprint,
        })
        .execute();
      if (input.chunks.length === 0) return;
      await trx
        .insertInto('knowledge_search_chunks')
        .values(
          input.chunks.map((chunk, index) => ({
            scope: input.scope,
            path: input.path,
            chunk: index,
            title: chunk.title,
            kind: chunk.kind,
            // Postgres text cannot hold NUL; a stray one must not fail the whole file.
            text: chunk.text.replaceAll('\0', ''),
          })),
        )
        .execute();
    });
  }

  async removeFiles(scope: string, paths: readonly string[]): Promise<void> {
    for (let index = 0; index < paths.length; index += 500)
      await this.db
        .deleteFrom('knowledge_search_files')
        .where('scope', '=', scope)
        .where('path', 'in', paths.slice(index, index + 500))
        .execute();
  }

  /**
   * The best-ranked chunks for `query` in `scopes`, at most one per file. The
   * query uses web search syntax ("quoted phrases", -excluded, or) on the
   * language-neutral `simple` configuration, so German and English match alike.
   */
  async search(input: {
    scopes: readonly string[];
    query: string;
    limit: number;
  }): Promise<KnowledgeSearchHit[]> {
    const query = input.query.trim();
    if (query.length === 0 || input.scopes.length === 0) return [];
    const tsQuery = sql`websearch_to_tsquery('simple', ${query})`;
    const vector = sql`to_tsvector('simple', c.title || ' ' || c.text)`;
    const rank = sql<number>`ts_rank_cd(${vector}, ${tsQuery})`;
    const rows = await this.db
      .selectFrom('knowledge_search_chunks as c')
      .select([
        'c.scope',
        'c.path',
        'c.title',
        'c.kind',
        rank.as('search_rank'),
        // A short passage is quoted whole, so it can be cited word for word.
        sql<string>`case when length(c.text) <= 600 then c.text else ts_headline('simple', c.text,
          ${tsQuery}, 'StartSel="", StopSel="", MaxWords=60, MinWords=20, ShortWord=2, MaxFragments=2, FragmentDelimiter=" … "')
          end`.as('excerpt'),
      ])
      .where('c.scope', 'in', [...input.scopes])
      .where(sql<boolean>`${vector} @@ ${tsQuery}`)
      .orderBy(rank, 'desc')
      .orderBy('c.path')
      .orderBy('c.chunk')
      // Over-fetched: a file with several matching chunks keeps only its best.
      .limit(Math.min(input.limit, 50) * 4)
      .execute();
    const seen = new Set<string>();
    const hits: KnowledgeSearchHit[] = [];
    for (const row of rows) {
      const key = `${row.scope}\n${row.path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      hits.push({
        scope: row.scope,
        path: row.path,
        title: row.title,
        kind: row.kind,
        excerpt: row.excerpt,
        rank: row.search_rank,
      });
      if (hits.length >= input.limit) break;
    }
    return hits;
  }

  /** The project a live meeting answers from, or null when it has none. */
  async meetingProject(meetingId: string): Promise<string | null> {
    const row = await this.db
      .selectFrom('live_meeting_knowledge')
      .select('project_id')
      .where('meeting_id', '=', meetingId)
      .executeTakeFirst();
    return row?.project_id ?? null;
  }

  async setMeetingProject(meetingId: string, projectId: string | null): Promise<void> {
    if (projectId === null) {
      await this.db
        .deleteFrom('live_meeting_knowledge')
        .where('meeting_id', '=', meetingId)
        .execute();
      return;
    }
    await this.db
      .insertInto('live_meeting_knowledge')
      .values({ meeting_id: meetingId, project_id: projectId })
      .onConflict((conflict) =>
        conflict.column('meeting_id').doUpdateSet({ project_id: projectId }),
      )
      .execute();
  }
}
