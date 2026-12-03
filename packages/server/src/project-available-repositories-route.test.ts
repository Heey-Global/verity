import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';

const forgejo = vi.hoisted(() => ({ fail: new Set<string>() }));
vi.mock('./forgejo-transport.js', () => ({
  ForgejoTransport: class {
    constructor(private readonly baseUrl: string) {}
    async repositories() {
      if (forgejo.fail.has(this.baseUrl)) throw new Error('host down');
      return [
        { owner: 'team', repo: 'api', archived: false },
        { owner: 'team', repo: 'old', archived: true },
      ];
    }
  },
}));

import { pairedRoutePolicy } from './paired-route-policy.js';
import { registerProjectAvailableRepositoriesRoute } from './project-available-repositories-route.js';

afterEach(() => forgejo.fail.clear());

const connection = (id: string, provider: 'github' | 'forgejo', baseUrl: string) => ({
  id,
  provider,
  baseUrl,
  label: `${id} (an administrator's label)`,
  customCaPem: null,
});

async function availableRepositories(github: { owner: string; repo: string }[] | Error) {
  const app = Fastify();
  registerProjectAvailableRepositoriesRoute(app, {
    store: {
      getProject: async (id: string) => (id === 'p1' ? { id } : undefined),
      forgeConnections: {
        list: async () => [
          connection('legacy-github', 'github', 'https://github.com'),
          connection('forgejo-1', 'forgejo', 'https://git.example.org'),
          connection('forgejo-2', 'forgejo', 'https://down.example.org'),
        ],
        credentials: async () => ({ personalToken: 'secret-token' }),
      },
    } as never,
    githubRepositories: async () => {
      if (github instanceof Error) throw github;
      return github;
    },
    forgejoProjectsAvailable: true,
  });
  const response = await app.inject({ url: '/projects/p1/available-repositories' });
  await app.close();
  return response;
}

it('is a manager’s route, like adding the repository it offers', () => {
  expect(pairedRoutePolicy('GET', '/projects/:id/available-repositories')).toEqual(
    pairedRoutePolicy('POST', '/projects/:id/repositories'),
  );
  expect(pairedRoutePolicy('POST', '/projects/:id/repositories')).toMatchObject({
    permission: 'manage',
  });
});

it('lists every host with its repositories, and one that is down without hiding the rest', async () => {
  forgejo.fail.add('https://down.example.org');
  const response = await availableRepositories([{ owner: 'team', repo: 'site' }]);
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({
    hosts: [
      {
        id: 'legacy-github',
        provider: 'github',
        baseUrl: 'https://github.com',
        repositories: [{ owner: 'team', repo: 'site' }],
      },
      {
        id: 'forgejo-1',
        provider: 'forgejo',
        baseUrl: 'https://git.example.org',
        repositories: [{ owner: 'team', repo: 'api' }],
      },
      {
        id: 'forgejo-2',
        provider: 'forgejo',
        baseUrl: 'https://down.example.org',
        repositories: [],
        unavailable: true,
      },
    ],
  });
  // A manager learns the hosts, never the administrator's labels or tokens.
  expect(response.body).not.toMatch(/label|secret-token/);
});

it('leaves GitHub out when its App reaches no repository', async () => {
  const response = await availableRepositories([]);
  expect(response.json<{ hosts: { id: string }[] }>().hosts.map((host) => host.id)).toEqual([
    'forgejo-1',
    'forgejo-2',
  ]);
});

it('marks GitHub unavailable when its catalog fails, and still lists Forgejo', async () => {
  const response = await availableRepositories(new Error('GitHub did not answer'));
  expect(response.statusCode).toBe(200);
  expect(
    response
      .json<{ hosts: { id: string; unavailable?: true }[] }>()
      .hosts.map((host) => [host.id, host.unavailable === true]),
  ).toEqual([
    ['legacy-github', true],
    ['forgejo-1', false],
    ['forgejo-2', false],
  ]);
});
