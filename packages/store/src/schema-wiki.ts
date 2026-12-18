import type { Generated } from 'kysely';

// Wiki occasions and maintenance runs, part of `Database` in schema.ts.

export interface WikiOccasionsTable {
  id: string;
  project_id: string;
  kind: 'source' | 'meeting' | 'decision' | 'chat' | 'session' | 'merge';
  ref: string;
  title: string;
  body: string | null;
  created_at: Generated<Date>;
  closed_at: Date | null;
}

interface WikiMaintenanceTable {
  project_id: string;
  session_id: string | null;
  last_run_at: Date | null;
  waiting_reason: string | null;
  waiting_since: Date | null;
}

/** One indexed knowledge file; `scope` is a project id or `shared`. */
interface KnowledgeSearchFilesTable {
  scope: string;
  path: string;
  project_id: string | null;
  fingerprint: string;
}

interface KnowledgeSearchChunksTable {
  scope: string;
  path: string;
  chunk: number;
  title: string;
  kind: 'overview' | 'wiki' | 'decision' | 'source';
  text: string;
}

/** The project whose knowledge a live meeting answers from. */
interface LiveMeetingKnowledgeTable {
  meeting_id: string;
  project_id: string;
}

export interface WikiDatabase {
  wiki_occasions: WikiOccasionsTable;
  wiki_maintenance: WikiMaintenanceTable;
  knowledge_search_files: KnowledgeSearchFilesTable;
  knowledge_search_chunks: KnowledgeSearchChunksTable;
  live_meeting_knowledge: LiveMeetingKnowledgeTable;
}
