import { setTimeout as sleep } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { ProcessSampler } from './process-sampler.js';

async function busy(ms: number): Promise<void> {
  // Blocks the loop between ticks so the histogram has delays to record.
  for (let i = 0; i < 3; i++) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      // spin
    }
    await sleep(25);
  }
}

it('keeps the event-loop delay of an ended span for the next report', async () => {
  const sampler = new ProcessSampler();
  sampler.setActive(true);
  await busy(30);
  // The report usually comes after the window that measured it has ended;
  // forgetting here would leave every such report without the loop delay.
  sampler.setActive(false);
  expect(sampler.sample().eventLoopDelayMs).not.toBeNull();

  sampler.setActive(false, false);
  expect(sampler.sample().eventLoopDelayMs).toBeNull();
});

it('starts a new span from an empty histogram', async () => {
  const sampler = new ProcessSampler();
  sampler.setActive(true);
  await busy(30);
  sampler.setActive(false);
  sampler.setActive(true);
  expect(sampler.sample().eventLoopDelayMs).toBeNull();
  sampler.setActive(false, false);
});
