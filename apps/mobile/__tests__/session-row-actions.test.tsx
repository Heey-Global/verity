jest.mock('react-native-gesture-handler', () => {
  const actual = jest.requireActual('react-native-gesture-handler');
  const { View } = require('react-native');
  return {
    ...actual,
    GestureDetector: ({
      children,
      gesture,
    }: {
      children: import('react').ReactNode;
      gesture: unknown;
    }) => (
      <View testID="row-gesture-detector" gesture={gesture}>
        {children}
      </View>
    ),
  };
});
jest.mock('../components/ui/SwipeActions', () => {
  const actual = jest.requireActual<typeof import('../components/ui/SwipeActions')>(
    '../components/ui/SwipeActions',
  );
  const { View } = require('react-native');
  return {
    ...actual,
    SwipeActionButton: (props: Parameters<typeof actual.SwipeActionButton>[0]) => (
      <View testID="swipe-action-props" buttonProps={props}>
        <actual.SwipeActionButton {...props} />
      </View>
    ),
  };
});
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { useEffect } from 'react';
import * as Reanimated from 'react-native-reanimated';
import { Platform, Text } from 'react-native';

import {
  favoriteAction,
  isFullSwipe,
  SessionContextMenu,
  SwipeableSessionRow,
} from '../components/SessionRowActions';
import { mixColor } from '../components/ui/SwipeActions';
import { exportGestureDiagnostics, setGestureDiagnosticsEnabled } from '../lib/gestureDiagnostics';

async function renderMenu(favorite: boolean) {
  const handlers = {
    onClose: jest.fn(),
    onToggleFavorite: jest.fn(),
    onEdit: jest.fn(),
    onDelete: jest.fn(),
  };
  await render(
    <SessionContextMenu
      at={{ x: 40, y: 80 }}
      title="Fix login"
      leading={favoriteAction(favorite, handlers.onToggleFavorite)}
      onClose={handlers.onClose}
      onEdit={handlers.onEdit}
      onDelete={handlers.onDelete}
    />,
  );
  return handlers;
}

describe('SessionContextMenu', () => {
  // A task row has no favorite; its menu must not offer one it cannot keep.
  it('leaves out the leading action for a row without one', async () => {
    await render(
      <SessionContextMenu
        at={{ x: 40, y: 80 }}
        title="Fix login"
        leading={undefined}
        onClose={jest.fn()}
        onEdit={jest.fn()}
        onDelete={jest.fn()}
      />,
    );
    expect(screen.queryByLabelText('Add to favorites')).toBeNull();
    expect(screen.getByLabelText('Edit…')).toBeTruthy();
  });

  it('offers to add a session that is not a favorite yet', async () => {
    const { onToggleFavorite, onClose } = await renderMenu(false);

    expect(screen.getByText('Fix login')).toBeTruthy();
    expect(screen.queryByLabelText('Remove from favorites')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Add to favorites'));

    expect(onToggleFavorite).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('offers to remove an existing favorite', async () => {
    const { onToggleFavorite } = await renderMenu(true);

    expect(screen.queryByLabelText('Add to favorites')).toBeNull();
    await fireEvent.press(screen.getByLabelText('Remove from favorites'));
    expect(onToggleFavorite).toHaveBeenCalledTimes(1);
  });

  it('routes Edit to the session settings and Delete to the delete confirmation', async () => {
    const { onEdit, onDelete, onToggleFavorite, onClose } = await renderMenu(false);

    await fireEvent.press(screen.getByLabelText('Edit…'));
    await fireEvent.press(screen.getByLabelText('Delete…'));

    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledTimes(1);
    expect(onToggleFavorite).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('closes without acting when the backdrop is tapped', async () => {
    const { onClose, onToggleFavorite, onEdit, onDelete } = await renderMenu(false);

    await fireEvent.press(screen.getByLabelText('Close menu'));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect([onToggleFavorite, onEdit, onDelete].some((fn) => fn.mock.calls.length > 0)).toBe(false);
  });
});

describe('SwipeableSessionRow', () => {
  async function renderRow(favorite: boolean, disabled = false) {
    const handlers = { onToggleFavorite: jest.fn(), onDelete: jest.fn(), onEdit: jest.fn() };
    await render(
      <SwipeableSessionRow favorite={favorite} label="Fix login" disabled={disabled} {...handlers}>
        <Text>row content</Text>
      </SwipeableSessionRow>,
    );
    return handlers;
  }

  it('drops queued swipe actions while a row drag owns the touch', async () => {
    const handlers = await renderRow(false, true);
    await fireEvent.press(screen.getByLabelText('Favorite'));
    await fireEvent.press(screen.getByLabelText('Delete'));
    await fireEvent.press(screen.getByLabelText('Edit'));
    expect(handlers.onToggleFavorite).not.toHaveBeenCalled();
    expect(handlers.onDelete).not.toHaveBeenCalled();
    expect(handlers.onEdit).not.toHaveBeenCalled();
  });

  it('fires favorite and delete from their swipe actions', async () => {
    const { onToggleFavorite, onDelete } = await renderRow(false);

    expect(screen.getByText('row content')).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Favorite'));
    expect(onToggleFavorite).toHaveBeenCalledTimes(1);
    expect(onDelete).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText('Delete'));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it('draws its actions with the lanes every swipeable row shares', async () => {
    await renderRow(false);
    expect(
      screen
        .getAllByTestId('swipe-action-props')
        .map(({ props }) => [props.buttonProps.label, props.buttonProps.tone]),
    ).toEqual([
      ['Favorite', 'action'],
      ['Edit', 'action'],
      ['Delete', 'destructive'],
    ]);
  });

  it('opens the session settings from the Edit action beside Delete', async () => {
    const { onEdit, onDelete, onToggleFavorite } = await renderRow(false);

    await fireEvent.press(screen.getByLabelText('Edit'));

    expect(onEdit).toHaveBeenCalledTimes(1);
    expect(onDelete).not.toHaveBeenCalled();
    expect(onToggleFavorite).not.toHaveBeenCalled();
  });

  it('labels the leading action as unfavorite for a favorite', async () => {
    await renderRow(true);

    expect(screen.getByLabelText('Unfavorite')).toBeTruthy();
    expect(screen.queryByLabelText('Favorite')).toBeNull();
  });
});

// Starring and editing need Execute in the session's project, deleting needs
// Manage (ADR 0023 §1). A lane the server would refuse fails only after the
// member swiped it.
describe('SwipeableSessionRow by the person’s rights', () => {
  const lanes = () =>
    screen
      .queryAllByTestId('swipe-action-props')
      .map(({ props }) => [props.buttonProps.label, props.buttonProps.tone]);

  it('offers a member who runs sessions Favorite and Edit, but not Delete', async () => {
    const onEdit = jest.fn();
    await render(
      <SwipeableSessionRow label="Fix login" onToggleFavorite={jest.fn()} onEdit={onEdit}>
        <Text>row content</Text>
      </SwipeableSessionRow>,
    );
    expect(lanes()).toEqual([
      ['Favorite', 'action'],
      ['Edit', 'action'],
    ]);
    await fireEvent.press(screen.getByLabelText('Edit'));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it('offers a reader no swipe action at all', async () => {
    await render(
      <SwipeableSessionRow label="Fix login">
        <Text>row content</Text>
      </SwipeableSessionRow>,
    );
    expect(lanes()).toEqual([]);
    expect(screen.getByText('row content')).toBeTruthy();
  });

  it('leaves Edit and Delete out of the menu when they are not offered', async () => {
    await render(
      <SessionContextMenu
        at={{ x: 40, y: 80 }}
        title="Fix login"
        leading={undefined}
        onClose={jest.fn()}
        onEdit={jest.fn()}
      />,
    );
    expect(screen.getByLabelText('Edit…')).toBeTruthy();
    expect(screen.queryByLabelText('Delete…')).toBeNull();
  });

  it('offers a manager who may not edit only Delete, without a divider above it', async () => {
    await render(
      <SessionContextMenu
        at={{ x: 40, y: 80 }}
        title="Fix login"
        leading={undefined}
        onClose={jest.fn()}
        onDelete={jest.fn()}
      />,
    );
    expect(screen.queryByLabelText('Edit…')).toBeNull();
    expect(screen.getByLabelText('Delete…')).toBeTruthy();
  });
});

describe('SwipeableSessionRow gesture diagnostics', () => {
  afterEach(async () => await act(() => setGestureDiagnosticsEnabled(false)));

  type Observer = {
    handlerName: string;
    config: { enabled?: boolean };
    handlers: Record<string, ((event: unknown, manager?: unknown) => void) | undefined>;
  };
  const observers = () =>
    screen
      .queryAllByTestId('row-gesture-detector')
      .map((detector) => detector.props.gesture as Observer)
      .filter((gesture) => gesture.handlerName === 'ManualGestureHandler');
  const renderRow = async () =>
    await render(
      <SwipeableSessionRow
        favorite={false}
        label="Fix login"
        onToggleFavorite={jest.fn()}
        onDelete={jest.fn()}
        onEdit={jest.fn()}
        diagnostics={{ rowKey: 'session:private-id', projectKind: 'local' }}
      >
        <Text>row content</Text>
      </SwipeableSessionRow>,
    );

  it('keeps the browser row mounted when recording is toggled', async () => {
    const original = Platform.OS;
    Platform.OS = 'web';
    try {
      await renderRow();
      const content = screen.getByText('row content');
      await act(() => setGestureDiagnosticsEnabled(true));
      expect(screen.getByText('row content')).toBe(content);
      expect(observers()).toHaveLength(0);
      await act(() => setGestureDiagnosticsEnabled(false));
      expect(screen.getByText('row content')).toBe(content);
    } finally {
      Platform.OS = original;
    }
  });

  it('records lock changes, which a locked row cannot report through touches', async () => {
    const row = (disabled: boolean) => (
      <SwipeableSessionRow
        favorite={false}
        label="Fix login"
        onToggleFavorite={jest.fn()}
        onDelete={jest.fn()}
        onEdit={jest.fn()}
        disabled={disabled}
        diagnostics={{ rowKey: 'session:private-id', projectKind: 'local' }}
      >
        <Text>row content</Text>
      </SwipeableSessionRow>
    );
    const view = await render(row(false));
    await act(() => setGestureDiagnosticsEnabled(true));
    await view.rerender(row(true));
    await view.rerender(row(false));
    expect(exportGestureDiagnostics().events.map((event) => event.event)).toEqual([
      'locked',
      'unlocked',
    ]);
  });

  it('keeps native content mounted and disables the observer outside recording', async () => {
    const mounted = jest.fn();
    const unmounted = jest.fn();
    function Content() {
      useEffect(() => {
        mounted();
        return unmounted;
      }, []);
      return <Text>persistent content</Text>;
    }
    await render(
      <SwipeableSessionRow
        favorite={false}
        label="row"
        onToggleFavorite={jest.fn()}
        onDelete={jest.fn()}
        onEdit={jest.fn()}
      >
        <Content />
      </SwipeableSessionRow>,
    );
    expect(observers()[0]!.config.enabled).toBe(false);
    await act(() => setGestureDiagnosticsEnabled(true));
    expect(observers()[0]!.config.enabled).toBe(true);
    await act(() => setGestureDiagnosticsEnabled(false));
    expect(observers()[0]!.config.enabled).toBe(false);
    expect(mounted).toHaveBeenCalledTimes(1);
    expect(unmounted).not.toHaveBeenCalled();
  });

  it('crosses to JS only for new movement thresholds and rejects queued old recordings', async () => {
    const queued: (() => void)[] = [];
    const bridge = jest.spyOn(Reanimated, 'runOnJS').mockImplementation(
      (callback) =>
        ((...args: unknown[]) => {
          queued.push(() => callback(...args));
        }) as typeof callback,
    );
    await renderRow();
    await act(() => setGestureDiagnosticsEnabled(true));
    const [observer] = observers();
    const touch = (x: number) => ({ allTouches: [{ absoluteX: x, absoluteY: 50 }] });
    try {
      await act(() => {
        observer!.handlers.onTouchesDown?.(touch(100));
        for (let x = 101; x <= 105; x++) observer!.handlers.onTouchesMove?.(touch(x));
      });
      expect(bridge).toHaveBeenCalledTimes(1);
      await act(() => observer!.handlers.onTouchesMove?.(touch(114)));
      expect(bridge).toHaveBeenCalledTimes(3);
      await act(() => observer!.handlers.onTouchesMove?.(touch(115)));
      expect(bridge).toHaveBeenCalledTimes(3);
      await act(() => {
        setGestureDiagnosticsEnabled(false);
        setGestureDiagnosticsEnabled(true);
        queued.forEach((deliver) => deliver());
      });
      expect(exportGestureDiagnostics().events).toEqual([]);
    } finally {
      bridge.mockRestore();
    }
  });

  it('records touches the row receives, labelled by project kind but not by session', async () => {
    await renderRow();
    await act(() => setGestureDiagnosticsEnabled(true));
    const [observer] = observers();
    expect(observer).toBeDefined();
    const fail = jest.fn();
    const touch = (x: number, y = 50) => ({ allTouches: [{ absoluteX: x, absoluteY: y }] });
    await act(() => {
      observer!.handlers.onTouchesDown?.(touch(100));
      observer!.handlers.onTouchesMove?.(touch(114));
      observer!.handlers.onTouchesCancelled?.(
        { changedTouches: [{ absoluteX: 114, absoluteY: 50 }], numberOfTouches: 0 },
        { fail },
      );
    });
    const { events } = exportGestureDiagnostics();
    expect(events.map((event) => event.event)).toEqual([
      'touch-down',
      'move-6',
      'move-12',
      'touch-cancelled',
    ]);
    expect(events[0]).toMatchObject({ source: 'row', projectKind: 'local', row: 1 });
    expect(events[3]).toMatchObject({ dx: 14, dy: 0 });
    expect(JSON.stringify(events)).not.toContain('private-id');
    // A manual gesture left pending would sit in the arbitration it measures.
    expect(fail).toHaveBeenCalledTimes(1);
  });
});

describe('full swipe direction', () => {
  it('arms only the action in the swipe direction', () => {
    expect(isFullSwipe('favorite', 200, 160)).toBe(true);
    expect(isFullSwipe('delete', 200, 160)).toBe(false);
    expect(isFullSwipe('favorite', -200, 160)).toBe(false);
    expect(isFullSwipe('delete', -200, 160)).toBe(true);
    expect(isFullSwipe('favorite', 100, 160)).toBe(false);
    expect(isFullSwipe('delete', -100, 160)).toBe(false);
  });

  // Without Manage the trailing edge holds Edit alone; a full swipe there must
  // open the settings, not arm a lane on the other side.
  it('arms an Edit lane on the trailing edge', () => {
    expect(isFullSwipe('edit', -200, 160)).toBe(true);
    expect(isFullSwipe('edit', 200, 160)).toBe(false);
  });
});

describe('mixColor', () => {
  it('blends to an opaque color, so lanes never let the row content show through', () => {
    // A translucent `#rrggbbaa` here is what let the title and a second tint
    // bleed through the delete lane.
    expect(mixColor('#ff5c8a', '#0a0b16', 0.16)).toBe('#311829');
    expect(mixColor('#ff5c8a', '#0a0b16', 1)).toBe('#ff5c8a');
    expect(mixColor('#ff5c8a', '#0a0b16', 0)).toBe('#0a0b16');
  });

  it('falls back to the base color for a token that is not #rrggbb', () => {
    expect(mixColor('rgba(255, 92, 138, 1)', '#0a0b16', 0.16)).toBe('#0a0b16');
    expect(mixColor('#f58', '#0a0b16', 0.16)).toBe('#0a0b16');
  });
});
