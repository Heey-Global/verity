import type { FastifyInstance } from 'fastify';
import type { EventStore } from '@verity/store';
import { z } from 'zod';
import { assistantProjectsFor, type AssistantToolDeps } from './assistant-tool.js';

/**
 * The project whose knowledge a live meeting answers from (docs/LIVE_MEETING_CONCEPT.md).
 * A meeting in a project session uses that project. A meeting in the assistant session
 * uses the project chosen on its start screen, and only while the assistant still holds
 * a grant for it: revoking the grant ends the meeting's access too.
 */
export interface MeetingKnowledgeProject {
  projectId: string;
  name: string;
}

type Deps = Pick<AssistantToolDeps, 'eventStore' | 'permitted'>;

async function isAssistantSession(store: EventStore, sessionId: string): Promise<boolean> {
  return (await store.assistant.settings()).session_id === sessionId;
}

/** What the start screen may offer: the session's own project, or the assistant's grants. */
export async function meetingKnowledgeChoices(
  deps: Deps,
  sessionId: string,
  userId: string | undefined,
): Promise<{ fixed: MeetingKnowledgeProject | null; projects: MeetingKnowledgeProject[] }> {
  const session = await deps.eventStore.getSession(sessionId);
  if (!session) return { fixed: null, projects: [] };
  if (await isAssistantSession(deps.eventStore, sessionId))
    return {
      fixed: null,
      projects: (await assistantProjectsFor(deps, userId)).map(({ projectId, name }) => ({
        projectId,
        name,
      })),
    };
  if (!session.projectId) return { fixed: null, projects: [] };
  const project = await deps.eventStore.getProject(session.projectId);
  return {
    fixed: project ? { projectId: project.id, name: `${project.owner}/${project.repo}` } : null,
    projects: [],
  };
}

/** The project a meeting answers from now, with the grant checked again. */
export async function meetingKnowledgeProject(
  deps: Deps,
  sessionId: string,
  meetingId: string,
  userId: string | undefined,
): Promise<MeetingKnowledgeProject | null> {
  const choices = await meetingKnowledgeChoices(deps, sessionId, userId);
  if (choices.fixed) return choices.fixed;
  const bound = await deps.eventStore.knowledgeSearch.meetingProject(meetingId);
  return choices.projects.find((project) => project.projectId === bound) ?? null;
}

const params = z.object({ id: z.string().min(1), meetingId: z.string().min(1) });

export function registerMeetingKnowledgeRoutes(app: FastifyInstance, deps: Deps): void {
  app.get('/sessions/:id/live-meetings-knowledge', async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1) }).parse(request.params);
    if (!(await deps.eventStore.getSession(id))) {
      reply.code(404);
      return { error: 'session not found' };
    }
    return meetingKnowledgeChoices(deps, id, request.localUserId ?? undefined);
  });

  app.get('/sessions/:id/live-meetings/:meetingId/knowledge', async (request, reply) => {
    const { id, meetingId } = params.parse(request.params);
    if ((await deps.eventStore.liveMeetings.currentRevision(id, meetingId)) === null) {
      reply.code(404);
      return { error: 'meeting not found' };
    }
    return {
      project: await meetingKnowledgeProject(deps, id, meetingId, request.localUserId ?? undefined),
    };
  });

  app.put('/sessions/:id/live-meetings/:meetingId/knowledge', async (request, reply) => {
    const { id, meetingId } = params.parse(request.params);
    const body = z.object({ projectId: z.string().min(1).max(200).nullable() }).strict();
    const parsed = body.safeParse(request.body);
    if (!parsed.success) {
      reply.code(400);
      return { error: 'projectId must be a project id or null' };
    }
    if ((await deps.eventStore.liveMeetings.currentRevision(id, meetingId)) === null) {
      reply.code(404);
      return { error: 'meeting not found' };
    }
    const choices = await meetingKnowledgeChoices(deps, id, request.localUserId ?? undefined);
    const { projectId } = parsed.data;
    // Unknown and ungranted projects refuse alike, so the answer names no other project.
    if (
      projectId !== null &&
      !choices.projects.some((project) => project.projectId === projectId)
    ) {
      reply.code(403);
      return { error: 'The assistant has no access to that project.' };
    }
    await deps.eventStore.knowledgeSearch.setMeetingProject(meetingId, projectId);
    return {
      project: await meetingKnowledgeProject(deps, id, meetingId, request.localUserId ?? undefined),
    };
  });
}
