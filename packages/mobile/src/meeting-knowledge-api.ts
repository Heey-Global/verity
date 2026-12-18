import { z } from 'zod';

import type { TransportRequestInit } from './api.js';

// Which project a live meeting answers from (docs/LIVE_MEETING_CONCEPT.md).
// `VerityClient` carries these as `meetingKnowledge`.

const projectSchema = z.object({ projectId: z.string(), name: z.string() });
export type MeetingKnowledgeProject = z.infer<typeof projectSchema>;

const choicesSchema = z.object({
  /** A project session's own project; there is nothing to choose. */
  fixed: projectSchema.nullable(),
  /** In the assistant session: the projects granted to the assistant. */
  projects: z.array(projectSchema),
});
export type MeetingKnowledgeChoices = z.infer<typeof choicesSchema>;

const boundSchema = z.object({ project: projectSchema.nullable() });

type Request = (path: string, init: TransportRequestInit) => Promise<Response>;

export function meetingKnowledgeClient(request: Request) {
  const meetingPath = (sessionId: string, meetingId: string) =>
    `/sessions/${encodeURIComponent(sessionId)}/live-meetings/${encodeURIComponent(meetingId)}/knowledge`;
  return {
    /** What the start screen may offer for meetings in this session. */
    choices: async (sessionId: string): Promise<MeetingKnowledgeChoices> =>
      choicesSchema.parse(
        await (
          await request(`/sessions/${encodeURIComponent(sessionId)}/live-meetings-knowledge`, {
            method: 'GET',
          })
        ).json(),
      ),
    /** The project the meeting answers from now; null when it has none or lost the grant. */
    project: async (
      sessionId: string,
      meetingId: string,
    ): Promise<MeetingKnowledgeProject | null> =>
      boundSchema.parse(
        await (await request(meetingPath(sessionId, meetingId), { method: 'GET' })).json(),
      ).project,
    setProject: async (
      sessionId: string,
      meetingId: string,
      projectId: string | null,
    ): Promise<MeetingKnowledgeProject | null> =>
      boundSchema.parse(
        await (
          await request(meetingPath(sessionId, meetingId), {
            method: 'PUT',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ projectId }),
          })
        ).json(),
      ).project,
  };
}
