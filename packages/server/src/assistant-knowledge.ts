import type { AssistantRequest } from '@verity/events';
import type { EventStore } from '@verity/store';
import { knowledgeLink, knowledgeSearchIndex } from './knowledge-search.js';
import { ControlPlaneSessionToolError } from './session-handoff-tool.js';

/**
 * Which projects' knowledge the assistant conversation has read. The assistant also
 * reads untrusted mail, so a mail could ask it to forward what a project knows, also
 * in a later turn while the excerpts are still in its context; every approval card
 * that sends something out names those projects, and nothing goes out without that
 * approval (docs/assistant.md). Kept per session for some hours and in memory only:
 * the approval itself is never skipped.
 */
const reads = new Map<string, { projects: Set<string>; at: number }>();
const READ_RETENTION_MS = 6 * 60 * 60 * 1000;

export function noteAssistantKnowledgeRead(
  sessionId: string,
  projects: Iterable<string>,
  now = Date.now(),
): void {
  for (const [entry, value] of reads) if (now - value.at > READ_RETENTION_MS) reads.delete(entry);
  const entry = reads.get(sessionId) ?? { projects: new Set<string>(), at: now };
  for (const project of projects) entry.projects.add(project);
  entry.at = now;
  if (entry.projects.size) reads.set(sessionId, entry);
}

/** Tools whose approval card sends something to other people. */
const OUTBOUND_TOOLS = new Set(['verity_gmail', 'verity_google_calendar', 'verity_scheduling']);

/**
 * Presentation fields for an approval card: the projects whose knowledge the session
 * read. Always sets the field, so a `knowledgeFrom` the model wrote into its own tool
 * input can neither fake nor hide the note.
 */
export function knowledgeApprovalPresentation(
  sessionId: string,
  toolName: string,
  now = Date.now(),
): { knowledgeFrom: string[] | undefined } {
  const entry = OUTBOUND_TOOLS.has(toolName) ? reads.get(sessionId) : undefined;
  return {
    knowledgeFrom:
      entry && now - entry.at <= READ_RETENTION_MS ? [...entry.projects].sort() : undefined,
  };
}

/**
 * The assistant's "knowledge" action: ranked passages from the knowledge of the
 * projects granted to it for this user, plus shared knowledge. Excerpts only, so a
 * single call cannot carry a whole document out of a project.
 */
export async function assistantKnowledge(
  deps: { eventStore: Pick<EventStore, 'knowledgeSearch'>; dataRoot?: string },
  input: { sessionId: string; turnId: string },
  request: Extract<AssistantRequest, { action: 'knowledge' }>,
  projects: readonly { projectId: string; name: string }[],
) {
  if (!deps.dataRoot) throw new ControlPlaneSessionToolError('Project knowledge is unavailable.');
  const names = new Map(projects.map((project) => [project.projectId, project.name]));
  const hits = await knowledgeSearchIndex(deps.eventStore, deps.dataRoot).search({
    projectIds: [...names.keys()],
    // Shared knowledge is readable by every project; with none granted it stays closed.
    includeShared: names.size > 0,
    query: request.query,
    decisions: 'not_superseded',
    limit: request.limit ?? 6,
  });
  const read = new Set<string>();
  const results = hits.map((hit) => {
    const project = hit.projectId === null ? 'Shared' : (names.get(hit.projectId) ?? hit.projectId);
    if (hit.projectId !== null) read.add(project);
    return {
      project,
      title: hit.title,
      kind: hit.kind,
      ...(hit.status === undefined ? {} : { status: hit.status }),
      excerpt: hit.excerpt,
      link: knowledgeLink(hit),
    };
  });
  noteAssistantKnowledgeRead(input.sessionId, read);
  return {
    results,
    ...(results.length === 0
      ? { note: 'No passage matched in the granted projects. Try other or fewer words.' }
      : {}),
  };
}
