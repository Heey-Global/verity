import { httpMcpConnectionUsableBy, type EventStore } from '@verity/store';

/**
 * The HTTP MCP servers a turn in `projectId` lists for `userId`: enabled for the
 * project, enabled overall, and either credential-free or that person's own.
 * The runner offers exactly these to a turn, and the project settings show a
 * member exactly these, so what they read is what their agents can call.
 */
export async function projectHttpMcpServers(
  store: Pick<EventStore, 'listProjectMcpBindings' | 'listHttpMcpConnections'>,
  projectId: string,
  userId: string | undefined,
): Promise<{ id: string; name: string }[]> {
  const [bindings, connections] = await Promise.all([
    store.listProjectMcpBindings(projectId),
    store.listHttpMcpConnections(),
  ]);
  const enabled = new Set(
    bindings.filter((binding) => binding.enabled).map((binding) => binding.connectionId),
  );
  return connections
    .filter(
      (connection) =>
        connection.enabled &&
        enabled.has(connection.id) &&
        httpMcpConnectionUsableBy(connection, userId),
    )
    .map((connection) => ({ id: connection.id, name: connection.name }));
}
