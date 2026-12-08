import type { FastifyBaseLogger } from 'fastify';

import { httpMcpConnectionUsableBy, type EventStore } from '@verity/store';

import { httpMcpAuthorization, invalidateHttpMcpOAuthAccessToken } from './http-mcp-oauth.js';
import type { HttpMcpProxyDeps } from './http-mcp-proxy.js';

/**
 * How the MCP proxy and the MCP app routes find a project's HTTP MCP connection
 * with its credential, and, for the proxy, what happens when the server refuses
 * that credential.
 */
export function createHttpMcpConnectionResolver(input: {
  eventStore: EventStore;
  runningTurnInitiator: (
    sessionId: string,
    turnId: string,
  ) => Promise<{ userId: string } | undefined>;
  log: FastifyBaseLogger;
}): Required<Pick<HttpMcpProxyDeps, 'resolveConnection' | 'onAuthorizationRejected'>> {
  const { eventStore, runningTurnInitiator, log } = input;
  return {
    resolveConnection: async ({ projectId, connectionId, principal }) => {
      const [bindings, connections] = await Promise.all([
        eventStore.listProjectMcpBindings(projectId),
        eventStore.listHttpMcpConnections(),
      ]);
      const binding = bindings.find(
        (candidate) => candidate.connectionId === connectionId && candidate.enabled,
      );
      const connection = connections.find(
        (candidate) => candidate.id === connectionId && candidate.enabled,
      );
      if (binding === undefined || connection === undefined) return undefined;
      // The turn that listed this server ran for one person; another member's
      // credentialed connection must not answer for it, even by its id.
      const userId =
        'caller' in principal
          ? (await runningTurnInitiator(principal.caller.sessionId, principal.caller.turnId))
              ?.userId
          : principal.userId;
      if (!httpMcpConnectionUsableBy(connection, userId)) return undefined;
      const authorization = await httpMcpAuthorization(eventStore, connection);
      return {
        id: connection.id,
        url: connection.url,
        ...(authorization === undefined ? {} : { authorization }),
      };
    },
    // A stored OAuth token the server refuses must not keep the connection
    // looking authorized; the next call refreshes or asks for a reconnect.
    onAuthorizationRejected: async (connection) => {
      if (connection.authorization === undefined) return;
      if (
        await invalidateHttpMcpOAuthAccessToken(eventStore, connection.id, connection.authorization)
      )
        log.warn(
          { connectionId: connection.id },
          'MCP server rejected the stored OAuth access token; reconnect required',
        );
    },
  };
}
