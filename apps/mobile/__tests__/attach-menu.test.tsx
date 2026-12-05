import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import { getPermissionsAsync } from 'expo-media-library/legacy';
import type { GmailSessionConnection } from '@verity/mobile';
import { AppState, Linking, Platform } from 'react-native';

type Listener = () => void;
const mockListeners = new Set<Listener>();
const mockLibrary = {
  permission: { status: 'granted', accessPrivileges: 'all', canAskAgain: true } as {
    status: string;
    accessPrivileges: string;
    canAskAgain: boolean;
  },
  screenshots: [] as { id: string; uri: string }[],
  recent: [] as { id: string; uri: string }[],
};
const mockRequestPermissions = jest.fn(async () => mockLibrary.permission);
jest.mock('expo-media-library/legacy', () => ({
  MediaType: { photo: 'photo' },
  SortBy: { creationTime: 'creationTime' },
  getPermissionsAsync: jest.fn(async () => mockLibrary.permission),
  requestPermissionsAsync: (...args: unknown[]) => mockRequestPermissions(...(args as [])),
  presentPermissionsPickerAsync: jest.fn(async () => undefined),
  getAssetInfoAsync: jest.fn(async (id: string) => ({ uri: `ph://${id}` })),
  getAssetsAsync: jest.fn(async ({ mediaSubtypes }: { mediaSubtypes?: string[] }) => ({
    assets: mediaSubtypes ? mockLibrary.screenshots : mockLibrary.recent,
  })),
  addListener: jest.fn((listener: Listener) => {
    mockListeners.add(listener);
    return { remove: () => mockListeners.delete(listener) };
  }),
}));

import { AttachMenu, type AttachMenuGoogle } from '../components/AttachMenu';

const handlers = {
  onCapturePhoto: jest.fn(),
  onPickPhotos: jest.fn(),
  onPickFiles: jest.fn(),
  onPickMeetingAudio: jest.fn(),
  onLiveMeeting: jest.fn(),
};
const image = (id: string) => ({ id, uri: `ph://${id}` });
const gmail: GmailSessionConnection = {
  enabled: true,
  accountEmail: 'alex@example.com',
  clientId: null,
  connected: true,
  source: 'session',
  mode: 'account',
};

async function renderMenu(
  overrides: Partial<{
    visible: boolean;
    remainingAttachments: number;
    google: Partial<AttachMenuGoogle>;
  }> = {},
) {
  const onAttachRecent = jest.fn();
  const onToggle = jest.fn();
  const props = {
    anchor: { x: 12, y: 700, width: 40, height: 40 },
    handlers,
    onAttachRecent,
    remainingAttachments: overrides.remainingAttachments ?? 10,
    google: {
      connected: true,
      loading: false,
      error: null,
      access: { gmail, calendar: { ...gmail, source: 'project' as const }, contacts: null },
      onToggle,
      ...overrides.google,
    },
    onClose: jest.fn(),
    onDismiss: jest.fn(),
  };
  const view = await render(<AttachMenu visible={overrides.visible ?? true} {...props} />);
  return { ...view, props, onAttachRecent, onToggle };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockListeners.clear();
  jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() });
  mockLibrary.permission = { status: 'granted', accessPrivileges: 'all', canAskAgain: true };
  mockLibrary.screenshots = [image('shot-2'), image('shot-1')];
  mockLibrary.recent = [image('photo-3'), image('shot-2'), image('photo-1')];
});

afterEach(() => {
  jest.mocked(AppState.addEventListener).mockRestore();
});

it('opens with the camera, then screenshots before other recent images', async () => {
  const { onAttachRecent } = await renderMenu();
  const tiles = await screen.findAllByLabelText(/^Select recent image/);
  expect(tiles).toHaveLength(4);
  expect(screen.getByLabelText('Take photo')).toBeTruthy();
  // The strip's camera replaces the row, so the camera is offered exactly once.
  expect(screen.queryByText('Take photo')).toBeNull();
  await fireEvent.press(tiles[1]);
  await fireEvent.press(tiles[0]);
  await fireEvent.press(tiles[2]);
  await fireEvent.press(tiles[2]);
  expect(tiles[0]).toHaveProperty('props.accessibilityState.checked', true);
  expect(tiles[2]).toHaveProperty('props.accessibilityState.checked', false);
  // The badge numbers the images in the order they will be attached.
  expect(within(tiles[1]).getByText('1')).toBeTruthy();
  expect(within(tiles[0]).getByText('2')).toBeTruthy();
  expect(within(tiles[2]).queryByText(/\d/)).toBeNull();
  expect(onAttachRecent).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Attach 2 images' }));
  expect(onAttachRecent).toHaveBeenCalledWith(['shot-1', 'shot-2']);
});

it('shows a screenshot taken while the menu is open without attaching it', async () => {
  const { onAttachRecent } = await renderMenu();
  const tiles = await screen.findAllByLabelText(/^Select recent image/);
  await fireEvent.press(tiles[0]);
  mockLibrary.screenshots = [image('shot-3'), ...mockLibrary.screenshots];
  await act(async () => {
    for (const listener of mockListeners) listener();
  });
  await waitFor(() => expect(screen.getAllByLabelText(/^Select recent image/)).toHaveLength(5));
  expect(screen.getByLabelText('Select recent image 1')).toHaveProperty(
    'props.accessibilityState.checked',
    false,
  );
  expect(onAttachRecent).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('button', { name: 'Attach 1 image' }));
  expect(onAttachRecent).toHaveBeenCalledWith(['shot-2']);
});

it.each(['all', 'limited'] as const)(
  'keeps a selected screenshot available when newer screenshots fill the strip (%s access)',
  async (access) => {
    mockLibrary.permission.accessPrivileges = access;
    const { onAttachRecent } = await renderMenu();
    const tiles = await screen.findAllByLabelText(/^Select recent image/);
    await fireEvent.press(tiles[0]);
    mockLibrary.screenshots = Array.from({ length: 10 }, (_, index) => image(`new-${index}`));
    await act(async () => {
      for (const listener of mockListeners) listener();
    });
    const retained = await screen.findByLabelText('Select recent image 11');
    expect(within(retained).getByText('1')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Attach 1 image' }));
    expect(onAttachRecent).toHaveBeenCalledWith(['shot-2']);
    await fireEvent.press(retained);
    expect(screen.queryByRole('button', { name: 'Attach 1 image' })).toBeNull();
  },
);

it('does not reselect an image when attachment capacity returns', async () => {
  const view = await renderMenu({ remainingAttachments: 2 });
  const tiles = await screen.findAllByLabelText(/^Select recent image/);
  await fireEvent.press(tiles[0]);
  await fireEvent.press(tiles[1]);
  await view.rerender(<AttachMenu {...view.props} visible remainingAttachments={1} />);
  await view.rerender(<AttachMenu {...view.props} visible remainingAttachments={2} />);
  expect(screen.getByRole('button', { name: 'Attach 1 image' })).toBeTruthy();
  expect(tiles[1]).toHaveProperty('props.accessibilityState.checked', false);
});

it('rechecks photo access when returning from Settings without a library event', async () => {
  mockLibrary.permission.status = 'denied';
  const appState = jest.mocked(AppState.addEventListener);
  await renderMenu();
  await screen.findByLabelText('Allow photo access');
  mockLibrary.permission.status = 'granted';
  await act(async () => {
    appState.mock.calls.find(([event]) => event === 'change')?.[1]('active');
  });
  expect(screen.getAllByLabelText(/^Select recent image/)).toHaveLength(4);
});

it('hides the previous thumbnails while rechecking photo access on reopen', async () => {
  const view = await renderMenu();
  await screen.findAllByLabelText(/^Select recent image/);
  await view.rerender(<AttachMenu visible={false} {...view.props} />);
  let resolvePermission!: () => void;
  jest.mocked(getPermissionsAsync).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolvePermission = () =>
          resolve({
            ...mockLibrary.permission,
            status: 'denied',
          } as Awaited<ReturnType<typeof getPermissionsAsync>>);
      }),
  );
  await view.rerender(<AttachMenu visible {...view.props} />);
  expect(screen.queryAllByLabelText(/^Select recent image/)).toHaveLength(0);
  await act(() => resolvePermission());
  await screen.findByLabelText('Allow photo access');
});

it('stops listening to the library once the menu closes', async () => {
  const view = await renderMenu();
  await screen.findAllByLabelText(/^Select recent image/);
  expect(mockListeners.size).toBe(1);
  await view.rerender(<AttachMenu visible={false} {...view.props} />);
  expect(mockListeners.size).toBe(0);
});

it('asks for photo access on the first open only', async () => {
  mockLibrary.permission = { status: 'undetermined', accessPrivileges: 'none', canAskAgain: true };
  mockRequestPermissions.mockImplementationOnce(async () => {
    mockLibrary.permission = { status: 'granted', accessPrivileges: 'all', canAskAgain: true };
    return mockLibrary.permission;
  });
  const view = await renderMenu();
  await screen.findAllByLabelText(/^Select recent image/);
  await view.rerender(<AttachMenu visible={false} {...view.props} />);
  await view.rerender(<AttachMenu visible {...view.props} />);
  await screen.findAllByLabelText(/^Select recent image/);
  expect(mockRequestPermissions).toHaveBeenCalledTimes(1);
});

// Settings cannot fix a library that failed to read, so it must not be offered.
it('keeps only the camera when the library cannot be read', async () => {
  const { getAssetsAsync } = jest.requireMock('expo-media-library/legacy');
  getAssetsAsync.mockRejectedValueOnce(new Error('io'));
  await renderMenu();
  await waitFor(() => expect(getAssetsAsync).toHaveBeenCalled());
  expect(screen.getByLabelText('Take photo')).toBeTruthy();
  expect(screen.queryByLabelText('Allow photo access')).toBeNull();
  expect(screen.queryAllByLabelText(/^Select recent image/)).toHaveLength(0);
});

it('offers Settings in the strip when photo access was refused', async () => {
  mockLibrary.permission = { status: 'denied', accessPrivileges: 'none', canAskAgain: false };
  const openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
  await renderMenu();
  await fireEvent.press(await screen.findByLabelText('Allow photo access'));
  expect(openSettings).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('Take photo')).toBeTruthy();
  expect(screen.queryAllByLabelText(/^Select recent image/)).toHaveLength(0);
});

it('lets limited access widen the selection', async () => {
  mockLibrary.permission = { status: 'granted', accessPrivileges: 'limited', canAskAgain: true };
  await renderMenu();
  expect(await screen.findByLabelText('Manage')).toBeTruthy();
});

it('keeps the Take photo row where there is no library (web)', async () => {
  const os = Platform.OS;
  Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
  try {
    await renderMenu();
    expect(screen.getByText('Take photo')).toBeTruthy();
    expect(screen.queryByLabelText('Recent images')).toBeNull();
  } finally {
    Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
  }
});

it('switches connectors in place and leaves project access to Project settings', async () => {
  const { onToggle } = await renderMenu();
  await fireEvent.press(await screen.findByText('Connectors'));
  const gmailSwitch = screen.getByRole('switch', { name: 'Gmail' });
  expect(gmailSwitch).toHaveProperty('props.accessibilityState.checked', true);
  await fireEvent.press(gmailSwitch);
  expect(onToggle).toHaveBeenCalledWith('gmail', false);
  await fireEvent.press(screen.getByRole('switch', { name: 'Google Contacts' }));
  expect(onToggle).toHaveBeenLastCalledWith('contacts', true);
  const calendar = screen.getByRole('switch', { name: 'Google Calendar' });
  expect(calendar).toHaveProperty('props.accessibilityState.disabled', true);
  await fireEvent.press(calendar);
  expect(onToggle).toHaveBeenCalledTimes(2);
  await fireEvent.press(screen.getByLabelText('Back to the add menu'));
  expect(screen.getByText('Choose photo')).toBeTruthy();
});

it('limits selection to free attachment slots and clears it on close', async () => {
  const view = await renderMenu({ remainingAttachments: 1 });
  const tiles = await screen.findAllByLabelText(/^Select recent image/);
  await fireEvent.press(tiles[0]);
  expect(tiles[1]).toHaveProperty('props.accessibilityState.disabled', true);
  await view.rerender(<AttachMenu visible={false} {...view.props} />);
  await view.rerender(<AttachMenu visible {...view.props} />);
  await screen.findAllByLabelText(/^Select recent image/);
  expect(screen.queryByRole('button', { name: 'Attach 1 image' })).toBeNull();
});

it.each([
  { loading: true, error: null, status: 'Checking Google accounts…' },
  {
    loading: false,
    error: 'Could not check Google accounts',
    status: 'Could not check Google accounts',
  },
])(
  'shows the Google catalog status only under Connectors ($status)',
  async ({ loading, error, status }) => {
    await renderMenu({ google: { connected: false, loading, error } });
    await screen.findAllByLabelText(/^Select recent image/);
    expect(screen.queryByText(status)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Connectors' }));
    expect(screen.getByText(status)).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
  },
);
