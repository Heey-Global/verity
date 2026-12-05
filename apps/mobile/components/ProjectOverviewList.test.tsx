import { getNativeHost } from '../__tests__/support/nativeHosts';
import { act, render } from '@testing-library/react-native';
import { Text } from 'react-native';

import { ProjectOverviewList } from './ProjectOverviewList';
import { PROJECT_SESSIONS_COLLAPSE_DURATION_MS } from './ProjectSessionsCollapse';

const items = [{ id: 'a' }, { id: 'b' }];

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

function content(draggingProjectId: string | null, onRefresh = jest.fn()) {
  return (
    <ProjectOverviewList
      data={items}
      renderItem={({ item }) => <Text>{item.id}</Text>}
      draggingProjectId={draggingProjectId}
      refreshing={false}
      onRefresh={onRefresh}
    />
  );
}

// A transform-driven drag combined with native anchoring scrolls the list to a
// blank area; a refresh control unmounted mid-gesture shifts the content inset.
it('keeps the refresh control mounted and anchoring off from pickup until the groups unfold', async () => {
  const onRefresh = jest.fn();
  const view = await render(content(null, onRefresh));
  const list = () => getNativeHost(view, 'RCTScrollView').props;
  expect(list().maintainVisibleContentPosition).toEqual({ minIndexForVisible: 0 });
  expect(list().scrollEnabled).toBe(true);
  expect(list().disableVirtualization).toBeUndefined();
  const staleRefresh = getNativeHost(view, 'RCTScrollView').props.refreshControl.props.onRefresh;
  await act(() => staleRefresh());
  expect(onRefresh).toHaveBeenCalledTimes(1);

  await view.rerender(content('a', onRefresh));
  const expectLocked = () => {
    expect(list().maintainVisibleContentPosition).toBeUndefined();
    expect(list().scrollEnabled).toBe(false);
    expect(list().disableVirtualization).toBeUndefined();
    expect(list().removeClippedSubviews).toBe(false);
    expect(getNativeHost(view, 'RCTScrollView').props.refreshControl.props.enabled).toBe(false);
  };
  expectLocked();
  await act(() => staleRefresh());
  expect(onRefresh).toHaveBeenCalledTimes(1);

  await view.rerender(content(null, onRefresh));
  expectLocked();
  await act(() => jest.advanceTimersByTime(PROJECT_SESSIONS_COLLAPSE_DURATION_MS));
  expectLocked();
  await act(() => jest.advanceTimersByTime(40));
  expect(list().maintainVisibleContentPosition).toEqual({ minIndexForVisible: 0 });
  expect(list().scrollEnabled).toBe(true);
  expect(list().disableVirtualization).toBeUndefined();
  expect(list().removeClippedSubviews).toBe(true);
  expect(getNativeHost(view, 'RCTScrollView').props.refreshControl.props.enabled).toBe(true);
  await act(() => getNativeHost(view, 'RCTScrollView').props.refreshControl.props.onRefresh());
  expect(onRefresh).toHaveBeenCalledTimes(2);
});

it('cancels an old unlock when another drag starts during unfolding', async () => {
  const view = await render(content('a'));
  await view.rerender(content(null));
  await act(() => jest.advanceTimersByTime(100));
  await view.rerender(content('b'));
  await act(() => jest.advanceTimersByTime(500));
  expect(getNativeHost(view, 'RCTScrollView').props.scrollEnabled).toBe(false);
  await view.rerender(content(null));
  await act(() => jest.advanceTimersByTime(PROJECT_SESSIONS_COLLAPSE_DURATION_MS + 39));
  expect(getNativeHost(view, 'RCTScrollView').props.scrollEnabled).toBe(false);
  await act(() => jest.advanceTimersByTime(1));
  expect(getNativeHost(view, 'RCTScrollView').props.scrollEnabled).toBe(true);
});

it('unlocks project cards immediately after drop without waiting for an unfold', async () => {
  const view = await render(
    <ProjectOverviewList {...content('a').props} settleAfterDrag={false} />,
  );
  expect(getNativeHost(view, 'RCTScrollView').props.scrollEnabled).toBe(false);
  await view.rerender(<ProjectOverviewList {...content(null).props} settleAfterDrag={false} />);
  expect(getNativeHost(view, 'RCTScrollView').props.scrollEnabled).toBe(true);
  expect(getNativeHost(view, 'RCTScrollView').props.refreshControl.props.enabled).toBe(true);
});
