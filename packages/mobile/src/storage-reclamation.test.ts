import { expect, it, vi } from 'vitest';
import { VerityClient } from './api.js';
it('uses authenticated parameter-free maintenance requests and validates results', async () => {
  const status = {
    supported: true,
    state: 'idle',
    startedAt: null,
    completedAt: null,
    error: null,
    result: null,
    nativePending: false,
    nativeBuildkit: null,
  };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(async () => new Response(JSON.stringify(status)));
  const api = new VerityClient({
    baseUrl: 'https://core.example',
    fetch,
    getToken: () => 'paired-token',
  });
  await expect(api.getStorageReclamation()).resolves.toEqual(status);
  await expect(api.reclaimStorage()).resolves.toEqual(status);
  expect(
    fetch.mock.calls.map(([url, init]) => [
      (url as string).replace('https://core.example', ''),
      init?.method,
      init?.body,
    ]),
  ).toEqual([
    ['/settings/storage/reclamation', 'GET', undefined],
    ['/settings/storage/reclamation', 'POST', undefined],
  ]);
  fetch.mockResolvedValueOnce(new Response('{}'));
  await expect(api.getStorageReclamation()).rejects.toThrow();
});

it('reads and changes the checkout cleanup mode', async () => {
  const none = { count: 0, bytes: 0, unmeasured: 0 };
  const status = {
    mode: 'remove',
    observedAt: null,
    complete: false,
    eligible: none,
    kept: [{ ...none, reason: 'recent' }],
    removed: { ...none, lastAt: null },
    copies: { count: 0, nextDeletionAt: null },
    unchangedDays: 30,
    copyDays: 14,
  };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(async () => new Response(JSON.stringify(status)));
  const api = new VerityClient({ baseUrl: 'https://core.example', fetch });
  await expect(api.getCheckoutCleanup()).resolves.toEqual(status);
  await expect(api.setCheckoutCleanup('remove')).resolves.toEqual(status);
  expect(fetch.mock.calls.map(([, init]) => [init?.method, init?.body])).toEqual([
    ['GET', undefined],
    ['PUT', '{"mode":"remove"}'],
  ]);
});
