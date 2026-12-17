import { afterEach, describe, expect, it, vi } from 'vitest';
import { smokeStandbyMirror } from './smoke-standby.js';

describe('live smoke standby relay', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  it('requires a new socket receipt after retirement clears and repeats the same request', () => {
    vi.useFakeTimers({ now: 1000 });
    const publish = vi.fn();
    const { exchange, mirror } = smokeStandbyMirror(publish);
    const id = 'generation-1';
    exchange.request(id, 'quiesced');
    vi.setSystemTime(1500);
    const old = 'standby-ack generation-1 quiesced quiesced 1200';
    mirror(old);
    expect(exchange.acknowledgedAt?.(id)).toBe(1200);
    exchange.discard();
    exchange.request(id, 'quiesced');
    expect(publish).toHaveBeenCalledTimes(2);
    vi.setSystemTime(2000);
    mirror(
      [
        old,
        'standby-ack generation-1 quiesced quiesced 1500',
        'standby-ack generation-2 quiesced quiesced 1600',
        'standby-ack generation-1 serving quiesced 1600',
        'standby-ack generation-1 quiesced serving 1600',
        'standby-ack generation-1 quiesced quiesced 2100',
        'standby-state generation-1 quiesced quiesced',
      ].join('\n'),
    );
    expect(exchange.acknowledged(id)).toBeNull();
    expect(exchange.acknowledgedAt?.(id)).toBeUndefined();
    mirror(old + '\nstandby-ack generation-1 quiesced quiesced 1900\n');
    mirror(old);
    expect(exchange.acknowledged(id)).toBe('quiesced');
    expect(exchange.acknowledgedAt?.(id)).toBe(1900);
    expect(exchange.acknowledgedAt?.('generation-2')).toBeUndefined();
    exchange.request(id, 'serving');
    expect(exchange.acknowledged(id)).toBeNull();
    expect(exchange.acknowledgedAt?.(id)).toBeUndefined();
  });
});
