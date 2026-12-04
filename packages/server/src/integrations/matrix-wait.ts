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
        const deadline = Date.now() + seconds * 1000;
        let body = await read();
        // A wake can be spurious, e.g. a repeated discovery that changed
        // nothing: keep holding while the answer is unchanged and nothing is due.
        for (;;) {
          if (closed || !holdsJson(request, body)) return body;
          if (changed) {
            // The read may predate the change: read again before answering.
            if (Date.now() >= deadline) return body;
            changed = false;
            body = await read();
            continue;
          }
          const due = await store.outbound.nextClaimAt(accountId);
          const ms = Math.min(deadline, due ? due.getTime() : Infinity) - Date.now();
          const socket = request.raw.socket;
          if (ms <= 0 || closed || socket?.destroyed) return body;
          if (changed) continue;
          let timedOut = false;
          await new Promise<void>((resolve) => {
            const done = () => {
              clearTimeout(timer);
              socket?.off('close', done);
              waiting.delete(done);
              resolve();
            };
            const timer = setTimeout(() => {
              timedOut = true;
              done();
            }, ms);
            socket?.once('close', done);
            waiting.add(done);
            wake = done;
          });
          wake = undefined;
          if (timedOut || closed || socket?.destroyed) return await read();
        }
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
