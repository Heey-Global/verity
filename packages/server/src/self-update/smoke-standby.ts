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
