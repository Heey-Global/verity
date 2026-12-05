jest.mock('../ui/SwipeActions', () => {
  const actual = jest.requireActual<typeof import('../ui/SwipeActions')>('../ui/SwipeActions');
  const { View } = require('react-native');
  return {
    ...actual,
    SwipeActionLane: (props: Parameters<typeof actual.SwipeActionLane>[0]) => (
      <View testID="swipe-lane" actions={props.actions}>
        <actual.SwipeActionLane {...props} />
      </View>
    ),
  };
});
import { getNativeHost } from '../../__tests__/support/nativeHosts';
import { useEffect, useState } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { AccessibilityInfo, Platform, Pressable, Text, TextInput } from 'react-native';

import { bindFileRowShortcuts, FileRowActions } from './FileRowActions';

jest.mock('react-native-gesture-handler/ReanimatedSwipeable', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: React.forwardRef(
      (
        props: { children: React.ReactNode; renderRightActions: () => React.ReactNode },
        _ref: unknown,
      ) =>
        React.createElement(
          View,
          { testID: 'file-swipeable', swipeProps: props },
          props.children,
          props.renderRightActions(),
        ),
    ),
  };
});

const row = (
  <Pressable accessibilityLabel="Open notes">
    <Text>notes</Text>
  </Pressable>
);

beforeEach(() => {
  jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(false);
});
afterEach(() => jest.restoreAllMocks());

it('requires choosing Delete after revealing actions, even after a full swipe', async () => {
  const remove = jest.fn();
  const view = await render(
    <FileRowActions label="notes" onDelete={remove}>
      {row}
    </FileRowActions>,
  );
  await act(async () => {});
  const swipe = view.getByTestId('file-swipeable');
  expect(swipe.props.swipeProps.onSwipeableOpen).toBeUndefined();
  expect(swipe.props.swipeProps.onSwipeableWillOpen).toBeUndefined();
  expect(swipe.props.swipeProps.overshootRight).toBe(false);
  expect(remove).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Delete' }));
  expect(remove).toHaveBeenCalledTimes(1);
});

it('reveals its actions in the session row lanes, Delete outermost', async () => {
  // A row drawn with its own buttons looks fine in every test of its own; only
  // the shared lane keeps file rows looking like session rows.
  const rename = jest.fn();
  const remove = jest.fn();
  const view = await render(
    <FileRowActions label="notes" onRename={rename} onDelete={remove}>
      {row}
    </FileRowActions>,
  );
  await act(async () => {});
  const actions = view.getByTestId('swipe-lane').props.actions as Array<{
    label: string;
    tone: string;
  }>;
  expect(actions.map(({ label, tone }) => [label, tone])).toEqual([
    ['Rename', 'action'],
    ['Delete', 'destructive'],
  ]);
  await fireEvent.press(screen.getByRole('button', { name: 'Rename' }));
  expect(rename).toHaveBeenCalledTimes(1);
  expect(remove).not.toHaveBeenCalled();
});

it('offers Rename in the menu, ahead of Delete', async () => {
  jest.replaceProperty(Platform, 'OS', 'web');
  jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(true);
  const rename = jest.fn();
  await render(
    <FileRowActions label="notes" onRename={rename} onDelete={jest.fn()}>
      {row}
    </FileRowActions>,
  );
  await act(async () => {});
  await fireEvent.press(screen.getByRole('button', { name: 'Actions for notes' }));
  expect(screen.getAllByRole('menuitem').map((item) => item.props.accessibilityLabel)).toEqual([
    'Rename…',
    'Delete',
  ]);
  await fireEvent.press(screen.getByRole('menuitem', { name: 'Rename…' }));
  expect(rename).toHaveBeenCalledTimes(1);
});

it('keeps navigation separate and exposes actions to screen readers without swiping', async () => {
  jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(true);
  const menu = jest.fn();
  await render(
    <FileRowActions label="notes" onMenu={menu}>
      {row}
    </FileRowActions>,
  );
  await act(async () => {});
  expect(screen.getByLabelText('Open notes')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Actions for notes' }));
  expect(menu).toHaveBeenCalledTimes(1);
});

it('does not expose mutation actions while disabled or without a delete handler', async () => {
  const remove = jest.fn();
  await render(
    <FileRowActions label="notes" onDelete={remove} disabled>
      {row}
    </FileRowActions>,
  );
  await act(async () => {});
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Actions for notes' })).toBeNull();
});

it('opens the web menu by right-click or keyboard and keeps Delete out of text fields', () => {
  const menu = jest.fn();
  const remove = jest.fn();
  const node = new EventTarget();
  const cleanup = bindFileRowShortcuts(node, menu, remove);
  const dispatch = (type: string, props = {}) => {
    const event = new Event(type, { cancelable: true });
    Object.defineProperties(
      event,
      Object.fromEntries(Object.entries(props).map(([key, value]) => [key, { value }])),
    );
    node.dispatchEvent(event);
  };
  dispatch('contextmenu');
  dispatch('keydown', { key: 'F10', shiftKey: true });
  dispatch('keydown', { key: 'ContextMenu' });
  expect(menu).toHaveBeenCalledTimes(3);
  dispatch('contextmenu', { target: { tagName: 'INPUT' } });
  dispatch('contextmenu', { target: { tagName: 'TEXTAREA' } });
  dispatch('contextmenu', { target: { isContentEditable: true } });
  expect(menu).toHaveBeenCalledTimes(3);
  dispatch('keydown', { key: 'Delete', target: { tagName: 'INPUT' } });
  expect(remove).not.toHaveBeenCalled();
  dispatch('keydown', { key: 'Delete' });
  expect(remove).toHaveBeenCalledTimes(1);
  cleanup();
  dispatch('contextmenu');
  dispatch('keydown', { key: 'Delete' });
  expect(menu).toHaveBeenCalledTimes(3);
  expect(remove).toHaveBeenCalledTimes(1);
});

it('offers Move and Delete to screen readers without requiring a swipe', async () => {
  jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(true);
  const move = jest.fn();
  const remove = jest.fn();
  await render(
    <FileRowActions label="notes" onMove={move} onDelete={remove}>
      {row}
    </FileRowActions>,
  );
  await act(async () => {});
  expect(screen.queryByRole('button', { name: 'Actions' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Move' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Actions for notes' }));
  expect(screen.getAllByRole('menuitem').map((item) => item.props.accessibilityLabel)).toEqual([
    'Move',
    'Delete',
  ]);
  const dismiss = getNativeHost(screen, 'Modal').props.onDismiss;
  await fireEvent.press(screen.getByRole('menuitem', { name: 'Move' }));
  await act(() => dismiss());
  expect(move).toHaveBeenCalledTimes(1);
  expect(remove).not.toHaveBeenCalled();
});

it('reveals non-mutating actions without offering deletion for read-only rows', async () => {
  const menu = jest.fn();
  await render(
    <FileRowActions label="draft.md" onMenu={menu}>
      {row}
    </FileRowActions>,
  );
  await act(async () => {});
  expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Actions' }));
  expect(menu).toHaveBeenCalledTimes(1);
});

it.each(['Delete', 'Move'])('waits for iOS dismissal before running %s', async (action) => {
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(true);
  const remove = jest.fn();
  const move = jest.fn();
  await render(
    <FileRowActions label="notes" onDelete={remove} onMove={move}>
      {row}
    </FileRowActions>,
  );
  await act(async () => {});
  await fireEvent.press(screen.getByRole('button', { name: 'Actions for notes' }));
  const dismiss = getNativeHost(screen, 'Modal').props.onDismiss;
  await fireEvent.press(screen.getByRole('menuitem', { name: action }));
  expect(remove).not.toHaveBeenCalled();
  expect(move).not.toHaveBeenCalled();
  expect(screen.queryByRole('menuitem', { name: action })).toBeNull();
  await act(() => dismiss());
  expect(action === 'Delete' ? remove : move).toHaveBeenCalledTimes(1);
  await act(() => dismiss());
  expect(action === 'Delete' ? remove : move).toHaveBeenCalledTimes(1);
});

it('defers Android actions until the fade finishes and cancels work on unmount', async () => {
  jest.useFakeTimers();
  jest.replaceProperty(Platform, 'OS', 'android');
  jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(true);
  const remove = jest.fn();
  try {
    const view = await render(
      <FileRowActions label="notes" onDelete={remove}>
        {row}
      </FileRowActions>,
    );
    await act(async () => {});
    await fireEvent.press(screen.getByRole('button', { name: 'Actions for notes' }));
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(remove).not.toHaveBeenCalled();
    await act(() => jest.advanceTimersByTime(350));
    expect(remove).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Actions for notes' }));
    await fireEvent.press(screen.getByRole('menuitem', { name: 'Delete' }));
    await view.unmount();
    await act(() => jest.runOnlyPendingTimers());
    expect(remove).toHaveBeenCalledTimes(1);
  } finally {
    jest.useRealTimers();
  }
});

it('runs web menu actions immediately', async () => {
  jest.replaceProperty(Platform, 'OS', 'web');
  jest.spyOn(AccessibilityInfo, 'isScreenReaderEnabled').mockResolvedValue(true);
  const move = jest.fn();
  await render(
    <FileRowActions label="notes" onDelete={jest.fn()} onMove={move}>
      {row}
    </FileRowActions>,
  );
  await act(async () => {});
  await fireEvent.press(screen.getByRole('button', { name: 'Actions for notes' }));
  await fireEvent.press(screen.getByRole('menuitem', { name: 'Move' }));
  expect(move).toHaveBeenCalledTimes(1);
});

it('keeps an editor mounted with its unsaved state while actions become disabled', async () => {
  const mounted = jest.fn();
  const unmounted = jest.fn();
  function Editor() {
    const [value, setValue] = useState('Original');
    useEffect(() => {
      mounted();
      return () => unmounted();
    }, []);
    return <TextInput accessibilityLabel="Draft" value={value} onChangeText={setValue} />;
  }
  const remove = jest.fn();
  const view = await render(
    <FileRowActions label="notes" onDelete={remove}>
      <Editor />
    </FileRowActions>,
  );
  await act(async () => {});
  await fireEvent.changeText(screen.getByLabelText('Draft'), 'Unsaved edit');
  await view.rerender(
    <FileRowActions label="notes" onDelete={remove} disabled>
      <Editor />
    </FileRowActions>,
  );
  expect(screen.getByLabelText('Draft')).toHaveDisplayValue('Unsaved edit');
  expect(view.getByTestId('file-swipeable').props.swipeProps.enabled).toBe(false);
  expect(unmounted).not.toHaveBeenCalled();
  await view.rerender(
    <FileRowActions label="notes" onDelete={remove}>
      <Editor />
    </FileRowActions>,
  );
  expect(screen.getByLabelText('Draft')).toHaveDisplayValue('Unsaved edit');
  expect(mounted).toHaveBeenCalledTimes(1);
  expect(unmounted).not.toHaveBeenCalled();
  await view.unmount();
  expect(unmounted).toHaveBeenCalledTimes(1);
});
