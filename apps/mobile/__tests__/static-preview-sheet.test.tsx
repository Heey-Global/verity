jest.mock('../lib/approvalDevices', () => ({}));
jest.mock('../lib/client', () => ({ createVerityClient: jest.fn(() => null) }));
import { getNativeHost } from './support/nativeHosts';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Alert, Linking, Platform, Share } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import type {
  ManagedDevServer,
  PublicPreviewShare,
  SessionDevServer,
  VerityClient,
} from '@verity/mobile';
import { openLocalPreview } from '../components/project/previewAccess';
import { StaticPreviewSheet } from '../components/project/StaticPreviewSheet';
import { folderShare, localShare, makeClient, portShare, vite } from './fixtures/staticPreview';

const mockLiveRefresh = new Set<() => void | Promise<unknown>>();
jest.mock('../lib/liveConnection', () => ({
  subscribeLiveRefresh: (_client: unknown, refresh: () => void | Promise<unknown>) => {
    mockLiveRefresh.add(refresh);
    return () => mockLiveRefresh.delete(refresh);
  },
}));
afterEach(() => mockLiveRefresh.clear());

jest.mock('../components/project/previewAccess', () => ({
  openLocalPreview: jest.fn(async () => undefined),
}));

jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => undefined) }));

const generatedPin = expect.stringMatching(/^\d{6}$/);

async function renderSheet(
  client: VerityClient,
  props: Partial<Parameters<typeof StaticPreviewSheet>[0]> = {},
) {
  return await render(
    <StaticPreviewSheet
      client={client}
      projectId="project-one"
      sessionId="session-one"
      onClose={jest.fn()}
      {...props}
    />,
  );
}

async function toggleCurtisOnlineSharing() {
  await fireEvent.press(
    await screen.findByRole('switch', { name: 'Online sharing for Curtis Demo' }),
  );
}

async function openCurtisNetworkPreview() {
  await fireEvent.press(
    await screen.findByRole('link', { name: 'Open Curtis Demo on your network' }),
  );
}

async function enableDetectedOnline() {
  jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
    buttons?.find((button) => button.text === '1 hour')?.onPress?.();
  });
  await fireEvent.press(screen.getByRole('switch', { name: 'Online sharing' }));
}

beforeEach(async () => {
  await AsyncStorage.setItem('verity.hints.v1.preview-and-sharing', 'seen');
  jest.clearAllMocks();
});

// Step one separates the two kinds of target, because they behave differently:
// a dev server is live, a folder is served as files. The sheet opens on the
// servers while one runs, and the folder tab is the explorer itself.
it('separates running servers and static folders into two tabs', async () => {
  await renderSheet(makeClient());
  expect(await screen.findByRole('button', { name: 'Vite on port 5173' })).toBeTruthy();
  expect(screen.getByText('web · node node_modules/.bin/vite --host 0.0.0.0')).toBeTruthy();
  expect(screen.getByRole('tab', { name: 'Dev server' }).props.accessibilityState.selected).toBe(
    true,
  );
  expect(screen.queryByRole('button', { name: 'Open folder dist' })).toBeNull();
  await fireEvent.press(screen.getByRole('tab', { name: 'Static files' }));
  expect(await screen.findByRole('button', { name: 'Open folder dist' })).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Open folder docs' })).toBeTruthy();
  expect(screen.getByLabelText('File index.html')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Vite on port 5173' })).toBeNull();
});

// Each tab says what it is for in plain words. Without that line the static
// tab was a bare file list and users could not tell the two paths apart.
it('explains what each tab previews', async () => {
  await renderSheet(makeClient());
  expect(await screen.findByText(/Make a server running in this session/)).toBeTruthy();
  expect(screen.queryByText(/Make a folder of finished files/)).toBeNull();
  await fireEvent.press(screen.getByRole('tab', { name: 'Static files' }));
  expect(await screen.findByText(/Make a folder of finished files/)).toBeTruthy();
  expect(screen.queryByText(/Make a server running in this session/)).toBeNull();
});

it('opens on static files when no server runs in the session', async () => {
  await renderSheet(makeClient({ listSessionDevServers: jest.fn(async () => []) }), {
    detectedServers: [],
  });
  expect(await screen.findByRole('button', { name: 'Open folder dist' })).toBeTruthy();
  await fireEvent.press(screen.getByRole('tab', { name: 'Dev server' }));
  expect(await screen.findByText('No dev server running')).toBeTruthy();
});

// Step two shows both accesses as equals. A public link form that already
// exists must not pre-create anything, and the PIN appears only once the link
// exists, because a PIN on screen reads as a link that is already out there.
it('shows both access switches for a picked server and creates the public link on demand', async () => {
  const createSessionPortPreviewShare = jest.fn(async () => portShare());
  await renderSheet(makeClient({ createSessionPortPreviewShare }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Vite on port 5173' }));
  expect(await screen.findByRole('switch', { name: 'Local' })).toBeTruthy();
  expect(screen.getByRole('switch', { name: 'Online sharing' })).toBeTruthy();
  expect(screen.queryByText(/\d{3} \d{3}/)).toBeNull();
  expect(createSessionPortPreviewShare).not.toHaveBeenCalled();

  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  await fireEvent.press(screen.getByRole('switch', { name: 'Online sharing' }));
  await act(() =>
    alert.mock.calls
      .at(-1)?.[2]
      ?.find((button) => button.text === '24 hours')
      ?.onPress?.(),
  );
  await waitFor(() =>
    expect(createSessionPortPreviewShare).toHaveBeenCalledWith('session-one', {
      targetPort: 5173,
      pin: generatedPin,
      ttlSeconds: 86400,
    }),
  );
  expect(await screen.findByText('https://vite.example')).toBeTruthy();
  expect(screen.getByText(/123 456/)).toBeTruthy();
  // Both cards stay on screen: the local one is unaffected by the public link.
  expect(screen.getByRole('switch', { name: 'Local' })).toBeTruthy();
});

// Detected processes must not keep the legacy row-only overview.
it('controls detected access directly from the server overview', async () => {
  const createSessionLocalPreviewShare = jest.fn(async () => localShare);
  const createSessionPortPreviewShare = jest.fn();
  await renderSheet(makeClient({ createSessionLocalPreviewShare, createSessionPortPreviewShare }));
  await fireEvent.press(await screen.findByRole('switch', { name: 'Local for Vite on port 5173' }));
  await waitFor(() =>
    expect(createSessionLocalPreviewShare).toHaveBeenCalledWith('session-one', {
      targetPort: 5173,
    }),
  );
  expect(
    screen.getByRole('switch', { name: 'Local for Vite on port 5173' }).props.accessibilityState
      .checked,
  ).toBe(true);
  expect(
    screen.getByRole('switch', { name: 'Online sharing for Vite on port 5173' }).props
      .accessibilityState.checked,
  ).toBe(false);
  expect(createSessionPortPreviewShare).not.toHaveBeenCalled();
  expect(openLocalPreview).not.toHaveBeenCalled();
});

it('identifies each detected server in overview switch labels', async () => {
  await renderSheet(
    makeClient({
      listSessionDevServers: jest.fn(async () => [
        vite,
        { ...vite, port: 3000, pid: 41, name: 'API' },
      ]),
    }),
  );
  for (const server of [vite, { name: 'API', port: 3000 }]) {
    expect(
      await screen.findByRole('switch', {
        name: `Local for ${server.name} on port ${String(server.port)}`,
      }),
    ).toBeTruthy();
    expect(
      screen.getByRole('switch', {
        name: `Online sharing for ${server.name} on port ${String(server.port)}`,
      }),
    ).toBeTruthy();
  }
});

// A failed revoke must leave the switch on so access can be retried.
it('keeps detected Local on when revocation fails without changing Online sharing', async () => {
  const stopLocalPreviewShare = jest.fn(async () => {
    throw new Error('Could not revoke local access');
  });
  const stopPublicPreviewShare = jest.fn();
  await renderSheet(
    makeClient({
      listSessionLocalPreviewShares: jest.fn(async () => [localShare]),
      listPublicPreviewShares: jest.fn(async () => [portShare()]),
      stopLocalPreviewShare,
      stopPublicPreviewShare,
    }),
    { initialServer: vite },
  );
  await screen.findByText('https://vite.example');
  await fireEvent.press(screen.getByRole('switch', { name: 'Local' }));
  expect(await screen.findByText('Could not revoke local access')).toBeTruthy();
  expect(screen.getByRole('switch', { name: 'Local' }).props.accessibilityState.checked).toBe(true);
  expect(
    screen.getByRole('switch', { name: 'Online sharing' }).props.accessibilityState.checked,
  ).toBe(true);
  expect(stopPublicPreviewShare).not.toHaveBeenCalled();
});

it('cancels a detected online link before allocating access', async () => {
  const createSessionPortPreviewShare = jest.fn();
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  await renderSheet(makeClient({ createSessionPortPreviewShare }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Vite on port 5173' }));
  expect(screen.queryByLabelText('On your network')).toBeNull();
  expect(screen.queryByText('Public sharing is part of Verity Premium.')).toBeNull();
  await fireEvent.press(screen.getByRole('switch', { name: 'Online sharing' }));
  expect(screen.getByRole('switch', { name: 'Local' }).props.accessibilityState.disabled).toBe(
    true,
  );
  await act(async () => alert.mock.calls.at(-1)?.[3]?.onDismiss?.());
  expect(createSessionPortPreviewShare).not.toHaveBeenCalled();
  expect(
    screen.getByRole('switch', { name: 'Online sharing' }).props.accessibilityState,
  ).toMatchObject({ checked: false, disabled: false });
});

it('shares only the server that was picked from several', async () => {
  const createSessionPortPreviewShare = jest.fn(async () =>
    portShare({ targetPort: 3000, publicOrigin: 'https://api.example' }),
  );
  await renderSheet(
    makeClient({
      listSessionDevServers: jest.fn(async () => [
        vite,
        { ...vite, port: 3000, pid: 41, name: 'API', workdir: 'api' },
      ]),
      createSessionPortPreviewShare,
    }),
  );
  await fireEvent.press(await screen.findByRole('button', { name: 'API on port 3000' }));
  expect(await screen.findByText('API :3000')).toBeTruthy();
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  await fireEvent.press(screen.getByRole('switch', { name: 'Online sharing' }));
  await act(() =>
    alert.mock.calls
      .at(-1)?.[2]
      ?.find((button) => button.text === '1 hour')
      ?.onPress?.(),
  );
  await waitFor(() =>
    expect(createSessionPortPreviewShare).toHaveBeenCalledWith(
      'session-one',
      expect.objectContaining({ targetPort: 3000 }),
    ),
  );
  expect(await screen.findByText('https://api.example')).toBeTruthy();
});

// Opening locally creates the local share once and hands the reachability
// decision to previewAccess, without touching the public path.
it('opens a server on the local network without creating a public link', async () => {
  const createSessionLocalPreviewShare = jest.fn(async () => localShare);
  const createSessionPortPreviewShare = jest.fn();
  const openSettings = jest.fn();
  await renderSheet(makeClient({ createSessionLocalPreviewShare, createSessionPortPreviewShare }), {
    onOpenSettings: openSettings,
  });
  await fireEvent.press(await screen.findByRole('button', { name: 'Vite on port 5173' }));
  await fireEvent.press(await screen.findByRole('switch', { name: 'Local' }));
  await fireEvent.press(await screen.findByRole('link', { name: 'Open in browser' }));
  await waitFor(() =>
    expect(createSessionLocalPreviewShare).toHaveBeenCalledWith('session-one', {
      targetPort: 5173,
    }),
  );
  expect(openLocalPreview).toHaveBeenCalledWith(
    localShare,
    'available',
    expect.any(Function),
    openSettings,
  );
  expect(createSessionPortPreviewShare).not.toHaveBeenCalled();
  expect(await screen.findByText('http://server:8100/')).toBeTruthy();
  expect(screen.getByRole('switch', { name: 'Local' }).props.accessibilityState.checked).toBe(true);
});

// The unreachable dialog's "Share publicly" lands directly on a link with the
// duration shown in the card: the dialog was the deliberate step.
it('creates the public link when the unreachable dialog asks to share instead', async () => {
  const createSessionPortPreviewShare = jest.fn(async () => portShare());
  await renderSheet(
    makeClient({
      createSessionLocalPreviewShare: jest.fn(async () => localShare),
      createSessionPortPreviewShare,
    }),
  );
  await fireEvent.press(await screen.findByRole('button', { name: 'Vite on port 5173' }));
  await fireEvent.press(await screen.findByRole('switch', { name: 'Local' }));
  await fireEvent.press(await screen.findByRole('link', { name: 'Open in browser' }));
  await waitFor(() => expect(openLocalPreview).toHaveBeenCalled());
  const sharePublicly = (openLocalPreview as jest.Mock).mock.calls[0]?.[2] as () => void;
  await act(() => sharePublicly());
  await waitFor(() =>
    expect(createSessionPortPreviewShare).toHaveBeenCalledWith(
      'session-one',
      expect.objectContaining({ targetPort: 5173, ttlSeconds: 3600 }),
    ),
  );
});

it('copies the local link, creating the local share on first use', async () => {
  const createSessionLocalPreviewShare = jest.fn(async () => localShare);
  await renderSheet(
    makeClient({
      createSessionLocalPreviewShare,
      listSessionLocalPreviewShares: jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValue([localShare]),
    }),
  );
  await fireEvent.press(await screen.findByRole('button', { name: 'Vite on port 5173' }));
  await fireEvent.press(await screen.findByRole('switch', { name: 'Local' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Copy local link' }));
  await waitFor(() => expect(Clipboard.setStringAsync).toHaveBeenCalledWith('http://server:8100/'));
  expect(createSessionLocalPreviewShare).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('switch', { name: 'Local' }).props.accessibilityState.checked).toBe(true);
  // A second copy reuses the share instead of allocating another port.
  await fireEvent.press(screen.getByRole('button', { name: 'Copy local link' }));
  await waitFor(() => expect(Clipboard.setStringAsync).toHaveBeenCalledTimes(2));
  expect(createSessionLocalPreviewShare).toHaveBeenCalledTimes(1);
});

it('marks a target with an existing local share and lets it be stopped from its card', async () => {
  const stopLocalPreviewShare = jest.fn(async () => undefined);
  await renderSheet(
    makeClient({
      getPreviewCapabilities: jest.fn(async () => ({ publicSharing: 'premium-required' as const })),
      listSessionLocalPreviewShares: jest.fn(async () => [localShare]),
      stopLocalPreviewShare,
    }),
  );
  expect(await screen.findByText('On network')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Vite on port 5173' }));
  expect(await screen.findByText('http://server:8100/')).toBeTruthy();
  await fireEvent.press(screen.getByRole('switch', { name: 'Local' }));
  await waitFor(() => expect(stopLocalPreviewShare).toHaveBeenCalledWith('local-one'));
  await waitFor(() => expect(screen.queryByText('http://server:8100/')).toBeNull());
  expect(screen.getByRole('switch', { name: 'Local' })).toBeTruthy();
});

// Without entitlement the public card stays visible and explains itself. It
// must not render a create button that does nothing, and the local card must
// keep working.
it('shows the public card as Premium without a create button for a free user', async () => {
  let shareCreated = false;
  const createSessionLocalPreviewShare = jest.fn(async () => {
    shareCreated = true;
    return localShare;
  });
  const openSettings = jest.fn();
  await renderSheet(
    makeClient({
      getPreviewCapabilities: jest.fn(async () => ({ publicSharing: 'premium-required' as const })),
      createSessionLocalPreviewShare,
      listSessionLocalPreviewShares: jest.fn(async () => (shareCreated ? [localShare] : [])),
      createSessionStaticPreviewShare: jest.fn(),
    }),
    { onOpenSettings: openSettings },
  );
  await fireEvent.press(await screen.findByRole('button', { name: 'Vite on port 5173' }));
  expect(await screen.findByText('Premium')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Create link with PIN' })).toBeNull();
  expect(screen.queryByRole('radio', { name: '24 hours' })).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Open Premium settings' }));
  expect(openSettings).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole('switch', { name: 'Local' }));
  await fireEvent.press(await screen.findByRole('link', { name: 'Open in browser' }));
  await waitFor(() => expect(createSessionLocalPreviewShare).toHaveBeenCalledTimes(1));
  expect(openLocalPreview).toHaveBeenCalledWith(
    localShare,
    'premium-required',
    expect.any(Function),
    openSettings,
  );
});

it('says the Uplink is temporarily unavailable rather than Premium when it is offline', async () => {
  await renderSheet(
    makeClient({
      getPreviewCapabilities: jest.fn(async () => ({ publicSharing: 'unavailable' as const })),
    }),
  );
  await fireEvent.press(await screen.findByRole('button', { name: 'Vite on port 5173' }));
  expect(await screen.findByText('Temporarily unavailable')).toBeTruthy();
  expect(screen.queryByText('Premium')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Create link with PIN' })).toBeNull();
});

// Reopening the sheet on a server with a live link shows link and PIN at once
// and lets the link be shared and stopped; stopping asks first.
it('shows the live public link with its PIN on reopen and stops it after confirming', async () => {
  const stopPublicPreviewShare = jest.fn(async () => undefined);
  await renderSheet(
    makeClient({
      listPublicPreviewShares: jest.fn(async () => [portShare()]),
      stopPublicPreviewShare,
    }),
    { initialServer: vite },
  );
  expect(await screen.findByText('https://vite.example')).toBeTruthy();
  expect(screen.getByText(/123 456/)).toBeTruthy();
  expect(screen.getByText(/^until/)).toBeTruthy();
  // The badge already carries the expiry; a second countdown under the card
  // read as a different deadline. One copy control per credential row, too.
  expect(screen.queryByText(/ left$/)).toBeNull();
  expect(screen.getByRole('link', { name: 'Open preview link https://vite.example' })).toBeTruthy();

  const share = jest
    .spyOn(Share, 'share')
    .mockResolvedValue({ action: 'sharedAction', activityType: undefined });
  await fireEvent.press(screen.getByRole('button', { name: 'Share link and PIN' }));
  expect(share).toHaveBeenCalledWith({
    message: expect.stringContaining('PIN: 123456'),
  });

  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  await fireEvent.press(screen.getByRole('switch', { name: 'Online sharing' }));
  expect(stopPublicPreviewShare).not.toHaveBeenCalled();
  const confirm = alert.mock.calls[0]?.[2]?.find((choice) => choice.text === 'Stop sharing');
  await act(() => confirm?.onPress?.());
  await waitFor(() => expect(stopPublicPreviewShare).toHaveBeenCalledWith('port-share'));
  await waitFor(() =>
    expect(
      screen.getByRole('switch', { name: 'Online sharing' }).props.accessibilityState.checked,
    ).toBe(false),
  );
  expect(screen.queryByText('https://vite.example')).toBeNull();
});

it('explains a locked PIN and keeps the PIN out of the share action', async () => {
  await renderSheet(
    makeClient({
      listPublicPreviewShares: jest.fn(async () => [portShare({ pinLocked: true })]),
    }),
    { initialServer: vite },
  );
  expect(await screen.findByText(/PIN locked/)).toBeTruthy();
  expect(screen.queryByText('123 456')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Share link and PIN' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Open preview link https://vite.example' })).toBeTruthy();
});

// A row badge tells apart "open locally" from "public until" so step one
// already answers which access is active without opening the target.
it('badges rows with their active accesses', async () => {
  await renderSheet(
    makeClient({
      listSessionLocalPreviewShares: jest.fn(async () => [localShare]),
      listPublicPreviewShares: jest.fn(async () => [portShare(), folderShare()]),
    }),
  );
  expect(await screen.findByText('On network')).toBeTruthy();
  expect(await screen.findByText(/^Online until/)).toBeTruthy();
  // A shared folder is listed on top of the explorer even when it sits deeper,
  // so its link can be found again without walking the tree.
  await fireEvent.press(screen.getByRole('tab', { name: 'Static files' }));
  expect(await screen.findByRole('button', { name: 'Shared folder dist' })).toBeTruthy();
  expect(screen.getByText(/^Online until/)).toBeTruthy();
});

// Folder shares are matched by path, not "any folder": two folders can be
// public at once and each card shows its own link.
it('shows the public link of the picked folder only', async () => {
  await renderSheet(
    makeClient({
      listPublicPreviewShares: jest.fn(async () => [
        folderShare(),
        folderShare({ id: 'docs-share', staticPath: 'docs', publicOrigin: 'https://docs.example' }),
      ]),
    }),
  );
  await fireEvent.press(await screen.findByRole('tab', { name: 'Static files' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Shared folder docs' }));
  expect(await screen.findByText('https://docs.example')).toBeTruthy();
  expect(screen.queryByText('https://dist.example')).toBeNull();
});

it('creates a static share for the whole worktree from the explorer root', async () => {
  const createSessionStaticPreviewShare = jest.fn(
    async (_sessionId: string, body: { pin: string; staticPath: string }) =>
      folderShare({ id: 'root-share', staticPath: body.staticPath, pin: body.pin }),
  );
  await renderSheet(makeClient({ createSessionStaticPreviewShare }));
  await fireEvent.press(await screen.findByRole('tab', { name: 'Static files' }));
  const whole = await screen.findByRole('button', { name: 'Preview the whole worktree' });
  await waitFor(() => expect(whole.props.accessibilityState.disabled).toBe(false));
  await fireEvent.press(whole);
  expect(await screen.findByText('Whole worktree')).toBeTruthy();
  expect(screen.getByText('Worktree root')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Create link with PIN' }));
  await waitFor(() =>
    expect(createSessionStaticPreviewShare).toHaveBeenCalledWith('session-one', {
      staticPath: '.',
      pin: generatedPin,
      ttlSeconds: 3600,
    }),
  );
  const [[, { pin }]] = (createSessionStaticPreviewShare as jest.Mock).mock.calls as [
    [string, { pin: string }],
  ];
  expect(await screen.findByText(pin.replace(/(\d{3})(?=\d)/g, '$1 '))).toBeTruthy();
});

// Deeper folders are reached through the explorer; files are shown so the
// publish root can be checked before it is used.
it('browses into a nested folder and uses it as the target', async () => {
  const listSessionStaticPreviewEntries = jest.fn(async (_sessionId: string, path: string) =>
    path === ''
      ? { directories: ['docs'], files: [] }
      : path === 'docs'
        ? { directories: ['slides'], files: ['README.md'] }
        : { directories: [], files: ['index.html'] },
  );
  const createSessionStaticPreviewShare = jest.fn(async () =>
    folderShare({ staticPath: 'docs/slides' }),
  );
  await renderSheet(
    makeClient({ listSessionStaticPreviewEntries, createSessionStaticPreviewShare }),
  );
  await fireEvent.press(await screen.findByRole('tab', { name: 'Static files' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Open folder docs' }));
  expect(await screen.findByLabelText('File README.md')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Open folder docs/slides' }));
  expect(await screen.findByLabelText('File index.html')).toBeTruthy();
  const use = screen.getByRole('button', { name: 'Preview folder docs/slides' });
  await waitFor(() => expect(use.props.accessibilityState.disabled).toBe(false));
  await fireEvent.press(use);
  expect(await screen.findByText('slides')).toBeTruthy();
  expect(screen.getByText('Worktree / docs/slides')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Create link with PIN' }));
  await waitFor(() =>
    expect(createSessionStaticPreviewShare).toHaveBeenCalledWith(
      'session-one',
      expect.objectContaining({ staticPath: 'docs/slides' }),
    ),
  );
});

// Reusing the explorer breadcrumb must keep ancestor jumps wired to the folder list.
it('navigates static folders through the explorer breadcrumb', async () => {
  const listSessionStaticPreviewEntries = jest.fn(async (_sessionId: string, path: string) => ({
    directories: path === '' ? ['docs'] : path === 'docs' ? ['slides'] : [],
    files: [],
  }));
  await renderSheet(makeClient({ listSessionStaticPreviewEntries }));
  await fireEvent.press(await screen.findByRole('tab', { name: 'Static files' }));
  expect(screen.queryByLabelText('Back to Repository')).toBeNull();
  await fireEvent.press(await screen.findByRole('button', { name: 'Open folder docs' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Open folder docs/slides' }));
  expect(await screen.findByLabelText('slides')).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Back to docs' }));
  expect(await screen.findByRole('button', { name: 'Open folder docs/slides' })).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Back to Repository' }));
  expect(await screen.findByRole('button', { name: 'Open folder docs' })).toBeTruthy();
  expect(screen.queryByLabelText('Back to docs')).toBeNull();
});

it('does not offer folders from the previous location when navigation fails', async () => {
  const listSessionStaticPreviewEntries = jest.fn(async (_sessionId: string, path: string) => {
    if (path === '') return { directories: ['docs'], files: [] };
    throw new Error('Folder vanished');
  });
  await renderSheet(makeClient({ listSessionStaticPreviewEntries }));
  await fireEvent.press(await screen.findByRole('tab', { name: 'Static files' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Open folder docs' }));
  expect(await screen.findByText('Folder vanished')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Open folder docs' })).toBeNull();
  expect(
    screen.getByRole('button', { name: 'Preview folder docs' }).props.accessibilityState.disabled,
  ).toBe(true);
});

// Loopback listeners are shareable: the sandbox forwarder bridges them, so the
// row must not be hidden or disabled.
it('lists loopback listeners as targets', async () => {
  await renderSheet(
    makeClient({ listSessionDevServers: jest.fn(async () => [{ ...vite, reachable: false }]) }),
  );
  expect(await screen.findByRole('button', { name: 'Vite on port 5173' })).toBeTruthy();
});

it('keeps a live port link reachable when discovery no longer sees its server', async () => {
  await renderSheet(
    makeClient({
      listSessionDevServers: jest.fn(async () => []),
      listPublicPreviewShares: jest.fn(async () => [portShare()]),
    }),
  );
  await fireEvent.press(await screen.findByRole('button', { name: 'Show link for port 5173' }));
  expect(await screen.findByText('https://vite.example')).toBeTruthy();
});

it('separates project listeners from the session’s own', async () => {
  await renderSheet(
    makeClient({
      listSessionDevServers: jest.fn(async () => [
        vite,
        { ...vite, port: 8080, pid: 7, name: 'Storybook', scope: 'project' as const },
      ]),
    }),
  );
  expect(await screen.findByText('OTHER SERVERS IN THIS PROJECT')).toBeTruthy();
  expect(screen.getByText('Started outside this session.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Storybook on port 8080' })).toBeTruthy();
});

it('updates detected servers from the live snapshot without polling', async () => {
  const listSessionDevServers = jest.fn(async () => [vite]);
  const view = await renderSheet(makeClient({ listSessionDevServers }), { detectedServers: [] });
  await fireEvent.press(await screen.findByRole('tab', { name: 'Dev server' }));
  expect(await screen.findByText(/No dev server running/)).toBeTruthy();
  await view.rerender(
    <StaticPreviewSheet
      client={makeClient({ listSessionDevServers })}
      projectId="project-one"
      sessionId="session-one"
      onClose={jest.fn()}
      detectedServers={[vite]}
    />,
  );
  expect(await screen.findByRole('button', { name: 'Vite on port 5173' })).toBeTruthy();
  expect(listSessionDevServers).not.toHaveBeenCalled();
});

// The default tab is decided once the first state is known; a server that
// starts later must not pull the folder root away from the user.
it('keeps the folder root when a server starts after the sheet opened', async () => {
  const view = await renderSheet(makeClient(), { detectedServers: [] });
  await screen.findByRole('button', { name: 'Open folder docs' });
  await waitFor(() =>
    expect(
      screen.getByRole('tab', { name: 'Static files' }).props.accessibilityState.selected,
    ).toBe(true),
  );
  await view.rerender(
    <StaticPreviewSheet
      client={makeClient()}
      projectId="project-one"
      sessionId="session-one"
      onClose={jest.fn()}
      detectedServers={[vite]}
    />,
  );
  expect(await screen.findByTestId('preview-tab-server-dot')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Preview the whole worktree' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Vite on port 5173' })).toBeNull();
});

it('settles the folder tab without waiting for links when the Uplink is unavailable', async () => {
  const client = makeClient({
    getPreviewCapabilities: jest.fn(async () => ({ publicSharing: 'unavailable' as const })),
    listPublicPreviewShares: jest.fn(() => new Promise<PublicPreviewShare[]>(() => undefined)),
  });
  // No fallback timeout: only the unavailable Uplink may settle the tab here.
  const view = await renderSheet(client, { detectedServers: [], settleTimeoutMs: 60_000 });
  await waitFor(() =>
    expect(
      screen.getByRole('tab', { name: 'Static files' }).props.accessibilityState.selected,
    ).toBe(true),
  );
  await view.rerender(
    <StaticPreviewSheet
      client={client}
      projectId="project-one"
      sessionId="session-one"
      onClose={jest.fn()}
      detectedServers={[vite]}
    />,
  );
  expect(await screen.findByTestId('preview-tab-server-dot')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Vite on port 5173' })).toBeNull();
});

// A list that never answers must not leave the sheet loading forever.
it('decides the default tab after the timeout when a list hangs', async () => {
  await renderSheet(
    makeClient({
      listSessionDevServers: jest.fn(() => new Promise<SessionDevServer[]>(() => undefined)),
    }),
    { settleTimeoutMs: 10 },
  );
  expect(await screen.findByRole('button', { name: 'Open folder dist' })).toBeTruthy();
});

// A server that starts while the user walks the folders marks the server tab
// but must not switch away from the explorer.
it('keeps the folder explorer open when a server starts during browsing', async () => {
  const view = await renderSheet(makeClient(), { detectedServers: [] });
  await fireEvent.press(await screen.findByRole('button', { name: 'Open folder docs' }));
  await screen.findByRole('button', { name: 'Back to Repository' });
  await view.rerender(
    <StaticPreviewSheet
      client={makeClient()}
      projectId="project-one"
      sessionId="session-one"
      onClose={jest.fn()}
      detectedServers={[vite]}
    />,
  );
  expect(await screen.findByTestId('preview-tab-server-dot')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Back to Repository' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Vite on port 5173' })).toBeNull();
});

// Without the live snapshot the servers arrive by polling. The sheet waits for
// them instead of showing the folders first and then jumping to the servers.
it('shows no tab content until the polled servers decide the default', async () => {
  let resolve: (servers: SessionDevServer[]) => void = () => undefined;
  await renderSheet(
    makeClient({
      listSessionDevServers: jest.fn(
        () =>
          new Promise<SessionDevServer[]>((done) => {
            resolve = done;
          }),
      ),
    }),
    { settleTimeoutMs: 60_000 },
  );
  await waitFor(() => expect(screen.getAllByRole('tab')).toHaveLength(2));
  expect(screen.queryByRole('button', { name: 'Open folder dist' })).toBeNull();
  await act(async () => {
    resolve([vite]);
  });
  expect(await screen.findByRole('button', { name: 'Vite on port 5173' })).toBeTruthy();
});

// A Core without port detection reports null; the sheet then lists folders
// only instead of an empty server section.
it('lists folders only when Core has no port detection', async () => {
  await renderSheet(makeClient({ listSessionDevServers: jest.fn(async () => null) }));
  expect(await screen.findByRole('button', { name: 'Open folder dist' })).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole('tab')).toBeNull());
});

it('explains an Uplink internal error and allows retrying', async () => {
  const createSessionPortPreviewShare = jest
    .fn()
    .mockRejectedValueOnce(new Error('Uplink refused public preview: internal'))
    .mockResolvedValueOnce(portShare());
  await renderSheet(makeClient({ createSessionPortPreviewShare }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Vite on port 5173' }));
  await enableDetectedOnline();
  expect(
    await screen.findByText('Uplink could not create this link. Please try again later.'),
  ).toBeTruthy();
  await enableDetectedOnline();
  expect(await screen.findByText('https://vite.example')).toBeTruthy();
});

it('shows progress while a public link is being created', async () => {
  let resolve: (share: PublicPreviewShare) => void = () => undefined;
  const createSessionPortPreviewShare = jest.fn(
    () =>
      new Promise<PublicPreviewShare>((done) => {
        resolve = done;
      }),
  );
  await renderSheet(makeClient({ createSessionPortPreviewShare }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Vite on port 5173' }));
  await enableDetectedOnline();
  expect(await screen.findByText('Creating link…')).toBeTruthy();
  expect(screen.getByRole('switch', { name: 'Local' }).props.accessibilityState.disabled).toBe(
    true,
  );
  await act(async () => {
    resolve(portShare());
  });
  expect(await screen.findByText('https://vite.example')).toBeTruthy();
});

// Android back reaches the sheet through Modal.onRequestClose. It walks back
// one step at a time rather than closing from the access step.
it('steps back from the access step and out of nested folders on Android back', async () => {
  const onClose = jest.fn();
  await renderSheet(makeClient(), { onClose });
  await fireEvent.press(await screen.findByRole('button', { name: 'Vite on port 5173' }));
  expect(await screen.findByRole('switch', { name: 'Local' })).toBeTruthy();
  await act(() => getNativeHost(screen, 'Modal').props.onRequestClose());
  expect(await screen.findByRole('button', { name: 'Vite on port 5173' })).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole('tab', { name: 'Static files' }));
  await fireEvent.press(await screen.findByRole('button', { name: 'Open folder docs' }));
  expect(await screen.findByRole('button', { name: 'Back to Repository' })).toBeTruthy();
  await act(() => getNativeHost(screen, 'Modal').props.onRequestClose());
  expect(await screen.findByRole('button', { name: 'Preview the whole worktree' })).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  await act(() => getNativeHost(screen, 'Modal').props.onRequestClose());
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('keeps a newly created link when the share list arrives late without it', async () => {
  let resolveList: (shares: PublicPreviewShare[]) => void = () => undefined;
  const listPublicPreviewShares = jest.fn(
    () =>
      new Promise<PublicPreviewShare[]>((done) => {
        resolveList = done;
      }),
  );
  await renderSheet(
    makeClient({
      listPublicPreviewShares,
      createSessionPortPreviewShare: jest.fn(async () => portShare()),
    }),
  );
  await fireEvent.press(await screen.findByRole('button', { name: 'Vite on port 5173' }));
  await enableDetectedOnline();
  expect(await screen.findByText('https://vite.example')).toBeTruthy();
  await act(async () => {
    resolveList([]);
  });
  expect(screen.getByText('https://vite.example')).toBeTruthy();
});

it('keeps a local port access stoppable after its listener disappears', async () => {
  const stopLocalPreviewShare = jest.fn(async () => undefined);
  await renderSheet(
    makeClient({
      listSessionDevServers: jest.fn(async () => []),
      listSessionLocalPreviewShares: jest.fn(async () => [localShare]),
      stopLocalPreviewShare,
    }),
  );
  await fireEvent.press(await screen.findByRole('button', { name: 'Show link for port 5173' }));
  await fireEvent.press(await screen.findByRole('switch', { name: 'Local' }));
  await waitFor(() => expect(stopLocalPreviewShare).toHaveBeenCalledWith(localShare.id));
});

it('reuses the public link when local access is unreachable and both accesses exist', async () => {
  const createSessionPortPreviewShare = jest.fn();
  const share = jest
    .spyOn(Share, 'share')
    .mockResolvedValue({ action: Share.sharedAction, activityType: undefined });
  await renderSheet(
    makeClient({
      listSessionLocalPreviewShares: jest.fn(async () => [localShare]),
      listPublicPreviewShares: jest.fn(async () => [portShare()]),
      createSessionPortPreviewShare,
    }),
  );
  await fireEvent.press(await screen.findByRole('button', { name: 'Vite on port 5173' }));
  await screen.findByText('https://vite.example');
  await fireEvent.press(screen.getByRole('link', { name: 'Open in browser' }));
  await waitFor(() => expect(openLocalPreview).toHaveBeenCalled());
  const fallback = jest.mocked(openLocalPreview).mock.calls[0]![2];
  await act(async () => fallback());
  expect(share).toHaveBeenCalledWith({ message: expect.stringContaining('https://vite.example') });
  expect(createSessionPortPreviewShare).not.toHaveBeenCalled();
});

it('replaces a cached local access revoked by Core before opening', async () => {
  const replacement = { ...localShare, id: 'local-new', url: 'http://server:8101/' };
  const createSessionLocalPreviewShare = jest.fn(async () => replacement);
  await renderSheet(
    makeClient({
      listSessionLocalPreviewShares: jest
        .fn()
        .mockResolvedValueOnce([localShare])
        .mockResolvedValue([]),
      createSessionLocalPreviewShare,
    }),
  );
  await screen.findByText('On network');
  await fireEvent.press(screen.getByRole('button', { name: 'Vite on port 5173' }));
  await fireEvent.press(screen.getByRole('link', { name: 'Open in browser' }));
  await waitFor(() =>
    expect(openLocalPreview).toHaveBeenCalledWith(
      replacement,
      'available',
      expect.any(Function),
      undefined,
    ),
  );
});

it('does not share a locked PIN from the unreachable-local fallback', async () => {
  const share = jest
    .spyOn(Share, 'share')
    .mockResolvedValue({ action: Share.sharedAction, activityType: undefined });
  await renderSheet(
    makeClient({
      listSessionLocalPreviewShares: jest.fn(async () => [localShare]),
      listPublicPreviewShares: jest.fn(async () => [portShare({ pinLocked: true })]),
    }),
  );
  await fireEvent.press(await screen.findByRole('button', { name: 'Vite on port 5173' }));
  await screen.findByText('https://vite.example');
  await fireEvent.press(screen.getByRole('link', { name: 'Open in browser' }));
  await waitFor(() => expect(openLocalPreview).toHaveBeenCalled());
  await act(async () => jest.mocked(openLocalPreview).mock.calls[0]![2]());
  expect(share).not.toHaveBeenCalled();
  expect(
    screen.getByText(
      'This PIN is locked. Stop sharing and create a new link before sharing it again.',
    ),
  ).toBeTruthy();
});

it('checks the updated PIN lock when a delayed network-dialog action is selected', async () => {
  jest.useFakeTimers();
  try {
    const share = jest
      .spyOn(Share, 'share')
      .mockResolvedValue({ action: Share.sharedAction, activityType: undefined });
    const listPublicPreviewShares = jest
      .fn()
      .mockResolvedValueOnce([portShare()])
      .mockResolvedValue([portShare({ pinLocked: true })]);
    await renderSheet(
      makeClient({
        listSessionLocalPreviewShares: jest.fn(async () => [localShare]),
        listPublicPreviewShares,
      }),
    );
    await fireEvent.press(await screen.findByRole('button', { name: 'Vite on port 5173' }));
    await screen.findByText('https://vite.example');
    await fireEvent.press(screen.getByRole('link', { name: 'Open in browser' }));
    await waitFor(() => expect(openLocalPreview).toHaveBeenCalled());
    const fallback = jest.mocked(openLocalPreview).mock.calls[0]![2];
    await act(async () => {
      for (const refresh of [...mockLiveRefresh]) await refresh();
    });
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Share link and PIN' })).toBeNull(),
    );
    await act(async () => fallback());
    expect(share).not.toHaveBeenCalled();
    expect(
      screen.getByText(
        'This PIN is locked. Stop sharing and create a new link before sharing it again.',
      ),
    ).toBeTruthy();
  } finally {
    jest.useRealTimers();
  }
});

it('directs a second folder to its existing public link and blocks fallback creation', async () => {
  const createSessionStaticPreviewShare = jest.fn();
  await renderSheet(
    makeClient({
      listPublicPreviewShares: jest.fn(async () => [folderShare()]),
      createSessionStaticPreviewShare,
      createSessionLocalPreviewShare: jest.fn(async () => ({
        ...localShare,
        targetPort: null,
        staticPath: 'docs',
      })),
    }),
  );
  await fireEvent.press(await screen.findByRole('tab', { name: 'Static files' }));
  await screen.findByRole('button', { name: 'Shared folder dist' });
  await fireEvent.press(await screen.findByRole('button', { name: 'Open folder docs' }));
  const docs = await screen.findByRole('button', { name: 'Preview folder docs' });
  await waitFor(() => expect(docs.props.accessibilityState.disabled).toBe(false));
  await fireEvent.press(docs);
  expect(await screen.findByRole('button', { name: 'Manage existing folder link' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Create link with PIN' })).toBeNull();
  await fireEvent.press(screen.getByRole('button', { name: 'Open in browser' }));
  await waitFor(() => expect(openLocalPreview).toHaveBeenCalled());
  await act(async () => jest.mocked(openLocalPreview).mock.calls[0]![2]());
  expect(createSessionStaticPreviewShare).not.toHaveBeenCalled();
  expect(
    screen.getByText('Stop the existing public folder link before sharing another folder.'),
  ).toBeTruthy();
  await fireEvent.press(screen.getByRole('button', { name: 'Manage existing folder link' }));
  expect(await screen.findByText('https://dist.example')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Stop sharing' })).toBeTruthy();
});

describe('managed dev servers', () => {
  const demo = (overrides: Partial<ManagedDevServer> = {}): ManagedDevServer => ({
    id: 'srv-1',
    name: 'Curtis Demo',
    secretBindings: [],
    command: 'node server.mjs --port {port}',
    workdir: 'curtis-voice',
    approved: true,
    accessSwitches: true,
    instance: {
      id: 'inst-1',
      localShareId: 'local-share-1',
      sessionId: 'session-one',
      state: 'running',
      desired: 'running',
      detail: null,
      url: 'http://verity.local:8104/',
      sandboxPort: 41000,
      awaitingApproval: false,
      localOn: true,
      restartToApply: false,
      startedAt: null,
    },
    elsewhere: [],
    ...overrides,
  });
  const link = (overrides: Partial<PublicPreviewShare> = {}): PublicPreviewShare =>
    ({
      id: 'link-1',
      projectId: 'project-one',
      devServerId: null,
      targetKind: 'dev-server',
      targetPort: 41000,
      sessionId: 'session-one',
      managedInstanceId: 'inst-1',
      staticPath: null,
      state: 'active',
      publicOrigin: 'https://ene41q3je23zkvpa.share.verity.build',
      pin: '268080',
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      createdAt: new Date().toISOString(),
      failure: null,
      ...overrides,
    }) as PublicPreviewShare;
  const managedClient = (servers: ManagedDevServer[], overrides: Partial<VerityClient> = {}) =>
    makeClient({
      listSessionDevServers: jest.fn(async () => [
        { ...vite, port: 41000, name: 'node', managedInstanceId: 'inst-1' },
        { ...vite, port: 3000, name: 'API', pid: 41, workdir: 'api', command: 'node api.js' },
      ]),
      listManagedDevServers: jest.fn(async () => servers),
      managedDevServerLogs: jest.fn(async () => 'Listening\n'),
      ...overrides,
    });
  /** Answers each native dialog in turn with the button of that text. */
  const answer = (...texts: string[]) =>
    jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
      const text = texts.shift();
      buttons?.find((button) => button.text === text)?.onPress?.();
    });

  // The sandbox port is internal: the block names the server and its network
  // address, and its listener does not show up again as an unmanaged server.
  it('shows each server with its state and both accesses, apart from unmanaged listeners', async () => {
    await renderSheet(managedClient([demo()]));
    expect(await screen.findByText('Curtis Demo')).toBeTruthy();
    expect(screen.getAllByText('Running')).toHaveLength(2);
    expect(screen.getByText('verity.local:8104')).toBeTruthy();
    expect(
      screen.getByRole('switch', { name: 'Local for Curtis Demo' }).props.accessibilityState,
    ).toMatchObject({ checked: true });
    expect(
      screen.getByRole('switch', { name: 'Online sharing for Curtis Demo' }).props
        .accessibilityState,
    ).toMatchObject({ checked: false });
    expect(screen.queryByText(/41000/)).toBeNull();
    expect(screen.getByText('NOT MANAGED')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'API on port 3000' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'node on port 41000' })).toBeNull();
  });

  // Local publishes the agent's command on the network, so the operator sees
  // exactly what runs and approves only that.
  it('shows the command and secret mapping and approves exactly them before Local turns on', async () => {
    const providerSnapshot = { provider: 'doppler' as const, project: 'demo', config: 'staging' };
    const secretBindings = [{ secretAlias: 'ATTENDEE_API_KEY', env: 'API_KEY' }];
    const approveManagedDevServer = jest.fn(async () => []);
    const setManagedDevServerLocal = jest.fn(async () => demo());
    await renderSheet(
      managedClient([demo({ approved: false, instance: null, secretBindings, providerSnapshot })], {
        approveManagedDevServer,
        setManagedDevServerLocal,
      }),
    );
    await fireEvent.press(await screen.findByRole('switch', { name: 'Local for Curtis Demo' }));
    expect(await screen.findByText('node server.mjs --port {port}')).toBeTruthy();
    expect(screen.getByText('In curtis-voice')).toBeTruthy();
    expect(screen.getByText('ATTENDEE_API_KEY → API_KEY')).toBeTruthy();
    expect(screen.getByText('Doppler · demo / staging')).toBeTruthy();
    expect(screen.getByText(/without a PIN/)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() =>
      expect(setManagedDevServerLocal).toHaveBeenCalledWith('session-one', 'srv-1', true),
    );
    expect(approveManagedDevServer).toHaveBeenCalledWith(
      'session-one',
      'srv-1',
      {
        command: 'node server.mjs --port {port}',
        workdir: 'curtis-voice',
        secretBindings,
        providerSnapshot,
      },
      {},
    );
  });

  it('refuses secret approval when an older Core supplies no provider snapshot', async () => {
    const approveManagedDevServer = jest.fn(async () => []);
    const setManagedDevServerLocal = jest.fn(async () => demo());
    const alert = answer('Allow');
    await renderSheet(
      managedClient(
        [
          demo({
            approved: false,
            instance: null,
            secretBindings: [{ secretAlias: 'ATTENDEE_API_KEY', env: 'API_KEY' }],
          }),
        ],
        { approveManagedDevServer, setManagedDevServerLocal },
      ),
    );
    await fireEvent.press(await screen.findByRole('switch', { name: 'Local for Curtis Demo' }));
    expect(
      await screen.findByText(
        'The secret provider cannot be verified. Refresh or update Verity before approving.',
      ),
    ).toBeTruthy();
    expect(alert).not.toHaveBeenCalled();
    expect(approveManagedDevServer).not.toHaveBeenCalled();
    expect(setManagedDevServerLocal).not.toHaveBeenCalled();
  });

  it('keeps the displayed provider fixed and requires a new confirmation after a conflict', async () => {
    const snapshot = { provider: 'doppler' as const, project: 'p', config: 'c', authority: 'a' };
    const secretBindings = [{ secretAlias: 'ATTENDEE_API_KEY', env: 'API_KEY' }];
    const instance = {
      ...demo().instance!,
      state: 'crashed',
      desired: 'stopped',
      url: null,
    } as const;
    let server = demo({ approved: false, instance, secretBindings, providerSnapshot: snapshot });
    const listManagedDevServers = jest.fn(async () => [server]);
    const approveManagedDevServer = jest
      .fn<
        ReturnType<VerityClient['approveManagedDevServer']>,
        Parameters<VerityClient['approveManagedDevServer']>
      >(async () => [])
      .mockRejectedValueOnce(
        new Error('The secret provider changed. Refresh and review it again.'),
      );
    const controlManagedDevServer = jest.fn(async () => demo());
    await renderSheet(
      managedClient([server], {
        listManagedDevServers,
        approveManagedDevServer,
        controlManagedDevServer,
      }),
    );
    await fireEvent.press(await screen.findByRole('button', { name: /Curtis Demo, Crashed/u }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Start again' }));
    expect(await screen.findByText('Doppler · p / c')).toBeTruthy();
    // The visible project and config can stay the same after a connection changes.
    server = { ...server, providerSnapshot: { ...snapshot, authority: 'b' } };
    await fireEvent.press(screen.getByRole('button', { name: 'Allow and start' }));
    expect(
      await screen.findByText('The secret provider changed. Refresh and review it again.'),
    ).toBeTruthy();
    expect(approveManagedDevServer.mock.calls[0]?.[2]).toMatchObject({
      providerSnapshot: snapshot,
    });
    expect(controlManagedDevServer).not.toHaveBeenCalled();
    await waitFor(() => expect(listManagedDevServers.mock.calls.length).toBeGreaterThan(1));
    expect(approveManagedDevServer).toHaveBeenCalledTimes(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Start again' }));
    expect(await screen.findByText('Doppler · p / c')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Allow and start' }));
    await waitFor(() => expect(controlManagedDevServer).toHaveBeenCalledTimes(1));
    expect(approveManagedDevServer.mock.calls[1]?.[2]).toEqual(
      expect.objectContaining({ providerSnapshot: server.providerSnapshot }),
    );
  });

  it('does not turn Local on when the operator cancels the approval', async () => {
    const setManagedDevServerLocal = jest.fn();
    await renderSheet(
      managedClient([demo({ approved: false, instance: null })], { setManagedDevServerLocal }),
    );
    await fireEvent.press(await screen.findByRole('switch', { name: 'Local for Curtis Demo' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Cancel' }));
    expect(setManagedDevServerLocal).not.toHaveBeenCalled();
  });

  // Stopping a dev server is not destructive (design language): no dialog.
  it('turns Local off without asking', async () => {
    const setManagedDevServerLocal = jest.fn(async () => demo());
    const alert = jest.spyOn(Alert, 'alert');
    await renderSheet(managedClient([demo()], { setManagedDevServerLocal }));
    await fireEvent.press(await screen.findByRole('switch', { name: 'Local for Curtis Demo' }));
    await waitFor(() =>
      expect(setManagedDevServerLocal).toHaveBeenCalledWith('session-one', 'srv-1', false),
    );
    expect(alert).not.toHaveBeenCalled();
  });

  it('opens the local address straight from the block', async () => {
    await renderSheet(managedClient([demo()]));
    await openCurtisNetworkPreview();
    await waitFor(() =>
      expect(openLocalPreview).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'local-share-1', url: 'http://verity.local:8104/' }),
        'available',
        expect.any(Function),
        undefined,
      ),
    );
  });

  it('opens a managed response without localShareId by finding the real local share', async () => {
    const server = demo();
    delete server.instance!.localShareId;
    await renderSheet(
      managedClient([server], {
        listSessionLocalPreviewShares: jest.fn(async () => [
          { ...localShare, id: 'another-access', targetPort: server.instance!.sandboxPort },
          { ...localShare, url: server.instance!.url!, targetPort: server.instance!.sandboxPort },
        ]),
      }),
    );
    await openCurtisNetworkPreview();
    await waitFor(() =>
      expect(openLocalPreview).toHaveBeenCalledWith(
        expect.objectContaining({ id: localShare.id, url: server.instance!.url }),
        'available',
        expect.any(Function),
        undefined,
      ),
    );
  });

  // Online sharing asks how long the link lives and creates it for the
  // instance; a running server is not started again.
  it('creates a public link with the chosen lifetime for a running server', async () => {
    const createSessionPortPreviewShare = jest.fn(async () => link());
    const controlManagedDevServer = jest.fn();
    answer('24 hours');
    await renderSheet(
      managedClient([demo()], { createSessionPortPreviewShare, controlManagedDevServer }),
    );
    await toggleCurtisOnlineSharing();
    await waitFor(() =>
      expect(createSessionPortPreviewShare).toHaveBeenCalledWith('session-one', {
        targetPort: 41000,
        managedInstanceId: 'inst-1',
        pin: expect.stringMatching(/^\d{6}$/u),
        ttlSeconds: 86_400,
      }),
    );
    expect(controlManagedDevServer).not.toHaveBeenCalled();
  });

  // Online sharing alone must not also open the server on the local network.
  it('starts a stopped server for Online sharing with Local left off', async () => {
    const stopped = demo({
      instance: {
        ...demo().instance!,
        state: 'stopped',
        desired: 'stopped',
        url: null,
        localOn: false,
      },
    });
    const running = demo({ instance: { ...demo().instance!, url: null, localOn: false } });
    const listManagedDevServers = jest
      .fn()
      .mockResolvedValueOnce([stopped])
      .mockResolvedValue([running]);
    const controlManagedDevServer = jest.fn(async () => running);
    const createSessionPortPreviewShare = jest.fn(async () => link());
    answer('1 hour');
    await renderSheet(
      managedClient([stopped], {
        listManagedDevServers,
        controlManagedDevServer,
        createSessionPortPreviewShare,
      }),
    );
    await toggleCurtisOnlineSharing();
    await waitFor(() => expect(createSessionPortPreviewShare).toHaveBeenCalled());
    expect(controlManagedDevServer).toHaveBeenCalledWith('session-one', 'srv-1', 'start', {
      local: false,
    });
  });

  it('approves for Online sharing without opening the server locally', async () => {
    const approveManagedDevServer = jest.fn(async () => []);
    answer('1 hour');
    await renderSheet(
      managedClient(
        [
          demo({
            approved: false,
            instance: { ...demo().instance!, url: null, awaitingApproval: true, localOn: false },
          }),
        ],
        {
          approveManagedDevServer,
          createSessionPortPreviewShare: jest.fn(async () => link()),
        },
      ),
    );
    await toggleCurtisOnlineSharing();
    await fireEvent.press(await screen.findByRole('button', { name: 'Share' }));
    await waitFor(() =>
      expect(approveManagedDevServer).toHaveBeenCalledWith(
        'session-one',
        'srv-1',
        { command: 'node server.mjs --port {port}', workdir: 'curtis-voice' },
        { local: false },
      ),
    );
  });

  // Started only for the link: a failed link must not leave it running with
  // no access on.
  it('stops a server it started for Online sharing when the link fails', async () => {
    const stopped = demo({
      instance: {
        ...demo().instance!,
        state: 'stopped',
        desired: 'stopped',
        url: null,
        localOn: false,
      },
    });
    const running = demo({ instance: { ...demo().instance!, url: null, localOn: false } });
    const controlManagedDevServer = jest.fn(async () => running);
    answer('1 hour');
    await renderSheet(
      managedClient([stopped], {
        listManagedDevServers: jest
          .fn()
          .mockResolvedValueOnce([stopped])
          .mockResolvedValue([running]),
        controlManagedDevServer,
        createSessionPortPreviewShare: jest.fn(async () => {
          throw new Error('Uplink refused');
        }),
      }),
    );
    await toggleCurtisOnlineSharing();
    await waitFor(() =>
      expect(controlManagedDevServer).toHaveBeenCalledWith('session-one', 'srv-1', 'stop', {
        onlyIfUnshared: true,
      }),
    );
  });

  it('starts a changed command before creating the public link', async () => {
    const changed = demo({
      instance: { ...demo().instance!, restartToApply: true, localOn: false, url: null },
    });
    const running = demo({ instance: { ...changed.instance!, restartToApply: false } });
    const controlManagedDevServer = jest.fn(async () => running);
    const createSessionPortPreviewShare = jest.fn(async () => link());
    answer('1 hour');
    await renderSheet(
      managedClient([changed], {
        controlManagedDevServer,
        createSessionPortPreviewShare,
        listManagedDevServers: jest
          .fn()
          .mockResolvedValueOnce([changed])
          .mockResolvedValue([running]),
      }),
    );
    await toggleCurtisOnlineSharing();
    await waitFor(() => expect(createSessionPortPreviewShare).toHaveBeenCalled());
    expect(controlManagedDevServer).toHaveBeenCalledWith('session-one', 'srv-1', 'start', {
      local: false,
    });
    expect(controlManagedDevServer.mock.invocationCallOrder[0]).toBeLessThan(
      createSessionPortPreviewShare.mock.invocationCallOrder[0]!,
    );
  });

  it('conditionally stops after a failed start response', async () => {
    const server = demo({
      instance: {
        ...demo().instance!,
        state: 'stopped',
        desired: 'stopped',
        url: null,
        localOn: false,
      },
    });
    const controlManagedDevServer = jest
      .fn()
      .mockRejectedValueOnce(new Error('response lost'))
      .mockResolvedValue(server);
    const createSessionPortPreviewShare = jest.fn();
    answer('1 hour');
    await renderSheet(
      managedClient([server], { controlManagedDevServer, createSessionPortPreviewShare }),
    );
    await toggleCurtisOnlineSharing();
    await waitFor(() =>
      expect(controlManagedDevServer).toHaveBeenCalledWith('session-one', 'srv-1', 'stop', {
        onlyIfUnshared: true,
      }),
    );
    expect(createSessionPortPreviewShare).not.toHaveBeenCalled();
  });

  it('allows stopping a link while it is still being created', async () => {
    const stopPublicPreviewShare = jest.fn(async () => {});
    answer('Stop sharing');
    await renderSheet(
      managedClient([demo()], {
        listPublicPreviewShares: jest.fn(async () => [
          link({ state: 'creating', publicOrigin: null }),
        ]),
        stopPublicPreviewShare,
      }),
    );
    const toggle = await screen.findByRole('switch', { name: 'Online sharing for Curtis Demo' });
    await waitFor(() => expect(toggle.props.accessibilityState.checked).toBe(true));
    expect(toggle.props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(toggle);
    await waitFor(() => expect(stopPublicPreviewShare).toHaveBeenCalledWith('link-1'));
  });

  it('disables other server switches while a managed action is pending', async () => {
    let complete!: (server: ManagedDevServer) => void;
    const pending = new Promise<ManagedDevServer>((resolve) => {
      complete = resolve;
    });
    const first = demo();
    const second = demo({ id: 'srv-2', name: 'API' });
    const setManagedDevServerLocal = jest.fn(async () => pending);
    await renderSheet(managedClient([first, second], { setManagedDevServerLocal }));
    await fireEvent.press(await screen.findByRole('switch', { name: 'Local for Curtis Demo' }));
    const other = screen.getByRole('switch', { name: 'Local for API' });
    expect(other.props.accessibilityState.disabled).toBe(true);
    expect(
      screen.getByRole('switch', { name: 'Local for API on port 3000' }).props.accessibilityState
        .disabled,
    ).toBe(true);
    await fireEvent.press(other);
    expect(setManagedDevServerLocal).toHaveBeenCalledTimes(1);
    await act(async () => complete(first));
    await waitFor(() =>
      expect(
        screen.getByRole('switch', { name: 'Local for API' }).props.accessibilityState.disabled,
      ).toBe(false),
    );
  });

  it('conditionally stops if an online approval response is lost', async () => {
    const server = demo({
      approved: false,
      instance: { ...demo().instance!, url: null, localOn: false, awaitingApproval: true },
    });
    const approveManagedDevServer = jest.fn(async () => {
      throw new Error('response lost');
    });
    const controlManagedDevServer = jest.fn(async () => server);
    const createSessionPortPreviewShare = jest.fn();
    answer('1 hour');
    await renderSheet(
      managedClient([server], {
        approveManagedDevServer,
        controlManagedDevServer,
        createSessionPortPreviewShare,
      }),
    );
    await toggleCurtisOnlineSharing();
    await fireEvent.press(await screen.findByRole('button', { name: 'Share' }));
    await waitFor(() =>
      expect(controlManagedDevServer).toHaveBeenCalledWith('session-one', 'srv-1', 'stop', {
        onlyIfUnshared: true,
      }),
    );
    expect(createSessionPortPreviewShare).not.toHaveBeenCalled();
  });

  it('shows failed Local publication in the overview and details', async () => {
    const detail = 'No network ports available';
    await renderSheet(
      managedClient([demo({ instance: { ...demo().instance!, url: null, detail } })]),
    );
    expect(await screen.findByText(detail)).toBeTruthy();
    expect(screen.queryByText('Starting on your network…')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: /Curtis Demo, Running\. Details/u }));
    expect(await screen.findByText(detail)).toBeTruthy();
  });

  it('cleans up a running online-only instance when creating its link fails', async () => {
    const server = demo({ instance: { ...demo().instance!, url: null, localOn: false } });
    const controlManagedDevServer = jest.fn(async () => server);
    answer('1 hour');
    await renderSheet(
      managedClient([server], {
        controlManagedDevServer,
        createSessionPortPreviewShare: jest.fn(async () => {
          throw new Error('Uplink refused');
        }),
      }),
    );
    await toggleCurtisOnlineSharing();
    await waitFor(() =>
      expect(controlManagedDevServer).toHaveBeenCalledWith('session-one', 'srv-1', 'stop', {
        onlyIfUnshared: true,
      }),
    );
  });

  it('requires consent to LAN exposure before sharing online on an older Core', async () => {
    const createSessionPortPreviewShare = jest.fn(async () => link());
    const alert = answer('1 hour', 'Cancel');
    await renderSheet(
      managedClient([demo({ accessSwitches: undefined })], { createSessionPortPreviewShare }),
    );
    await toggleCurtisOnlineSharing();
    await waitFor(() =>
      expect(alert).toHaveBeenCalledWith(
        'Share online and on your network?',
        expect.stringContaining('without a PIN'),
        expect.any(Array),
        expect.any(Object),
      ),
    );
    expect(createSessionPortPreviewShare).not.toHaveBeenCalled();
  });

  // Stopped elsewhere while the link waits: give up at once instead of polling
  // for over a minute with the server's fate unclear.
  it('gives up on the link when the server stops while it starts', async () => {
    const stopped = demo({
      instance: {
        ...demo().instance!,
        state: 'stopped',
        desired: 'stopped',
        url: null,
        localOn: false,
      },
    });
    const controlManagedDevServer = jest.fn(async () => stopped);
    const createSessionPortPreviewShare = jest.fn(async () => link());
    answer('1 hour');
    await renderSheet(
      managedClient([stopped], {
        listManagedDevServers: jest.fn(async () => [stopped]),
        controlManagedDevServer,
        createSessionPortPreviewShare,
      }),
    );
    await toggleCurtisOnlineSharing();
    await waitFor(() =>
      expect(controlManagedDevServer).toHaveBeenCalledWith('session-one', 'srv-1', 'stop', {
        onlyIfUnshared: true,
      }),
    );
    expect(createSessionPortPreviewShare).not.toHaveBeenCalled();
  });

  // Closed while the server starts: the link and its PIN would reach nobody,
  // and the server started only for it must not keep running.
  it('makes no link after the sheet closes during the start', async () => {
    const stopped = demo({
      instance: {
        ...demo().instance!,
        state: 'stopped',
        desired: 'stopped',
        url: null,
        localOn: false,
      },
    });
    const starting = demo({
      instance: { ...stopped.instance!, state: 'starting', desired: 'running' },
    });
    const controlManagedDevServer = jest.fn(async () => starting);
    const createSessionPortPreviewShare = jest.fn(async () => link());
    answer('1 hour');
    const view = await renderSheet(
      managedClient([stopped], {
        listManagedDevServers: jest
          .fn()
          .mockResolvedValueOnce([stopped])
          .mockResolvedValue([starting]),
        controlManagedDevServer,
        createSessionPortPreviewShare,
      }),
    );
    await toggleCurtisOnlineSharing();
    await waitFor(() =>
      expect(controlManagedDevServer).toHaveBeenCalledWith('session-one', 'srv-1', 'start', {
        local: false,
      }),
    );
    await view.unmount();
    await waitFor(
      () =>
        expect(controlManagedDevServer).toHaveBeenCalledWith('session-one', 'srv-1', 'stop', {
          onlyIfUnshared: true,
        }),
      { timeout: 4_000 },
    );
    expect(createSessionPortPreviewShare).not.toHaveBeenCalled();
  });

  it.each([
    ['1 hour', 3600],
    ['24 hours', 86400],
    ['7 days', 604800],
    ['30 days', 2592000],
  ])('offers %s without exceeding the native dialog button limit', async (label, seconds) => {
    const createSessionPortPreviewShare = jest.fn(async () => link());
    const alert = answer(
      ...(seconds > 86400 ? ['More durations', String(label)] : [String(label)]),
    );
    await renderSheet(managedClient([demo()], { createSessionPortPreviewShare }));
    await toggleCurtisOnlineSharing();
    await waitFor(() =>
      expect(createSessionPortPreviewShare).toHaveBeenCalledWith(
        'session-one',
        expect.objectContaining({ ttlSeconds: seconds }),
      ),
    );
    for (const call of alert.mock.calls)
      expect(call[2]!.length).toBeLessThanOrEqual(Platform.OS === 'ios' ? 4 : 3);
  });

  it('offers Cancel directly in the first iOS lifetime dialog', async () => {
    const previous = Platform.OS;
    Platform.OS = 'ios';
    try {
      const createSessionPortPreviewShare = jest.fn(async () => link());
      const alert = answer('Cancel');
      await renderSheet(managedClient([demo()], { createSessionPortPreviewShare }));
      await toggleCurtisOnlineSharing();
      await waitFor(() => expect(alert).toHaveBeenCalled());
      expect(alert.mock.calls[0]![2]!.some((button) => button.text === 'Cancel')).toBe(true);
      expect(createSessionPortPreviewShare).not.toHaveBeenCalled();
    } finally {
      Platform.OS = previous;
    }
  });

  it.each(['list', 'create'])('cleans up when closed during the %s request', async (phase) => {
    let complete!: (value: any) => void;
    const pending = new Promise<any>((resolve) => {
      complete = resolve;
    });
    const stopped = demo({
      instance: {
        ...demo().instance!,
        state: 'stopped',
        desired: 'stopped',
        url: null,
        localOn: false,
      },
    });
    const running = demo({ instance: { ...demo().instance!, localOn: false, url: null } });
    const listManagedDevServers = jest
      .fn()
      .mockResolvedValueOnce([stopped])
      .mockImplementation(async () => (phase === 'list' ? pending : [running]));
    const createSessionPortPreviewShare = jest.fn(async () =>
      phase === 'create' ? pending : link(),
    );
    const stopPublicPreviewShare = jest.fn(async () => {});
    const controlManagedDevServer = jest.fn(async () => running);
    answer('1 hour');
    const view = await renderSheet(
      managedClient([stopped], {
        listManagedDevServers,
        createSessionPortPreviewShare,
        stopPublicPreviewShare,
        controlManagedDevServer,
      }),
    );
    await toggleCurtisOnlineSharing();
    await waitFor(() =>
      phase === 'list'
        ? expect(listManagedDevServers).toHaveBeenCalledTimes(2)
        : expect(createSessionPortPreviewShare).toHaveBeenCalled(),
    );
    await view.unmount();
    await act(async () => {
      complete(phase === 'list' ? [running] : link());
    });
    await waitFor(() =>
      expect(controlManagedDevServer).toHaveBeenCalledWith('session-one', 'srv-1', 'stop', {
        onlyIfUnshared: true,
      }),
    );
    if (phase === 'list') expect(createSessionPortPreviewShare).not.toHaveBeenCalled();
    else expect(stopPublicPreviewShare).toHaveBeenCalledWith('link-1');
  });

  // A link the Uplink has not given an address yet is already on; pressing the
  // switch again must not create a second one.
  it('shows a link without an address yet as being created', async () => {
    await renderSheet(
      managedClient([demo()], {
        listPublicPreviewShares: jest.fn(async () => [
          link({ state: 'creating', publicOrigin: null }),
        ]),
      }),
    );
    expect(await screen.findByText('Creating link…')).toBeTruthy();
    expect(
      screen.getByRole('switch', { name: 'Online sharing for Curtis Demo' }).props
        .accessibilityState,
    ).toMatchObject({ checked: true });
  });

  // An older Core has no Local route and rejects unknown body fields with 400;
  // its switch started and stopped the server, also before it ever ran.
  it('falls back to start and stop on a Core without the Local switch', async () => {
    const server = demo({ accessSwitches: undefined });
    delete server.instance!.localOn;
    const controlManagedDevServer = jest.fn(async () => server);
    const setManagedDevServerLocal = jest.fn();
    await renderSheet(
      managedClient([server], { controlManagedDevServer, setManagedDevServerLocal }),
    );
    await fireEvent.press(await screen.findByRole('switch', { name: 'Local for Curtis Demo' }));
    await waitFor(() =>
      expect(controlManagedDevServer).toHaveBeenCalledWith('session-one', 'srv-1', 'stop'),
    );
    expect(setManagedDevServerLocal).not.toHaveBeenCalled();
  });

  it('approves and starts without the Local field on an older Core', async () => {
    const approveManagedDevServer = jest.fn(async () => []);
    const controlManagedDevServer = jest.fn(async () => demo());
    await renderSheet(
      managedClient([demo({ accessSwitches: undefined, approved: false, instance: null })], {
        approveManagedDevServer,
        controlManagedDevServer,
      }),
    );
    await fireEvent.press(await screen.findByRole('switch', { name: 'Local for Curtis Demo' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Allow' }));
    await waitFor(() =>
      expect(controlManagedDevServer).toHaveBeenCalledWith('session-one', 'srv-1', 'start'),
    );
    expect(approveManagedDevServer).toHaveBeenCalledWith(
      'session-one',
      'srv-1',
      { command: 'node server.mjs --port {port}', workdir: 'curtis-voice' },
      {},
    );
  });

  it('shows the public link, opens it with the PIN, and copies the PIN', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await renderSheet(
      managedClient([demo()], { listPublicPreviewShares: jest.fn(async () => [link()]) }),
    );
    await fireEvent.press(
      await screen.findByRole('link', { name: 'Open the public link of Curtis Demo' }),
    );
    expect(open).toHaveBeenCalledWith('https://ene41q3je23zkvpa.share.verity.build/?pin=268080');
    expect(screen.getByText('ene41q…share.verity.build')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Copy PIN 2 6 8 0 8 0' }));
    await waitFor(() => expect(Clipboard.setStringAsync).toHaveBeenCalledWith('268080'));
  });

  // Ending a public link affects visitors, so it asks; the server decides
  // whether the server stops with it.
  it('asks before Online sharing turns off and then stops the link', async () => {
    const stopPublicPreviewShare = jest.fn(async () => undefined);
    answer('Stop sharing');
    await renderSheet(
      managedClient([demo()], {
        listPublicPreviewShares: jest.fn(async () => [link()]),
        stopPublicPreviewShare,
      }),
    );
    await screen.findByRole('switch', { name: 'Online sharing for Curtis Demo' });
    // The server entry can arrive before its links; turning a still-unchecked
    // switch on would exercise publishing instead of revocation.
    await waitFor(() =>
      expect(
        screen.getByRole('switch', { name: 'Online sharing for Curtis Demo' }).props
          .accessibilityState.checked,
      ).toBe(true),
    );
    await fireEvent.press(screen.getByRole('switch', { name: 'Online sharing for Curtis Demo' }));
    await waitFor(() => expect(stopPublicPreviewShare).toHaveBeenCalledWith('link-1'));
  });

  it('offers Premium instead of the Online sharing switch without entitlement', async () => {
    const onOpenSettings = jest.fn();
    await renderSheet(
      managedClient([demo()], {
        getPreviewCapabilities: jest.fn(async () => ({
          publicSharing: 'premium-required' as const,
        })),
      }),
      { onOpenSettings },
    );
    await fireEvent.press(
      await screen.findByRole('button', {
        name: 'Manage Online sharing in Verity Premium',
      }),
    );
    expect(onOpenSettings).toHaveBeenCalled();
    expect(screen.queryByRole('switch', { name: 'Online sharing for Curtis Demo' })).toBeNull();
  });

  it('marks a server the agent started without approval as not shared yet', async () => {
    await renderSheet(
      managedClient([
        demo({
          approved: false,
          instance: { ...demo().instance!, url: null, awaitingApproval: true, localOn: false },
        }),
      ]),
    );
    expect(await screen.findByText('not shared yet')).toBeTruthy();
    expect(
      screen.getByRole('switch', { name: 'Local for Curtis Demo' }).props.accessibilityState,
    ).toMatchObject({ checked: false });
  });

  it('asks the agent to fix a crashed server and shows its last output', async () => {
    const onAskAgent = jest.fn();
    const crashed = demo({
      instance: {
        ...demo().instance!,
        state: 'crashed',
        desired: 'stopped',
        url: null,
        detail: 'The server exited with code 1',
      },
    });
    await renderSheet(managedClient([crashed]), { onAskAgent });
    await fireEvent.press(
      await screen.findByRole('button', { name: /Curtis Demo, Crashed\. View output/u }),
    );
    expect(await screen.findByText('LAST OUTPUT')).toBeTruthy();
    expect(await screen.findByText('Listening')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Ask the agent to fix it' }));
    expect(onAskAgent).toHaveBeenCalledWith(
      expect.stringContaining('verity-dev-server logs "Curtis Demo"'),
    );
  });

  // Stop from the details ends both accesses; a public link asks first.
  it('keeps overview switches disabled while Stop from details revokes the link', async () => {
    let complete!: () => void;
    const pending = new Promise<void>((resolve) => {
      complete = resolve;
    });
    const stopPublicPreviewShare = jest.fn(async () => pending);
    const setManagedDevServerLocal = jest.fn();
    answer('Stop sharing');
    await renderSheet(
      managedClient([demo()], {
        listPublicPreviewShares: jest.fn(async () => [link()]),
        stopPublicPreviewShare,
        setManagedDevServerLocal,
      }),
    );
    await screen.findByRole('link', { name: 'Open the public link of Curtis Demo' });
    await fireEvent.press(screen.getByRole('button', { name: /Curtis Demo, Running\. Details/u }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Stop' }));
    await waitFor(() => expect(stopPublicPreviewShare).toHaveBeenCalled());
    expect(screen.getByRole('button', { name: 'Restart' }).props.accessibilityState.disabled).toBe(
      true,
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Back to preview targets' }));
    const toggle = screen.getByRole('switch', { name: 'Local for Curtis Demo' });
    expect(toggle.props.accessibilityState.disabled).toBe(true);
    await fireEvent.press(toggle);
    expect(setManagedDevServerLocal).not.toHaveBeenCalled();
    await act(async () => complete());
  });

  it('stops the public link and the server from the details after confirming', async () => {
    const stopPublicPreviewShare = jest.fn(async () => undefined);
    const controlManagedDevServer = jest.fn(async () => demo());
    answer('Stop sharing');
    await renderSheet(
      managedClient([demo()], {
        listPublicPreviewShares: jest.fn(async () => [link()]),
        stopPublicPreviewShare,
        controlManagedDevServer,
      }),
    );
    await screen.findByRole('link', { name: 'Open the public link of Curtis Demo' });
    await fireEvent.press(screen.getByRole('button', { name: /Curtis Demo, Running\. Details/u }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Stop' }));
    await waitFor(() =>
      expect(controlManagedDevServer).toHaveBeenCalledWith('session-one', 'srv-1', 'stop'),
    );
    expect(stopPublicPreviewShare).toHaveBeenCalledWith('link-1');
  });

  it('asks the agent to save an unmanaged server as an entry', async () => {
    const onAskAgent = jest.fn();
    await renderSheet(managedClient([demo()]), { onAskAgent });
    await fireEvent.press(await screen.findByRole('button', { name: 'Save API as an entry' }));
    expect(onAskAgent).toHaveBeenCalledWith(expect.stringContaining('verity-dev-server add'));
  });
});

it('explains first online sharing before publishing and Ask in chat cancels', async () => {
  await AsyncStorage.removeItem('verity.hints.v1.preview-and-sharing');
  const createSessionPortPreviewShare = jest.fn(async () => portShare());
  const onAskHelp = jest.fn();
  await renderSheet(makeClient({ createSessionPortPreviewShare }), { onAskHelp });
  await fireEvent.press(await screen.findByRole('button', { name: 'Vite on port 5173' }));
  jest.spyOn(Alert, 'alert').mockImplementation((_title, _message, buttons) => {
    buttons?.find((button) => button.text === '1 hour')?.onPress?.();
  });
  await screen.findByRole('switch', { name: 'Online sharing' });
  await fireEvent.press(screen.getByRole('switch', { name: 'Online sharing' }));
  await screen.findByText('Ask in chat');
  expect(createSessionPortPreviewShare).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByText('Ask in chat'));
  await waitFor(() =>
    expect(onAskHelp).toHaveBeenCalledWith('How does Shared online preview sharing work?'),
  );
  expect(createSessionPortPreviewShare).not.toHaveBeenCalled();
});
