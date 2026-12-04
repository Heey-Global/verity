import { z } from 'zod';

import { sessionIssueSchema, type SessionIssue } from './branch-api.js';
import type { TransportRequestInit } from './api.js';

/** A change of the issue a session is linked to (docs/session-issue-links.md).
 * Choosing the issue the branch names hands the link back to the branch. */
export type SessionIssueLinkChange =
  { action: 'choose'; repositoryId: string; number: number } | { action: 'remove' };

const answerSchema = z.object({ issue: sessionIssueSchema.nullable() });

export function sessionIssueLinkClient(
  request: (path: string, init: TransportRequestInit) => Promise<Response>,
) {
  /** Changes the session's issue; resolves the issue it is linked to after. */
  return async (
    sessionId: string,
    change: SessionIssueLinkChange,
  ): Promise<SessionIssue | null> => {
    const res = await request(`/sessions/${encodeURIComponent(sessionId)}/issue-link`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(change),
    });
    return answerSchema.parse(await res.json()).issue;
  };
}
