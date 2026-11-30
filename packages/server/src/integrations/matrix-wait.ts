import type { FastifyRequest } from 'fastify';
import type { IntegrationStore } from '@verity/store';
import { holdsJson } from '../conditional-json.js';

/** Longest a connector's bindings read is held open; below the common
 * 60-second idle timeout of proxies between the connector and Verity. */
export const MAX_BINDINGS_WAIT_SECONDS = 55;

/** Response header that tells a connector this server holds its reads. A
 * connector that does not see it falls back to asking at a fixed interval. */
export const BINDINGS_WAIT_HEADER = 'x-verity-bindings-wait';

type WaitStore = Pick<IntegrationStore, 'onChange'> & {
  outbound: Pick<IntegrationStore['outbound'], 'nextClaimAt'>;
};

/**
 * Holds a connector's bindings read while its answer would be unchanged, so
 * the connector learns of new work when it happens instead of by asking every
 * few seconds. The read ends when the store announces a change for the
 * account, when an outbound message becomes due, when the wait runs out, when
 * the connector disconnects or when the server shuts down.
 */
export function createBindingsWaits(store: WaitStore) {
  const waiting = new Set<() => void>();
  let closed = false;
  return {
    async read<T>(
      request: FastifyRequest,
      accountId: string,
      seconds: number,
      read: () => Promise<T>,
    ): Promise<T> {
      let wake: (() => void) | undefined;
      let changed = false;
      // Subscribe before reading: a change between the read and the wait
      // would otherwise go unseen until the wait times out.
      const stop = store.onChange((account) => {
        if (account !== accountId) return;
        changed = true;
        wake?.();
      });
      try {
        const body = await read();
        if (closed || changed || !holdsJson(request, body)) return body;
        const due = await store.outbound.nextClaimAt(accountId);
        const ms = Math.min(seconds * 1000, due ? due.getTime() - Date.now() : Infinity);
        const socket = request.raw.socket;
        if (ms <= 0 || changed || closed || socket?.destroyed) return body;
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            socket?.off('close', done);
            waiting.delete(done);
            resolve();
          };
          const timer = setTimeout(done, ms);
          socket?.once('close', done);
          waiting.add(done);
          wake = done;
        });
        return await read();
      } finally {
        stop();
      }
    },
    /** Ends every held read, so shutdown does not wait for them. */
    close(): void {
      closed = true;
      for (const done of [...waiting]) done();
    },
  };
}
