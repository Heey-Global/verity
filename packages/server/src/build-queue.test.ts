import { it, expect } from 'vitest';
import { BuildQueue } from './build-queue.js';

it('removes only the cancelled waiter and recomputes position and total', async () => {
  const queue = new BuildQueue();
  const controller = new AbortController();
  const second = queue.enqueue('two', controller.signal);
  const third = queue.enqueue('three');
  expect(queue.position('three')).toEqual({ position: 3, total: 3 });
  controller.abort();
  await expect(second).rejects.toThrow('stopped by request');
  expect(queue.position('three')).toEqual({ position: 2, total: 2 });
  queue.shift()?.();
  await third;
  expect(queue.length).toBe(0);
});
