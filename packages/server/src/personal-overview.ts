// A person's own order on the overview (ADR 0023 §1). An administrator keeps
// the central order everyone starts from; a member who reorders keeps their
// own, stored with their folded projects. What their order does not name yet,
// such as a session started since, follows it in the central order, so a new
// entry never jumps ahead of what they arranged.

/** `projects` in this person's order, or unchanged without one. */
export function personalProjectOrder<T extends { id: string }>(
  projects: readonly T[],
  order: readonly string[] | undefined,
): T[] {
  if (order === undefined) return [...projects];
  const byId = new Map(projects.map((project) => [project.id, project]));
  const listed = order.flatMap((id) => {
    const project = byId.get(id);
    if (project === undefined) return [];
    byId.delete(id);
    return [project];
  });
  return [...listed, ...projects.filter((project) => byId.has(project.id))];
}

interface OrderedSession {
  sessionId: string;
  projectId?: string | null | undefined;
  sortOrder?: number | null | undefined;
}

/**
 * Each session's position in this person's order of its project, for the
 * projects they ordered themselves; the others keep their central position.
 */
export function personalSessionOrder(
  sessions: readonly OrderedSession[],
  orders: ReadonlyMap<string | null, readonly string[]>,
): Map<string, number> {
  const positions = new Map<string, number>();
  for (const [projectId, order] of orders) {
    const members = sessions
      .map((session, index) => ({ session, index }))
      .filter(({ session }) => (session.projectId ?? null) === projectId)
      .sort(
        (a, b) =>
          (a.session.sortOrder ?? Infinity) - (b.session.sortOrder ?? Infinity) ||
          a.index - b.index,
      )
      .map(({ session }) => session.sessionId);
    const live = new Set(members);
    const named = order.filter((id) => live.has(id));
    const listed = new Set(named);
    [...named, ...members.filter((id) => !listed.has(id))].forEach((id, index) =>
      positions.set(id, index),
    );
  }
  return positions;
}
