import { expect, it } from 'vitest';
import { createNetworkShareTransfers } from './network-share-transfers.js';
import {
  projectTransportSignal,
  withProjectTransportAuthority,
} from './project-transport-authority.js';

it('survives the initiating call, deduplicates retries, and is cancellable only by its owner', async () => {
  const transfers = createNetworkShareTransfers();
  const request = new AbortController();
  const generation = new AbortController();
  const start = () =>
    withProjectTransportAuthority(
      {
        projectId: 'p',
        userId: 'u',
        projectDefault: true,
        containerGeneration: 'g',
        signal: request.signal,
        continuationSignal: generation.signal,
        authorize: async () => {},
      },
      async () =>
        transfers.start(
          'owner',
          'request-id',
          (signal) =>
            new Promise((_resolve, reject) => {
              const scoped = projectTransportSignal(signal);
              if (scoped.aborted) reject(new Error('Transfer stopped', { cause: scoped.reason }));
              else
                scoped.addEventListener(
                  'abort',
                  () => reject(new Error('Transfer stopped', { cause: scoped.reason })),
                  { once: true },
                );
            }),
        ),
    );
  const first = await start();
  expect(await start()).toEqual(first);
  request.abort();
  expect(transfers.status('owner', first.transferId, false).status).toBe('running');
  expect(() => transfers.status('another-owner', first.transferId, true)).toThrow('No such');
  transfers.status('owner', first.transferId, true);
  await expect
    .poll(() => transfers.status('owner', first.transferId, false).status)
    .toBe('cancelled');
});
