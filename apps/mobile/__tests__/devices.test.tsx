import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';

jest.mock('expo-router', () => ({
  Stack: Object.assign(() => null, { Screen: () => null }),
  useFocusEffect: (callback: () => void) =>
    jest.requireActual('react').useEffect(callback, [callback]),
}));
const mockQrFailure = { current: null as Error | null };
jest.mock('react-native-qrcode-svg', () => {
  const { View } = jest.requireActual('react-native');
  return () => {
    if (mockQrFailure.current) throw mockQrFailure.current;
    return <View testID="pairing-qr" />;
  };
});

const mockCopy = jest.fn();
jest.mock('expo-clipboard', () => ({ setStringAsync: (value: string) => mockCopy(value) }));

const mockList = jest.fn();
const mockInvite = jest.fn();
const mockRevoke = jest.fn();
const mockRename = jest.fn();
jest.mock('../lib/client', () => ({
  createVerityClient: () => ({
    listPairedDevices: () => mockList(),
    createPairingInvitation: () => mockInvite(),
    revokePairedDevice: (id: string) => mockRevoke(id),
    renamePairedDevice: (id: string, label: string) => mockRename(id, label),
  }),
}));
jest.mock('../lib/serverProfile', () => ({
  getServerProfile: () => ({
    version: 1,
    serverId: 'srv_0123456789abcdef',
    identityKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    activeUrl: 'https://verity-new.example:8082',
    endpoints: [
      {
        url: 'https://192.168.1.42:8082',
        transport: 'direct',
        tlsPin: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      },
      {
        url: 'https://verity-new.example:8082',
        transport: 'direct',
        tlsPin: 'sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      },
    ],
  }),
}));

import { Linking } from 'react-native';

import DevicesScreen from '../app/devices';
import { resetVeritySettingsStore } from '../lib/settingsStore';

const PAIRED_AT = Date.parse('2026-09-16T07:18:00Z');

beforeEach(() => {
  // The screen reports failures through the shared settings store, so a leaked
  // error would otherwise render a banner in the next test's tree.
  resetVeritySettingsStore();
  mockCopy.mockReset().mockResolvedValue(undefined);
  mockRevoke.mockReset().mockResolvedValue(undefined);
  mockRename.mockReset().mockResolvedValue(undefined);
  mockList.mockReset().mockResolvedValue([
    { id: 'current', label: 'iPhone', createdAt: PAIRED_AT, lastSeenAt: null, isCurrent: true },
    { id: 'other', label: 'iPad', createdAt: PAIRED_AT, lastSeenAt: null, isCurrent: false },
  ]);
  mockInvite.mockReset().mockResolvedValue({
    code: 'abcdefghijklmnopqrstuvwxyz_0123456789',
    expiresAt: new Date(Date.now() + 300_000).toISOString(),
  });
});

afterEach(() => {
  mockQrFailure.current = null;
  jest.restoreAllMocks();
});

it('lists the current device and creates a copyable pairing invitation', async () => {
  await render(<DevicesScreen />);
  // The row's name is the rename field itself, so it must arrive carrying the
  // stored name rather than an empty box the operator has to retype.
  expect((await screen.findByLabelText('Rename iPad')).props.value).toBe('iPad');
  expect(screen.getByText('This device')).toBeOnTheScreen();
  // The current device must never offer a control that would lock this app out
  // of its own server — the row marks it, the others carry Remove.
  expect(screen.queryByLabelText('Remove iPhone')).not.toBeOnTheScreen();
  expect(screen.getByLabelText('Remove iPad')).toBeOnTheScreen();
  // A device the server never stamped has no known activity. The pairing date
  // used to stand here and read as if the device had been used then.
  expect(screen.getAllByText('App · Activity unknown')).toHaveLength(2);

  // The link is there on arrival, and only one: every invitation is a one-time
  // code on the server, so a re-render must not mint another.
  expect(await screen.findByTestId('pairing-qr')).toBeOnTheScreen();
  expect(screen.queryByLabelText('Create pairing link')).not.toBeOnTheScreen();
  expect(mockInvite).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByLabelText('Copy pairing link'));
  await waitFor(() =>
    expect(mockCopy).toHaveBeenCalledWith(expect.stringMatching(/^verity:\/\/pair\?/)),
  );
  const copied = mockCopy.mock.calls[0]?.[0] as string;
  const encoded = new URL(copied).searchParams.get('payload')!;
  const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString()) as { url: string };
  expect(payload.url).toBe('https://verity-new.example:8082');
});

// The browser needs the address it is served from as well as the link: the
// endpoint the link names must be the one the browser is sent to, or the
// signed identity check on the sign-in page compares against another server.
it('offers the web address of the pinned endpoint on the Web Browser tab', async () => {
  const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  try {
    await render(<DevicesScreen />);
    expect(await screen.findByTestId('pairing-qr')).toBeOnTheScreen();

    await fireEvent.press(screen.getByLabelText('Web Browser'));
    expect(screen.queryByTestId('pairing-qr')).not.toBeOnTheScreen();
    expect(screen.getByText('https://verity-new.example:8082/app/')).toBeOnTheScreen();
    await fireEvent.press(screen.getByLabelText('Open web address'));
    expect(openURL).toHaveBeenCalledWith('https://verity-new.example:8082/app/');

    await fireEvent.press(screen.getByLabelText('Copy pairing link'));
    await waitFor(() =>
      expect(mockCopy).toHaveBeenCalledWith(expect.stringMatching(/^verity:\/\/pair\?/)),
    );
  } finally {
    openURL.mockRestore();
  }
});

it('removes an invitation when it expires', async () => {
  jest.useFakeTimers();
  mockInvite.mockResolvedValue({
    code: 'abcdefghijklmnopqrstuvwxyz_0123456789',
    expiresAt: new Date(Date.now() + 1_000).toISOString(),
  });
  await render(<DevicesScreen />);
  expect(await screen.findByTestId('pairing-qr')).toBeOnTheScreen();
  await act(() => jest.advanceTimersByTime(1_000));

  expect(screen.queryByTestId('pairing-qr')).not.toBeOnTheScreen();
  expect(screen.queryByLabelText('Copy pairing link')).not.toBeOnTheScreen();
  // An expired link is replaced on request, not silently every ten minutes.
  expect(screen.getByLabelText('Create pairing link')).toBeOnTheScreen();
  expect(mockInvite).toHaveBeenCalledTimes(1);
  jest.useRealTimers();
});

// A render error while drawing the link is fatal to the whole iOS app unless
// something catches it; it has to stay a message inside the card.
it('keeps a failure to draw the pairing link inside the card', async () => {
  mockQrFailure.current = new Error('QR rendering failed');
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  await render(<DevicesScreen />);

  expect(
    await screen.findByText('Could not show the pairing link: QR rendering failed'),
  ).toBeOnTheScreen();
  // The rest of the screen is still there.
  expect(screen.getByLabelText('Remove iPad')).toBeOnTheScreen();

  mockQrFailure.current = null;
  await fireEvent.press(screen.getByLabelText('Try again'));
  await fireEvent.press(await screen.findByLabelText('Create pairing link'));
  expect(await screen.findByTestId('pairing-qr')).toBeOnTheScreen();
});

it('revokes the device the confirmed row belongs to', async () => {
  await render(<DevicesScreen />);
  await fireEvent.press(await screen.findByLabelText('Remove iPad'));

  // Confirm through the sheet the way the operator would — pressing Remove with
  // no confirmation step would be the silent failure worth catching here.
  expect(mockRevoke).not.toHaveBeenCalled();
  await act(
    async () => await fireEvent.press(screen.getByRole('button', { name: 'Remove device' })),
  );

  expect(mockRevoke).toHaveBeenCalledWith('other');
});

it('renames a device on blur, trimmed, and reloads the list', async () => {
  await render(<DevicesScreen />);
  const field = await screen.findByLabelText('Rename iPad');
  await fireEvent.changeText(field, '  Kitchen iPad  ');
  await act(async () => await fireEvent(field, 'blur'));

  expect(mockRename).toHaveBeenCalledWith('other', 'Kitchen iPad');
  // The row's icon and its accessibility label both derive from the stored
  // name, so a rename that does not reload leaves the row lying about itself.
  expect(mockList).toHaveBeenCalledTimes(2);
});

it('keeps edits started while an earlier rename is still completing', async () => {
  let finishRename!: () => void;
  mockRename.mockReturnValue(
    new Promise<void>((resolve) => {
      finishRename = resolve;
    }),
  );
  await render(<DevicesScreen />);
  const field = await screen.findByLabelText('Rename iPad');

  await fireEvent.changeText(field, 'Kitchen iPad');
  await fireEvent(field, 'blur');
  await fireEvent(field, 'focus');
  await fireEvent.changeText(field, 'Desk iPad');
  mockList.mockResolvedValue([
    { id: 'current', label: 'iPhone', createdAt: PAIRED_AT, lastSeenAt: null, isCurrent: true },
    {
      id: 'other',
      label: 'Kitchen iPad',
      createdAt: PAIRED_AT,
      lastSeenAt: null,
      isCurrent: false,
    },
  ]);
  await act(async () => finishRename());

  expect((await screen.findByLabelText('Rename Kitchen iPad')).props.value).toBe('Desk iPad');
});

it('sends overlapping renames for one device in submission order', async () => {
  const finishes: Array<() => void> = [];
  mockRename.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finishes.push(resolve);
      }),
  );
  await render(<DevicesScreen />);
  const field = await screen.findByLabelText('Rename iPad');

  await fireEvent.changeText(field, 'Kitchen iPad');
  await fireEvent(field, 'blur');
  await fireEvent(field, 'focus');
  // Reverting to the last fetched label still has to be queued: the first
  // request has not landed yet, so the fetched label is no longer the pending
  // target that determines whether this is a no-op.
  await fireEvent.changeText(field, 'iPad');
  await fireEvent(field, 'blur');
  await waitFor(() => expect(mockRename).toHaveBeenCalledTimes(1));
  expect(mockRename).toHaveBeenLastCalledWith('other', 'Kitchen iPad');

  await act(async () => finishes[0]!());
  await waitFor(() => expect(mockRename).toHaveBeenCalledTimes(2));
  expect(mockRename).toHaveBeenLastCalledWith('other', 'iPad');
  await act(async () => finishes[1]!());
});

it('keeps the pending name authoritative until the refreshed list arrives', async () => {
  let finishList!: (devices: unknown[]) => void;
  await render(<DevicesScreen />);
  const field = await screen.findByLabelText('Rename iPad');
  mockList.mockReturnValueOnce(
    new Promise((resolve) => {
      finishList = resolve;
    }),
  );

  await fireEvent.changeText(field, 'Kitchen iPad');
  await fireEvent(field, 'blur');
  await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
  await fireEvent(field, 'focus');
  await fireEvent.changeText(field, 'iPad');
  await fireEvent(field, 'blur');
  await act(async () => Promise.resolve());
  expect(mockRename).toHaveBeenCalledTimes(1);

  await act(async () =>
    finishList([
      { id: 'current', label: 'iPhone', createdAt: PAIRED_AT, lastSeenAt: null, isCurrent: true },
      {
        id: 'other',
        label: 'Kitchen iPad',
        createdAt: PAIRED_AT,
        lastSeenAt: null,
        isCurrent: false,
      },
    ]),
  );
  await waitFor(() => expect(mockRename).toHaveBeenCalledTimes(2));
  expect(mockRename).toHaveBeenLastCalledWith('other', 'iPad');
});

it('keeps the latest submitted draft when an earlier refresh lands and the later save fails', async () => {
  let finishFirst!: () => void;
  let rejectSecond!: (reason: Error) => void;
  mockRename
    .mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finishFirst = resolve;
      }),
    )
    .mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => {
        rejectSecond = reject;
      }),
    );
  await render(<DevicesScreen />);
  const field = await screen.findByLabelText('Rename iPad');
  mockList.mockResolvedValue([
    { id: 'current', label: 'iPhone', createdAt: PAIRED_AT, lastSeenAt: null, isCurrent: true },
    {
      id: 'other',
      label: 'Kitchen iPad',
      createdAt: PAIRED_AT,
      lastSeenAt: null,
      isCurrent: false,
    },
  ]);

  await fireEvent.changeText(field, 'Kitchen iPad');
  await fireEvent(field, 'blur');
  await fireEvent(field, 'focus');
  await fireEvent.changeText(field, 'Desk iPad');
  await fireEvent(field, 'blur');
  // Blurring the already queued target is a no-op at the network boundary, but
  // it must not clear the marker that protects this newer draft from A's reload.
  await fireEvent(field, 'focus');
  await fireEvent(field, 'blur');
  await act(async () => finishFirst());
  await waitFor(() => expect(mockRename).toHaveBeenCalledTimes(2));
  await act(async () => rejectSecond(new Error('device not found')));

  expect(await screen.findByText('device not found')).toBeOnTheScreen();
  expect(screen.getByLabelText('Rename Kitchen iPad').props.value).toBe('Desk iPad');
});

it('keeps a rejected rename visible after the list reloads', async () => {
  mockRename.mockRejectedValue(new Error('device not found'));
  await render(<DevicesScreen />);
  const field = await screen.findByLabelText('Rename iPad');
  await fireEvent.changeText(field, 'Kitchen iPad');
  await act(async () => await fireEvent(field, 'blur'));

  // Reloading the list clears the banner on its way in, so reporting the
  // failure before the reload loses it: the row would snap back to the old
  // name with nothing on screen saying the rename was refused.
  expect(await screen.findByText('device not found')).toBeOnTheScreen();
  // The typed name stays put so it can be corrected on the next attempt; the
  // row's own label still comes from the server, which never accepted it.
  expect(screen.getByLabelText('Rename iPad').props.value).toBe('Kitchen iPad');
});

it('does not call the server for a blur that changes nothing', async () => {
  await render(<DevicesScreen />);
  const field = await screen.findByLabelText('Rename iPad');
  // Tapping into a name and out again is the common case. A PATCH per focus
  // would be invisible from the screen and would rewrite the row every time.
  await act(async () => await fireEvent(field, 'blur'));
  await fireEvent.changeText(field, '   ');
  await act(async () => await fireEvent(field, 'blur'));
  await fireEvent.changeText(field, '  iPad  ');
  await act(async () => await fireEvent(field, 'blur'));

  expect(mockRename).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Rename iPad').props.value).toBe('iPad');
});

it('adopts an external rename after an unchanged blur', async () => {
  await render(<DevicesScreen />);
  const unchanged = await screen.findByLabelText('Rename iPad');
  await fireEvent(unchanged, 'blur');
  mockList.mockResolvedValue([
    {
      id: 'current',
      label: 'Office iPhone',
      createdAt: PAIRED_AT,
      lastSeenAt: null,
      isCurrent: true,
    },
    {
      id: 'other',
      label: 'Kitchen iPad',
      createdAt: PAIRED_AT,
      lastSeenAt: null,
      isCurrent: false,
    },
  ]);

  const current = screen.getByLabelText('Rename iPhone');
  await fireEvent.changeText(current, 'Office iPhone');
  await act(async () => await fireEvent(current, 'blur'));

  expect((await screen.findByLabelText('Rename Kitchen iPad')).props.value).toBe('Kitchen iPad');
});

it('adopts an external rename after a rejected draft is reset', async () => {
  mockRename.mockRejectedValueOnce(new Error('device not found'));
  await render(<DevicesScreen />);
  const field = await screen.findByLabelText('Rename iPad');
  await fireEvent.changeText(field, 'Kitchen iPad');
  await act(async () => await fireEvent(field, 'blur'));
  expect(await screen.findByText('device not found')).toBeOnTheScreen();

  await fireEvent.changeText(field, 'iPad');
  await fireEvent(field, 'blur');
  mockRename.mockResolvedValue(undefined);
  mockList.mockResolvedValue([
    {
      id: 'current',
      label: 'Office iPhone',
      createdAt: PAIRED_AT,
      lastSeenAt: null,
      isCurrent: true,
    },
    {
      id: 'other',
      label: 'Living Room iPad',
      createdAt: PAIRED_AT,
      lastSeenAt: null,
      isCurrent: false,
    },
  ]);
  const current = screen.getByLabelText('Rename iPhone');
  await fireEvent.changeText(current, 'Office iPhone');
  await act(async () => await fireEvent(current, 'blur'));

  expect((await screen.findByLabelText('Rename Living Room iPad')).props.value).toBe(
    'Living Room iPad',
  );
});

it('shows real activity once the server has stamped a device', async () => {
  mockList.mockResolvedValue([
    { id: 'current', label: 'iPhone', createdAt: PAIRED_AT, lastSeenAt: null, isCurrent: true },
    {
      id: 'other',
      label: 'iPad',
      createdAt: PAIRED_AT,
      lastSeenAt: Date.now() - 2 * 3_600_000,
      isCurrent: false,
    },
  ]);
  await render(<DevicesScreen />);
  expect(await screen.findByText('App · Active 2 hours ago')).toBeOnTheScreen();
});

it('marks a device unused for 90 days without taking away its Remove', async () => {
  const lastSeenAt = Date.now() - 120 * 86_400_000;
  mockList.mockResolvedValue([
    { id: 'current', label: 'iPhone', createdAt: PAIRED_AT, lastSeenAt: null, isCurrent: true },
    { id: 'old', label: 'H-iPad', createdAt: PAIRED_AT, lastSeenAt, isCurrent: false },
  ]);
  await render(<DevicesScreen />);
  expect(
    await screen.findByText(`App · Last active ${new Date(lastSeenAt).toLocaleDateString()}`),
  ).toBeOnTheScreen();
  expect(screen.getByText('Inactive')).toBeOnTheScreen();
  expect(screen.getByLabelText('Remove H-iPad')).toBeOnTheScreen();
});

it('lists a pairing that never connected apart, with when it lapses', async () => {
  mockList.mockResolvedValue([
    { id: 'current', label: 'iPhone', createdAt: PAIRED_AT, lastSeenAt: null, isCurrent: true },
    {
      id: 'pending',
      label: 'iPad',
      createdAt: PAIRED_AT,
      lastSeenAt: null,
      pendingUntil: Date.now() + 22 * 3_600_000 - 60_000,
      isCurrent: false,
    },
  ]);
  await render(<DevicesScreen />);
  expect(await screen.findByText('Pending pairing')).toBeOnTheScreen();
  expect(screen.getByText('App · Never connected · expires in 22 hours')).toBeOnTheScreen();
  // Removable before it lapses, like any other entry.
  expect(screen.getByLabelText('Remove iPad')).toBeOnTheScreen();
  // It is not a connected device, and lapsing is not "inactive".
  expect(screen.queryByText('Inactive')).not.toBeOnTheScreen();
  expect(screen.getAllByText('App · Activity unknown')).toHaveLength(1);
});

it('never lists the device asking as pending, even before its first request is recorded', async () => {
  mockList.mockResolvedValue([
    {
      id: 'current',
      label: 'iPhone',
      createdAt: PAIRED_AT,
      lastSeenAt: null,
      pendingUntil: Date.now() + 3_600_000,
      isCurrent: true,
    },
  ]);
  await render(<DevicesScreen />);
  expect(await screen.findByText('This device')).toBeOnTheScreen();
  expect(screen.getByText('App · Activity unknown')).toBeOnTheScreen();
  expect(screen.queryByText('Pending pairing')).not.toBeOnTheScreen();
});

it('never marks the device asking as inactive, whatever its last stamp says', async () => {
  mockList.mockResolvedValue([
    {
      id: 'current',
      label: 'iPhone',
      createdAt: PAIRED_AT,
      lastSeenAt: Date.now() - 120 * 86_400_000,
      isCurrent: true,
    },
  ]);
  await render(<DevicesScreen />);
  expect(await screen.findByText('This device')).toBeOnTheScreen();
  expect(screen.queryByText('Inactive')).not.toBeOnTheScreen();
});
