import type { EventStore } from '@verity/store';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import { forgejoRepositories } from './forge-connection-routes.js';

const params = z.object({ id: z.string().min(1) });
const GITHUB = { id: 'legacy-github', provider: 'github', baseUrl: 'https://github.com' } as const;

/** One code host a project's managers may add repositories from. */
interface AvailableRepositoryHost {
  /** Connection id; `legacy-github` for the GitHub App. */
  id: string;
  provider: 'github' | 'forgejo';
  baseUrl: string;
  repositories: { owner: string; repo: string }[];
  /** The host did not answer; the others are listed regardless. */
  unavailable?: true;
}

/**
 * The repositories a project's managers may add (ADR 0023 §1: repository
 * changes need manage). Adding one runs `POST /projects/:id/repositories`,
 * which managers already may; the lists behind it, `/github/repositories` and
 * `/connections/:id/repositories`, stay with administrators because they serve
 * the instance's connector setup as well. This answers what the add sheet needs,
 * every host at once, without the connections' labels or credentials.
 */
export function registerProjectAvailableRepositoriesRoute(
  app: FastifyInstance,
  deps: {
    store: Pick<EventStore, 'getProject' | 'forgeConnections'>;
    /** The GitHub App's repositories; none means GitHub is not connected. */
    githubRepositories: () => Promise<{ owner: string; repo: string }[]>;
    /** Whether the server can run projects on Forgejo at all. */
    forgejoProjectsAvailable: boolean;
  },
): void {
  app.get('/projects/:id/available-repositories', async (request, reply) => {
    const { id } = params.parse(request.params);
    if (!(await deps.store.getProject(id)))
      return reply.code(404).send({ error: 'project not found' });
    const repositories = (listed: { owner: string; repo: string }[]) =>
      listed.map(({ owner, repo }) => ({ owner, repo }));
    const github: Promise<AvailableRepositoryHost[]> = deps.githubRepositories().then(
      (listed) => (listed.length === 0 ? [] : [{ ...GITHUB, repositories: repositories(listed) }]),
      () => [{ ...GITHUB, repositories: [], unavailable: true as const }],
    );
    const connections = deps.forgejoProjectsAvailable
      ? (await deps.store.forgeConnections.list()).filter(
          (connection) => connection.provider === 'forgejo',
        )
      : [];
    // Asked side by side, so a slow host costs its own wait, not every host's.
    const forgejo = connections.map(async (connection): Promise<AvailableRepositoryHost> => {
      const host = { id: connection.id, provider: 'forgejo' as const, baseUrl: connection.baseUrl };
      try {
        return {
          ...host,
          repositories: repositories(await forgejoRepositories(deps.store, connection)),
        };
      } catch {
        return { ...host, repositories: [], unavailable: true };
      }
    });
    const hosts = [...(await github), ...(await Promise.all(forgejo))];
    reply.header('cache-control', 'no-store');
    return { hosts };
  });
}
