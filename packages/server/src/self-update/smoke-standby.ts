import type { StandbyDirective, StandbyExchange } from './standby-directive.js';

export const SMOKE_ACK = 'standby-ack';

type Request = { operationId: string; directive: StandbyDirective };

// The relay and driver share the Docker host's wall clock. Only the socket
// receipt time counts. Docker log reads can repeat or finish out of order.
export function smokeStandbyMirror(publish: (request: Request) => void) {
  let asked: Request | undefined;
  let after = 0;
  let received: number | undefined;
  const exchange: StandbyExchange = {
    request(operationId, directive) {
      if (asked?.operationId !== operationId || asked.directive !== directive) {
        received = undefined;
        after = Date.now();
      }
      asked = { operationId, directive };
      publish(asked);
    },
    requested: (id) => (asked?.operationId === id ? asked.directive : null),
    acknowledged: (id) =>
      asked?.operationId === id && received !== undefined ? asked.directive : null,
    acknowledgedAt: (id) => (asked?.operationId === id ? received : undefined),
    // Only the relay receives acknowledgements from the real Server.
    acknowledge: () => undefined,
    discard() {
      asked = undefined;
      received = undefined;
    },
  };
  function mirror(logs: string) {
    if (!asked) return;
    const now = Date.now();
    for (const line of logs.split('\n')) {
      const [prefix, id, requested, answer, timestamp, ...extra] = line.trim().split(' ');
      const at = Number(timestamp);
      if (
        prefix === SMOKE_ACK &&
        id === asked.operationId &&
        requested === asked.directive &&
        answer === requested &&
        !extra.length &&
        Number.isSafeInteger(at) &&
        at > after &&
        at <= now &&
        (received === undefined || at > received)
      )
        received = at;
    }
  }
  return { exchange, mirror };
}

/**
 * An exchange that carries the quiesce and swallows every request to serve
 * again — the standby whose resume does not land inside the window.
 *
 * The Server is real and quiesced for real; what fails is the half of the
 * exchange that would have told it to come back. That is one of the three
 * reasons {@link awaitStandby} resolves `false`, and the only one whose Server
 * is still alive when it does: a directive that never arrives, an
 * acknowledgement lost on the way, and a Server too slow to answer are the same
 * event to a cutover, and it must act on the container in all three.
 *
 * `requested` deliberately keeps reporting the quiesce. That is what the Updater
 * would still be holding — nothing withdrew it — and it is what makes the
 * cutover treat "running" as inconclusive rather than as proof the old Server
 * can take traffic again.
 */
export function withheldServing(exchange: StandbyExchange): StandbyExchange {
  return {
    ...exchange,
    request: (operationId, directive) => {
      if (directive !== 'serving') exchange.request(operationId, directive);
    },
  };
}
