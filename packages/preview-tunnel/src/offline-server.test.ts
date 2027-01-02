import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { startOfflinePreviewServer } from './offline-server.js';

it('serves an uncached offline page for every path without a sandbox target', async () => {
  const server = await startOfflinePreviewServer();
  try {
    const response = await fetch(`${server.origin}/a/deep/link`);
    expect(response.status).toBe(503);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.text()).toContain('Currently offline');
  } finally {
    await server.close();
  }
});

describe('a visit to a stopped preview', () => {
  const verity = async (answer: unknown, status = 200) => {
    const seen: Array<string | undefined> = [];
    const server = createServer((request, response) => {
      seen.push(request.headers.authorization);
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(answer));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const offline = await startOfflinePreviewServer({
      url: `http://127.0.0.1:${String(port)}/wake`,
      token: 'connector-token',
    });
    return {
      seen,
      origin: offline.origin,
      close: async () => {
        await offline.close();
        await new Promise((resolve) => server.close(resolve));
      },
    };
  };

  it('asks Verity with the connector credential and reloads while it starts', async () => {
    const preview = await verity({ starting: true });
    try {
      const page = await (await fetch(`${preview.origin}/cart`)).text();
      expect(page).toContain('Starting…');
      expect(page).toContain('http-equiv="refresh"');
      expect(preview.seen).toEqual(['Bearer connector-token']);
      // A query may hold a credential; reloading would repeat it.
      expect(await (await fetch(`${preview.origin}/cart?key=1`)).text()).not.toContain(
        'http-equiv="refresh"',
      );
    } finally {
      await preview.close();
    }
  });

  it('does not take a tab left open for a visit', async () => {
    const preview = await verity({ starting: true });
    try {
      await fetch(preview.origin, { headers: { accept: 'text/x-vite-ping' } });
      await new Promise((resolve, reject) => {
        httpRequest(preview.origin, { headers: { connection: 'Upgrade', upgrade: 'websocket' } })
          .on('response', (response) => resolve(response.resume()))
          .on('error', reject)
          .end();
      });
      expect(preview.seen).toEqual([]);
    } finally {
      await preview.close();
    }
  });

  it.each([
    [{ starting: false }, 200],
    [{ starting: true }, 401],
  ])('stays offline when Verity answers %j with %i', async (answer, status) => {
    const preview = await verity(answer, status);
    try {
      expect(await (await fetch(preview.origin)).text()).toContain('Currently offline');
    } finally {
      await preview.close();
    }
  });
});
