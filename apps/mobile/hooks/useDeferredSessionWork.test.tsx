import { act, renderHook } from '@testing-library/react-native';
import { useDeferredSessionWork } from './useDeferredSessionWork';

it('waits for readiness and a frame opportunity, and rejects stale switch callbacks', async () => {
  let next = 0;
  const frames = new Map<number, FrameRequestCallback>();
  jest.spyOn(global, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.set(++next, callback);
    return next;
  });
  jest.spyOn(global, 'cancelAnimationFrame').mockImplementation((id) => {
    if (id != null) frames.delete(id);
  });
  const frame = async () =>
    await act(() => {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach((callback) => callback(0));
    });
  try {
    const hook = await renderHook(
      ({ id, ready }: { id: string; ready: boolean }) => useDeferredSessionWork(id, ready),
      {
        initialProps: { id: 'a', ready: false },
      },
    );
    expect(frames.size).toBe(0);
    await hook.rerender({ id: 'a', ready: true });
    expect(hook.result.current).toBe(false);
    await frame();
    expect(hook.result.current).toBe(false);
    await frame();
    expect(hook.result.current).toBe(true);
    await hook.rerender({ id: 'b', ready: true });
    await frame();
    const stale = [...frames.values()];
    await hook.rerender({ id: 'a', ready: true });
    await act(() => stale.forEach((callback) => callback(0)));
    expect(hook.result.current).toBe(false);
    await frame();
    await frame();
    expect(hook.result.current).toBe(true);
    await hook.rerender({ id: 'c', ready: true });
    await hook.unmount();
    expect(frames.size).toBe(0);
  } finally {
    jest.restoreAllMocks();
  }
});
