import type { VerityClient } from '@verity/mobile';
import { act, renderHook } from '@testing-library/react-native';

import { useSandboxCapabilities } from './useSandboxCapabilities';

const clientWith = (getHealth: jest.Mock) => ({ getHealth }) as unknown as VerityClient;
const advance = (ms: number) => act(async () => jest.advanceTimersByTimeAsync(ms));

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

// A failed request used to count as "unsupported": Rebuild was missing without
// a hint until the screen was opened again.
it('asks again after failures until the server answers, then stops', async () => {
  const getHealth = jest
    .fn()
    .mockRejectedValueOnce(new Error('offline'))
    .mockRejectedValueOnce(new Error('503'))
    .mockResolvedValue({
      status: 'ok',
      imageRebuildSupported: true,
      sandboxServiceInterruptionSupported: true,
    });
  const client = clientWith(getHealth);
  const { result } = await renderHook(() => useSandboxCapabilities(client));
  await advance(0);
  expect(result.current.rebuildSupported).toBe(false);

  await advance(60_000);
  expect(result.current).toEqual({ rebuildSupported: true, interruptionSupported: true });
  expect(getHealth).toHaveBeenCalledTimes(3);
});

it('takes a missing capability as the answer of an older server', async () => {
  const getHealth = jest.fn().mockResolvedValue({ status: 'ok' });
  const client = clientWith(getHealth);
  const { result } = await renderHook(() => useSandboxCapabilities(client));
  await advance(300_000);
  expect(result.current.rebuildSupported).toBe(false);
  expect(getHealth).toHaveBeenCalledTimes(1);
});

it('slows down while the server stays away and stops with the screen', async () => {
  const getHealth = jest.fn().mockRejectedValue(new Error('offline'));
  const client = clientWith(getHealth);
  const { unmount } = await renderHook(() => useSandboxCapabilities(client));
  await advance(300_000);
  const calls = getHealth.mock.calls.length;
  expect(calls).toBeGreaterThan(5);
  expect(calls).toBeLessThan(20);

  await unmount();
  await advance(300_000);
  expect(getHealth).toHaveBeenCalledTimes(calls);
});
