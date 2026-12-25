import { lstatSync } from 'node:fs';
import type { EventStore } from '@verity/store';

// Keep the cancellation handle until the session insert commits. A failed
// rollback with a surviving directory must retain its recovery claim.
export function allocation(
  store: Pick<EventStore, 'reserveCheckout'>,
  sessionId: string,
  project: () => string | null,
) {
  let cancel: Awaited<ReturnType<EventStore['reserveCheckout']>> | undefined;
  let reserved: string | undefined;
  const reserve = async (path: string) => {
    cancel = await store.reserveCheckout(
      path,
      sessionId,
      project(),
      () => !lstatSync(path, { throwIfNoEntry: false }),
    );
    reserved = path;
    return cancel;
  };
  return Object.assign(reserve, {
    failed: async (path: string) => {
      if (reserved === path)
        await cancel?.(() => !lstatSync(path, { throwIfNoEntry: false })).catch(() => undefined);
    },
  });
}
