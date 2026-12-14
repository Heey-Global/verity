/**
 * What a QA approval card shows beside the request: the assignment or repair the
 * authorization snapshot fixed before the card was raised, and what approving it permits.
 */
export function qaApprovalPresentation(
  toolName: string,
  input: unknown,
  authorizationSnapshot: string | undefined,
): Record<string, unknown> {
  if (toolName !== 'verity_qa_analysis' || !authorizationSnapshot) return {};
  const action = (input as { action?: string }).action;
  if (action === 'request_assignment')
    return {
      assignment: JSON.parse(authorizationSnapshot) as Record<string, unknown>,
      scope:
        'One project assignment, one executing session, at most two follow-ups within the same goal. No merge, deployment, additional access, or future automatic work.',
    };
  if (action === 'request_repair')
    return {
      repair: JSON.parse(authorizationSnapshot) as Record<string, unknown>,
      scope:
        'One repair of this PR revision in this session. Does not enable future automatic repairs.',
    };
  return {};
}
