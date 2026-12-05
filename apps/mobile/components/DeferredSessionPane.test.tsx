import { act, render } from '@testing-library/react-native';
import { Text, View } from 'react-native';
import { DeferredSessionPane } from './DeferredSessionPane';

let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
beforeEach(() => {
  frames = new Map();
  nextFrame = 0;
  jest.spyOn(global, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  jest.spyOn(global, 'cancelAnimationFrame').mockImplementation((id) => {
    if (id != null) frames.delete(id);
  });
});
afterEach(() => jest.restoreAllMocks());
async function frame() {
  await act(() => {
    const pending = [...frames.values()];
    frames.clear();
    pending.forEach((callback) => callback(0));
  });
}

it('renders selection feedback before invoking the expensive child', async () => {
  const mount = jest.fn();
  function Chat() {
    mount();
    return <Text>Chat</Text>;
  }
  const screen = await render(
    <DeferredSessionPane fallback={<Text>Loading selected session</Text>}>
      <Chat />
    </DeferredSessionPane>,
  );
  expect(screen.getByText('Loading selected session')).toBeTruthy();
  expect(mount).not.toHaveBeenCalled();
  await frame();
  expect(mount).not.toHaveBeenCalled();
  await frame();
  expect(screen.getByText('Chat')).toBeTruthy();
});

it('replaces old content and cancels superseded mounts during rapid switches', async () => {
  const mount = jest.fn();
  function Chat({ id }: { id: string }) {
    mount(id);
    return <Text>{id}</Text>;
  }
  const pane = (id: string) => (
    <View>
      <DeferredSessionPane key={id} fallback={<Text>Loading {id}</Text>}>
        <Chat id={id} />
      </DeferredSessionPane>
    </View>
  );
  const screen = await render(pane('a'));
  await frame();
  await frame();
  await screen.rerender(pane('b'));
  expect(screen.queryByText('a')).toBeNull();
  await frame();
  const stale = [...frames.values()];
  await screen.rerender(pane('c'));
  await act(() => stale.forEach((callback) => callback(0)));
  expect(screen.getByText('Loading c')).toBeTruthy();
  await frame();
  await frame();
  expect(screen.getByText('c')).toBeTruthy();
  expect(mount).not.toHaveBeenCalledWith('b');
  await screen.rerender(pane('d'));
  await screen.unmount();
  expect(frames.size).toBe(0);
});

it('records the deferred frame and commit milestones in order', async () => {
  const core = require('@verity/mobile');
  const trace = core.beginSessionSwitch('pane-timing');
  const screen = await render(
    <DeferredSessionPane sessionId="pane-timing" fallback={<Text>Loading</Text>}>
      <Text>Chat</Text>
    </DeferredSessionPane>,
  );
  expect(trace.phases.map((p: { phase: string }) => p.phase)).toContain('deferred-pane-effect');
  await frame();
  expect(trace.phases.map((p: { phase: string }) => p.phase)).toContain(
    'deferred-pane-first-frame',
  );
  await frame();
  expect(trace.phases.map((p: { phase: string }) => p.phase)).toEqual(
    expect.arrayContaining([
      'deferred-pane-second-frame',
      'deferred-pane-ready-dispatch',
      'deferred-pane-ready-commit',
    ]),
  );
  await screen.unmount();
});

it('does not put an old pane commit on a replacement switch', async () => {
  const core = require('@verity/mobile');
  core.beginSessionSwitch('replacement-timing');
  const screen = await render(
    <DeferredSessionPane sessionId="replacement-timing" fallback={<Text>Loading</Text>}>
      <Text>Chat</Text>
    </DeferredSessionPane>,
  );
  await frame();
  const replacement = core.beginSessionSwitch('replacement-timing');
  await frame();
  expect(screen.getByText('Chat')).toBeTruthy();
  expect(replacement.phases.map((p: { phase: string }) => p.phase)).not.toContain(
    'deferred-pane-ready-commit',
  );
  await screen.unmount();
});
