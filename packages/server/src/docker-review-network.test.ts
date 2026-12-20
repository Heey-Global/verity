import { describe, expect, it } from 'vitest';
import { createDockerClient } from './docker.js';
import type { HttpFetch } from './github.js';

/** Answers each request with the first route whose pattern and method match. */
function fetchFake(
  routes: Array<{ match: RegExp; method: string; status: number; body: unknown }>,
) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const fetch = (async (url: string, init?: { method?: string; body?: string }) => {
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(init.body) : undefined });
    const route = routes.find((entry) => entry.match.test(url) && entry.method === method);
    if (!route) throw new Error(`unexpected ${method} ${url}`);
    return {
      ok: route.status >= 200 && route.status < 300,
      status: route.status,
      json: async () => route.body,
      text: async () => JSON.stringify(route.body),
    };
  }) as unknown as HttpFetch;
  return { fetch, calls };
}

const client = (fetch: HttpFetch) =>
  createDockerClient({ baseUrl: 'http://127.0.0.1:9234/v1.41', fetch });

const network = (labels: Record<string, string>, internal: boolean) => ({
  Id: 'a'.repeat(64),
  Name: 'verity-review-1',
  Driver: 'bridge',
  Labels: labels,
  Options: {},
  Internal: internal,
  Containers: {},
});

describe('review networks', () => {
  const labels = { 'verity.project-id': 'p1', 'verity.component': 'code-review' };

  it('creates an internal network for a review', async () => {
    const { fetch, calls } = fetchFake([
      { match: /\/networks\/create$/, method: 'POST', status: 201, body: { Id: 'a'.repeat(64) } },
      {
        match: /\/networks\/verity-review-1$/,
        method: 'GET',
        status: 200,
        body: network(labels, true),
      },
    ]);
    await client(fetch).ensureNetwork!('verity-review-1', { labels, internal: true });
    expect(calls[0]?.body).toMatchObject({ Name: 'verity-review-1', Internal: true });
  });

  it('refuses a same-named network that has a route out', async () => {
    // A network created elsewhere under the review's name must not become the
    // reviewer's: it would reach beyond the relay.
    const { fetch } = fetchFake([
      { match: /\/networks\/create$/, method: 'POST', status: 409, body: { message: 'exists' } },
      {
        match: /\/networks\/verity-review-1$/,
        method: 'GET',
        status: 200,
        body: network(labels, false),
      },
    ]);
    await expect(
      client(fetch).ensureNetwork!('verity-review-1', { labels, internal: true }),
    ).rejects.toThrow('ownership');
  });

  it('accepts a code-review network only when asked for an internal one', async () => {
    const { fetch } = fetchFake([
      { match: /\/networks\/create$/, method: 'POST', status: 409, body: { message: 'exists' } },
      {
        match: /\/networks\/verity-review-1$/,
        method: 'GET',
        status: 200,
        body: network(labels, true),
      },
    ]);
    await expect(
      client(fetch).ensureNetwork!('verity-review-1', { labels: { 'verity.project-id': 'p1' } }),
    ).rejects.toThrow('ownership');
  });

  it('attaches a container once and treats only an existing endpoint as success', async () => {
    const attached = fetchFake([
      {
        match: /\/networks\/verity-review-1\/connect$/,
        method: 'POST',
        status: 403,
        body: { message: 'endpoint with name relay already exists in network verity-review-1' },
      },
    ]);
    await expect(
      client(attached.fetch).connectNetwork!('verity-review-1', 'relay'),
    ).resolves.toBeUndefined();
    expect(attached.calls[0]?.body).toEqual({ Container: 'relay' });

    const forbidden = fetchFake([
      {
        match: /\/networks\/verity-review-1\/connect$/,
        method: 'POST',
        status: 403,
        body: { message: 'operation not supported for pre-defined networks' },
      },
    ]);
    await expect(
      client(forbidden.fetch).connectNetwork!('verity-review-1', 'relay'),
    ).rejects.toThrow('not supported');
  });

  it('detaches by force and tolerates a container or network that is gone', async () => {
    const { fetch, calls } = fetchFake([
      { match: /\/networks\/verity-review-1\/disconnect$/, method: 'POST', status: 404, body: {} },
    ]);
    await expect(
      client(fetch).disconnectNetwork!('verity-review-1', 'relay'),
    ).resolves.toBeUndefined();
    expect(calls[0]?.body).toEqual({ Container: 'relay', Force: true });
  });
});
