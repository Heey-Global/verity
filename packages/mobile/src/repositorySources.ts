import { z } from 'zod';

import { VerityApiError } from './api-error.js';
import type { TransportRequestInit } from './api.js';
import { codeHostFromConnection, type CodeHost } from './ui/codeHosts.js';

// Where repositories to add come from. An administrator lists what each
// code-host connection reaches while setting connectors up; repository changes
// are a manager's (ADR 0023 §1), so a project answers its managers what it may
// take, per project.

/** A repository a code-host connection can reach. */
const connectionRepositorySchema = z.object({
  owner: z.string().min(1),
  repo: z.string().min(1),
  archived: z.boolean().optional(),
});
export type ConnectionRepository = z.infer<typeof connectionRepositorySchema>;

const projectRepositoriesSchema = z.object({
  hosts: z.array(
    z.object({
      id: z.string().min(1),
      provider: z.enum(['github', 'forgejo']),
      baseUrl: z.string(),
      repositories: z.array(connectionRepositorySchema),
      unavailable: z.literal(true).optional(),
    }),
  ),
});

export interface ProjectAvailableRepositories {
  hosts: CodeHost[];
  /** By host id. */
  repositories: ReadonlyMap<string, readonly ConnectionRepository[]>;
  /** Hosts that did not answer this time. */
  unavailable: ReadonlySet<string>;
}

export function repositorySourcesClient(
  request: (path: string, init: TransportRequestInit) => Promise<Response>,
) {
  return {
    /** What one code-host connection reaches (an administrator's route). */
    forConnection: async (id: string): Promise<ConnectionRepository[]> => {
      const res = await request(`/connections/${encodeURIComponent(id)}/repositories`, {
        method: 'GET',
      });
      return z.object({ repositories: z.array(connectionRepositorySchema) }).parse(await res.json())
        .repositories;
    },
    /** The code hosts and repositories a project's managers may add, or `null`
     *  from a server without the route: its router answers "Not Found", or its
     *  gate refuses a member the unknown route as an administrator's. */
    forProject: async (projectId: string): Promise<ProjectAvailableRepositories | null> => {
      let res: Response;
      try {
        res = await request(`/projects/${encodeURIComponent(projectId)}/available-repositories`, {
          method: 'GET',
        });
      } catch (err) {
        const older =
          err instanceof VerityApiError &&
          ((err.status === 404 && err.message === 'Not Found') || err.status === 403);
        if (older) return null;
        throw err;
      }
      const { hosts } = projectRepositoriesSchema.parse(await res.json());
      return {
        hosts: hosts.map((host) => codeHostFromConnection({ ...host, label: '' })),
        repositories: new Map(hosts.map((host) => [host.id, host.repositories])),
        unavailable: new Set(hosts.filter((host) => host.unavailable).map((host) => host.id)),
      };
    },
  };
}
