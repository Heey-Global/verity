import {
  checkoutCleanupSchema,
  storageReclamationActionSchema,
  type CheckoutCleanup,
  type CheckoutCleanupMode,
  type StorageReclamationAction,
} from '@verity/events';

import type { TransportRequestInit } from './api.js';

export function storageClient(
  request: (path: string, init: TransportRequestInit) => Promise<Response>,
) {
  const reclamation = async (method: string): Promise<StorageReclamationAction> =>
    storageReclamationActionSchema.parse(
      await (await request('/settings/storage/reclamation', { method })).json(),
    );
  const cleanup = async (init: TransportRequestInit): Promise<CheckoutCleanup> =>
    checkoutCleanupSchema.parse(
      await (await request('/settings/storage/checkout-cleanup', init)).json(),
    );
  return {
    getStorageReclamation: () => reclamation('GET'),
    reclaimStorage: () => reclamation('POST'),
    getCheckoutCleanup: () => cleanup({ method: 'GET' }),
    setCheckoutCleanup: (mode: CheckoutCleanupMode) =>
      cleanup({
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode }),
      }),
  };
}
