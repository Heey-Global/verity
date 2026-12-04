import diagnostics from 'node:diagnostics_channel';
import { createServer, get, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  classifyTarget,
  createCause,
  ExternalCallObserver,
  githubEndpoint,
  runInCause,
  withExternalCause,
  type ExternalObservation,
} from './external-calls.js';

let server: Server;
let base: string;
let observed: ExternalObservation[];
let observer: ExternalCallObserver;

beforeEach(async () => {
  server = createServer((request, response) => {
    if (request.url === '/search') {
      response.setHeader('x-ratelimit-resource', 'search');
      response.setHeader('x-ratelimit-remaining', '29');
      response.setHeader('x-ratelimit-limit', '30');
    }
    if (request.url === '/limited') {
      response.setHeader('x-ratelimit-remaining', '4812');
      response.setHeader('x-ratelimit-limit', '5000');
    }
    response.statusCode = request.url === '/missing' ? 404 : 200;
    response.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  observed = [];
  observer = new ExternalCallObserver((call) => observed.push(call));
  observer.setActive(true);
});

afterEach(async () => {
  observer.setActive(false);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('classifyTarget', () => {
  it('maps known services and never names an unknown public host', () => {
    expect(classifyTarget('api.github.com')).toBe('github');
    expect(classifyTarget('objects.githubusercontent.com')).toBe('github');
    expect(classifyTarget('ghcr.io')).toBe('registry');
    expect(classifyTarget('api.anthropic.com')).toBe('anthropic');
    expect(classifyTarget('chatgpt.com')).toBe('openai');
    expect(classifyTarget('api.doppler.com')).toBe('doppler');
    expect(classifyTarget('oauth2.googleapis.com')).toBe('google');
    expect(classifyTarget('customer-api.example.com')).toBe('other');
    // A look-alike suffix is not the service.
    expect(classifyTarget('evilgithub.com')).toBe('other');
  });

  it('treats loopback, private and single-label hosts as internal', () => {
    for (const host of ['localhost', '127.0.0.1', '10.0.0.4', '192.168.1.2', '::1', 'postgres'])
      expect(classifyTarget(host)).toBe('internal');
    expect(classifyTarget('8.8.8.8')).toBe('other');
  });
});

describe('ExternalCallObserver', () => {
  it('counts fetch calls with their cause, status and rate limit', async () => {
    await withExternalCause('github:session-status', async () => {
      await (await fetch(`${base}/limited`)).text();
    });
    await (await fetch(`${base}/missing`)).text();
    expect(observed).toEqual([
      expect.objectContaining({
        target: 'internal',
        cause: 'github:session-status',
        method: 'GET',
        status: 200,
        rateLimit: { remaining: 4812, limit: 5000 },
      }),
      expect.objectContaining({ cause: 'background', status: 404, rateLimit: null }),
    ]);
  });

  // GitHub's search bucket holds 30 a minute; reported as the GitHub quota it
  // would claim the shared REST budget is nearly spent.
  it('takes the rate limit only from the shared core bucket', async () => {
    await (await fetch(`${base}/search`)).text();
    expect(observed[0]?.rateLimit).toBeNull();
  });

  // A poller started by a request keeps its async context forever; after the
  // answer it must not keep crediting (and holding on to) that request.
  it('stops crediting a request once it has been answered', async () => {
    const request = createCause('GET /projects/:id');
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    let poll: Promise<void> | undefined;
    await runInCause(request, async () => {
      await withExternalCause('github:discovery', async () => {
        await (await fetch(`${base}/a`)).text();
        // A continuation keeps the context it was created in, like a timer.
        poll = gate.then(async () => {
          await (await fetch(`${base}/b`)).text();
        });
      });
    });
    request.ended = true;
    openGate();
    await poll;
    expect(request.calls).toBe(1);
    expect(observed.map((call) => call.cause)).toEqual(['github:discovery', 'github:discovery']);
  });

  it('counts node:http requests too', async () => {
    await new Promise<void>((resolve) =>
      get(`${base}/plain`, (response) => {
        response.resume();
        response.on('end', resolve);
      }),
    );
    expect(observed).toEqual([expect.objectContaining({ method: 'GET', status: 200 })]);
  });

  // A caller that reads the same resource again right away wastes quota; that
  // is what the duplicate count is meant to expose.
  it('marks the same read repeated within moments as a duplicate', async () => {
    for (let index = 0; index < 3; index += 1) await (await fetch(`${base}/same`)).text();
    await (await fetch(`${base}/other`)).text();
    await (await fetch(`${base}/same`, { method: 'POST' })).text();
    expect(observed.map((call) => call.duplicate)).toEqual([false, true, true, false, false]);
  });

  it('counts nothing while inactive', async () => {
    observer.setActive(false);
    await (await fetch(`${base}/limited`)).text();
    expect(observed).toEqual([]);
  });
});

// A cause alone cannot say whether its GitHub quota goes to pull request
// lists, check runs or commit statuses, so which reads to make less often.
// The kind comes from a closed set: no owner, repository, number or hash.
describe('githubEndpoint', () => {
  it('names the kind of REST endpoint and nothing that identifies it', () => {
    const kinds = Object.fromEntries(
      [
        '/repos/acme/app/pulls?head=acme:feat&state=all',
        '/repos/acme/app/pulls/42',
        '/repos/acme/app/pulls/42/files?page=2',
        '/repos/acme/app/pulls/42/requested_reviewers',
        '/repos/acme/app/commits/abc123/check-runs?per_page=100',
        '/repos/acme/app/commits/abc123/status',
        '/repos/acme/app/actions/runs?created=%3E%3D2026-11-24',
        '/repos/acme/app/actions/workflows',
        '/repos/acme/app',
        '/repos/acme/app/issues?state=open',
        '/installation/repositories',
        '/graphql',
        '/user',
      ].map((path) => [path, githubEndpoint(path)]),
    );
    expect(Object.values(kinds)).toEqual([
      'pulls',
      'pull',
      'pull/files',
      'pull/other',
      'check-runs',
      'commit-status',
      'actions-runs',
      'actions',
      'repository',
      'issues',
      'installation',
      'graphql',
      'other',
    ]);
    for (const kind of Object.values(kinds)) expect(kind).not.toMatch(/acme|app\b|42|abc123/u);
  });

  it('labels GitHub calls the observer sees, and only those', () => {
    const request = { origin: 'https://api.github.com', method: 'GET', path: '/repos/a/b/pulls' };
    diagnostics.channel('undici:request:create').publish({ request });
    diagnostics
      .channel('undici:request:headers')
      .publish({ request, response: { statusCode: 304, headers: [] } });
    const other = { origin: 'https://example.com', method: 'GET', path: '/repos/a/b/pulls' };
    diagnostics.channel('undici:request:create').publish({ request: other });
    diagnostics
      .channel('undici:request:headers')
      .publish({ request: other, response: { statusCode: 200, headers: [] } });
    expect(observed.map(({ target, endpoint, status }) => ({ target, endpoint, status }))).toEqual([
      { target: 'github', endpoint: 'pulls', status: 304 },
      { target: 'other', endpoint: undefined, status: 200 },
    ]);
  });
});
