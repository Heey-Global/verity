import { vi, type Mock } from 'vitest';
import { bus, conductor, ctx } from './server-fixture.test-helper.js';
import { buildServer } from './server.js';

export interface ProjectSpawnServer {
  server: ReturnType<typeof buildServer>;
  worktrees: {
    add: Mock<(branch: string) => Promise<string>>;
    remove: Mock<(worktreePath: string) => Promise<void>>;
  };
  serverWorktrees: { add: Mock<() => Promise<string>>; remove: Mock };
  added: string[];
  removed: string[];
}

/**
 * A server whose sessions start in the active project `p-spawn`. Its worktrees come
 * from a fake that records every branch; `serverWorktrees` is the server's own
 * provisioner, which no session may reach.
 */
export async function projectSpawnServer(
  deps: Partial<Parameters<typeof buildServer>[0]> = {},
): Promise<ProjectSpawnServer> {
  await ctx.store.upsertProject({
    id: 'p-spawn',
    owner: 'heey-global',
    repo: 'spawn',
    containerName: 'dev-heey-global-spawn',
    state: 'active',
  });
  const added: string[] = [];
  const removed: string[] = [];
  const worktrees = {
    add: vi.fn(async (branch: string) => {
      added.push(branch);
      return `/wt/${branch.replace(/\//g, '-')}`;
    }),
    remove: vi.fn(async (worktreePath: string) => {
      removed.push(worktreePath);
    }),
  };
  const serverWorktrees = { add: vi.fn(async () => '/wt/outside'), remove: vi.fn() };
  const server = buildServer({
    eventStore: ctx.store,
    bus,
    conductor,
    provisioner: { provision: vi.fn() },
    projectCloneRoot: '/data/dev',
    projectBackend: (_project, selected) => selected,
    projectWorktrees: () => worktrees,
    worktrees: serverWorktrees,
    ...deps,
  });
  return { server, worktrees, serverWorktrees, added, removed };
}
export const inProject = { projectId: 'p-spawn' } as const;
