import { describe, expect, it } from 'vitest';
import { createDockerClient } from './docker.js';

/** A Docker client whose daemon answers every request with one reply, and records the requests. */
function client(status: number, body: unknown) {
  const requests: Array<{ url: string; method: string | undefined; body: unknown }> = [];
  const docker = createDockerClient({
    baseUrl: 'http://127.0.0.1:9234/v1.41',
    fetch: async (url, init) => {
      requests.push({
        url,
        method: init?.method,
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      });
      return {
        ok: status < 300,
        status,
        json: async () => body,
        text: async () => JSON.stringify(body),
      };
    },
  });
  return { docker, requests };
}

describe('createReviewNetwork', () => {
  const name = 'verity-review-net-0f8e3c1a';
  const labels = { 'verity.component': 'code-review', 'verity.code-review': 'r1' };

  it('creates the network internal and without a host address on it', async () => {
    const id = 'c'.repeat(64);
    const { docker, requests } = client(201, { Id: id });
    expect(await docker.createReviewNetwork!(name, labels)).toEqual({ id });
    expect(requests).toEqual([
      {
        url: 'http://127.0.0.1:9234/v1.41/networks/create',
        method: 'POST',
        body: {
          Name: name,
          Driver: 'bridge',
          CheckDuplicate: true,
          Internal: true,
          // Without it the host keeps the bridge's gateway address, and the
          // reviewer reaches every host service listening on all addresses.
          Options: { 'com.docker.network.bridge.gateway_mode_ipv4': 'isolated' },
          Labels: labels,
        },
      },
    ]);
  });

  it('never adopts an existing network, and creates none under another name', async () => {
    await expect(
      client(409, { message: 'exists' }).docker.createReviewNetwork!(name, labels),
    ).rejects.toThrow();
    const { docker, requests } = client(201, { Id: 'c'.repeat(64) });
    await expect(docker.createReviewNetwork!('verity-proj-p', labels)).rejects.toThrow(
      'Invalid review network',
    );
    expect(requests).toEqual([]);
    await expect(
      client(201, { Id: 'not-an-id' }).docker.createReviewNetwork!(name, labels),
    ).rejects.toThrow('Invalid review network identity');
  });
});
