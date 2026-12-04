import { describe, expect, it } from 'vitest';

import { VerityClient } from './api.js';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function answering(response: Response) {
  const urls: string[] = [];
  const fetch = ((input: string | URL | Request) => {
    urls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    return Promise.resolve(response);
  }) as typeof globalThis.fetch;
  return { client: new VerityClient({ baseUrl: 'http://host', fetch }), urls };
}

describe('VerityClient.listProjectAvailableRepositories', () => {
  it('reads every host of the project with its repositories', async () => {
    const { client, urls } = answering(
      json({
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
            baseUrl: 'https://git.example.org/',
            repositories: [],
            unavailable: true,
          },
        ],
      }),
    );
    const available = await client.listProjectAvailableRepositories('p/1');
    expect(urls).toEqual(['http://host/projects/p%2F1/available-repositories']);
    expect(available?.hosts.map((host) => [host.id, host.provider, host.host])).toEqual([
      ['legacy-github', 'github', 'github.com'],
      ['forgejo-1', 'forgejo', 'git.example.org'],
    ]);
    expect(available?.repositories.get('legacy-github')).toEqual([{ owner: 'team', repo: 'site' }]);
    expect([...(available?.unavailable ?? [])]).toEqual(['forgejo-1']);
  });

  // Without the fallback an older server would leave the add sheet empty for
  // the administrator, who can still read the instance-wide lists there.
  it.each([
    [
      "the router's own answer",
      json(
        {
          message: 'Route GET:/projects/p/available-repositories not found',
          error: 'Not Found',
          statusCode: 404,
        },
        404,
      ),
    ],
    // The gate refuses a member a route it does not know as an administrator's,
    // with the same body it gives any refusal.
    ["the gate's refusal of an unknown route", json({ error: 'forbidden' }, 403)],
  ])('answers null to %s from an older server', async (_case, response) => {
    expect(await answering(response).client.listProjectAvailableRepositories('p')).toBeNull();
  });

  it('reports a missing project instead of hiding it', async () => {
    const { client } = answering(json({ error: 'project not found' }, 404));
    await expect(client.listProjectAvailableRepositories('p')).rejects.toMatchObject({
      status: 404,
    });
  });
});
