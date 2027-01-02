import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import * as Clipboard from 'expo-clipboard';
import { Alert, Linking, Platform, Share } from 'react-native';
import type {
  LocalPreviewShare,
  ManagedDevServer,
  PublicPreviewShare,
  SessionPreview,
  VerityClient,
} from '@verity/mobile';
import { localPreviewReachable } from '@verity/mobile';

import { markFeatureHintSeen } from '../../lib/featureHints';
import { PreviewCardProvider, useSessionPreviews, useShownPreviewCard } from './SessionPreviews';

jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return { useFocusEffect: (effect: () => void) => useEffect(effect, [effect]) };
});
jest.mock('@verity/mobile', () => ({
  ...jest.requireActual<object>('@verity/mobile'),
  localPreviewReachable: jest.fn(async () => true),
}));
jest.mock('../../lib/liveConnection', () => ({ subscribeLiveRefresh: () => () => undefined }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(async () => true) }));
jest.mock('react-native-webview', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  return { __esModule: true, default: (props: object) => <View {...props} /> };
});

const reachable = jest.mocked(localPreviewReachable);
const inAnHour = () => new Date(Date.now() + 3_600_000);

let shown: SessionPreview[] | null;
let server: ManagedDevServer;
let links: PublicPreviewShare[];
let shares: LocalPreviewShare[];
const ask = jest.fn();
const settings = jest.fn();
const help = jest.fn();

const preview = (patch: Partial<SessionPreview> = {}): SessionPreview => ({
  id: 'shop',
  name: 'Shop',
  kind: 'website',
  path: null,
  serverId: 'server-1',
  startPage: '/',
  updatedAt: '',
  ...patch,
});
const run = () => {
  server = {
    ...server,
    instance: {
      id: 'run-1',
      sessionId: 's1',
      state: 'running',
      desired: 'running',
      detail: null,
      url: 'http://verity.local:8104',
      localShareId: 'local-1',
      sandboxPort: 41_000,
      awaitingApproval: false,
      localOn: true,
      restartToApply: false,
      startedAt: null,
    },
  };
  return server;
};
const link = (patch: Partial<PublicPreviewShare> = {}): PublicPreviewShare => ({
  id: 'link-1',
  projectId: 'p1',
  sessionId: 's1',
  devServerId: null,
  managedInstanceId: 'run-1',
  targetKind: 'dev-server',
  targetPort: 41_000,
  staticPath: null,
  state: 'active',
  publicOrigin: 'https://k7m2p9.preview.example.com',
  pin: '482913',
  expiresAt: inAnHour().toISOString(),
  createdAt: '',
  failure: null,
  ...patch,
});

const client = {
  listSessionPreviews: jest.fn(async () => shown),
  listManagedDevServers: jest.fn(async () => [server]),
  listPublicPreviewShares: jest.fn(async () => links),
  listSessionLocalPreviewShares: jest.fn(async () => shares),
  getPreviewCapabilities: jest.fn(async () => ({ publicSharing: 'available' as string })),
  getPreviewPage: jest.fn(async () => '<h1>Report</h1>'),
  approveManagedDevServer: jest.fn(async () => {
    server = { ...server, approved: true };
    return [server];
  }),
  controlManagedDevServer: jest.fn(async () => run()),
  setManagedDevServerLocal: jest.fn(async () => run()),
  createSessionLocalPreviewShare: jest.fn(async (_id: string, body: { staticPath?: string }) => {
    const share = {
      id: 'local-2',
      url: 'http://verity.local:8105',
      projectId: 'p1',
      sessionId: 's1',
      targetPort: null,
      staticPath: body.staticPath ?? null,
      expiresAt: inAnHour(),
    };
    shares = [share];
    return share;
  }),
  createSessionPortPreviewShare: jest.fn(async () => {
    links = [link()];
    return links[0]!;
  }),
  createSessionStaticPreviewShare: jest.fn(async (_id: string, body: { staticPath: string }) => {
    links = [
      link({ managedInstanceId: null, targetKind: 'static-folder', staticPath: body.staticPath }),
    ];
    return links[0]!;
  }),
  stopPublicPreviewShare: jest.fn(async () => {
    links = [];
  }),
};

function ToolCard({ result }: { result: unknown }) {
  return (
    <>{useShownPreviewCard({ name: 'verity_preview_show', state: 'completed', result } as never)}</>
  );
}
function Session({ card, enabled = true }: { card: unknown; enabled?: boolean }) {
  const previews = useSessionPreviews({
    client: client as unknown as VerityClient,
    sessionId: 's1',
    projectId: 'p1',
    detected: undefined,
    enabled,
    onAskAgent: ask,
    onAskHelp: help,
    onOpenSettings: settings,
  });
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return (
    <PreviewCardProvider value={previews.cards}>
      <ToolCard result={card} />
      <Text onPress={previews.show}>header button</Text>
      {previews.view}
    </PreviewCardProvider>
  );
}
const show = async (item = preview()) => {
  shown = [item];
  await render(
    <Session card={{ shown: true, preview: { id: item.id, name: item.name, kind: item.kind } }} />,
  );
  await waitFor(() => expect(client.listSessionPreviews).toHaveBeenCalled());
};
const press = async (name: string | RegExp) =>
  fireEvent.press(await screen.findByRole('button', { name }));

beforeEach(async () => {
  jest.clearAllMocks();
  reachable.mockResolvedValue(true);
  client.getPreviewCapabilities.mockResolvedValue({ publicSharing: 'available' });
  await markFeatureHintSeen('preview-and-sharing');
  links = [];
  shares = [];
  server = {
    id: 'server-1',
    name: 'Shop',
    command: 'npm run dev',
    workdir: 'apps/shop',
    approved: true,
    allowOnce: true,
    accessSwitches: true,
    secretBindings: [],
    instance: null,
    elsewhere: [],
  };
});

describe('opening', () => {
  it('starts an allowed app with one tap and shows its start page', async () => {
    await show(preview({ kind: 'api', startPage: '/docs' }));
    await press(/^Shop/);
    const app = await screen.findByTestId('preview-app');
    expect(app.props.source).toEqual({ uri: 'http://verity.local:8104/docs' });
    expect(client.controlManagedDevServer).toHaveBeenCalledWith('s1', 'server-1', 'start', {
      local: true,
    });
    expect(client.approveManagedDevServer).not.toHaveBeenCalled();
  });

  it('asks once before the first start and goes back when the answer is no', async () => {
    server = { ...server, approved: false };
    await show();
    await press(/^Shop/);
    expect(await screen.findByText('Start Shop?')).toBeTruthy();
    expect(screen.getByText('Visible on your local network.')).toBeTruthy();
    expect(screen.getByText('Runs “npm run dev” in apps/shop')).toBeTruthy();
    await press('Deny');
    await waitFor(() => expect(screen.queryByLabelText('Close preview')).toBeNull());
    expect(client.controlManagedDevServer).not.toHaveBeenCalled();

    await press(/^Shop/);
    await press('Allow for this session');
    await screen.findByTestId('preview-app');
    expect(client.approveManagedDevServer).toHaveBeenCalledWith(
      's1',
      'server-1',
      { command: 'npm run dev', workdir: 'apps/shop' },
      { scope: 'session' },
    );
  });

  it('opens a page without a server, a question or an address', async () => {
    await show(preview({ kind: 'page', serverId: null, path: 'out/report.html' }));
    await press(/^Shop/);
    const page = await screen.findByTestId('preview-page');
    expect(page.props.source).toEqual({ html: '<h1>Report</h1>', baseUrl: 'about:blank' });
    // Nothing of Verity may be within reach of the page.
    expect(page.props.onMessage).toBeUndefined();
    expect(page.props).toMatchObject({ domStorageEnabled: false, sharedCookiesEnabled: false });
    const leave = page.props.onShouldStartLoadWithRequest as (request: object) => boolean;
    expect(leave({ url: 'https://evil.example/?data=1' })).toBe(false);
    expect(client.createSessionLocalPreviewShare).not.toHaveBeenCalled();
  });

  it('keeps an app in its frame and hands other sites to the browser', async () => {
    const browser = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await show();
    await press(/^Shop/);
    const app = await screen.findByTestId('preview-app');
    const load = app.props.onShouldStartLoadWithRequest as (request: object) => boolean;
    expect(load({ url: 'http://verity.local:8104/cart', isTopFrame: true })).toBe(true);
    expect(load({ url: 'https://pay.example', isTopFrame: false })).toBe(true);
    expect(load({ url: 'http://verity.local:8105/', isTopFrame: true })).toBe(false);
    expect(browser).toHaveBeenCalledWith('http://verity.local:8105/');
    for (const url of ['verity://pair?code=1', 'tel:+49123', 'javascript:alert(1)'])
      expect(load({ url, isTopFrame: true })).toBe(false);
    expect(browser).toHaveBeenCalledTimes(1);
    await press('Open in browser');
    expect(browser).toHaveBeenLastCalledWith('http://verity.local:8104/');
  });

  it('offers the agent when the app does not run', async () => {
    client.controlManagedDevServer.mockImplementationOnce(async () => {
      server = run();
      server = {
        ...server,
        instance: { ...server.instance!, state: 'crashed', detail: 'exit code 1', url: null },
      };
      return server;
    });
    await show();
    await press(/^Shop/);
    expect(await screen.findByText('Shop isn’t working')).toBeTruthy();
    await press('Ask the agent to fix it');
    expect(ask).toHaveBeenCalledWith(
      expect.stringContaining('"Shop" isn\'t working (exit code 1)'),
    );
    expect(screen.queryByText('Shop isn’t working')).toBeNull();
  });

  it('uses the link away from home, and offers one when there is none', async () => {
    reachable.mockResolvedValue(false);
    run();
    await show();
    await press(/^Shop/);
    expect(await screen.findByText('You are not on your network')).toBeTruthy();
    links = [link()];
    await press('Create link');
    // The scrim and the button both close a sheet.
    await fireEvent.press(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);
    const app = await screen.findByTestId('preview-app');
    expect(app.props.source).toEqual({
      uri: 'https://k7m2p9.preview.example.com/?pin=482913',
    });
  });
});

describe('sharing', () => {
  it('creates a link only on Create link, with a PIN and the chosen time', async () => {
    await show(preview({ kind: 'page', serverId: null, path: 'out/report.html' }));
    await press('Share Shop');
    await press(/^Available for/);
    expect(client.createSessionStaticPreviewShare).not.toHaveBeenCalled();
    await fireEvent.press(await screen.findByRole('radio', { name: '24 hours' }));
    await press('Create link');
    expect(await screen.findByText('k7m2p9.preview.example.com')).toBeTruthy();
    expect(client.createSessionStaticPreviewShare).toHaveBeenCalledWith('s1', {
      pin: expect.stringMatching(/^\d{6}$/u) as string,
      ttlSeconds: 86_400,
      staticPath: 'out/report.html',
    });
    expect(screen.getByText('PIN 482 913')).toBeTruthy();
  });

  it('copies both addresses with a tap and sends link and PIN', async () => {
    run();
    links = [link()];
    const sheet = jest
      .spyOn(Share, 'share')
      .mockResolvedValue({ action: 'sharedAction', activityType: undefined });
    await show();
    await press('Share Shop');
    await press('Copy local address');
    expect(Clipboard.setStringAsync).toHaveBeenCalledWith('http://verity.local:8104');
    await press('Copy link and PIN');
    expect(Clipboard.setStringAsync).toHaveBeenLastCalledWith(
      expect.stringMatching(/k7m2p9\.preview\.example\.com[\s\S]*482913/u),
    );
    await press(/Copied|Send link and PIN/);
    expect(sheet).toHaveBeenCalledTimes(1);
  });

  it('stops a link after asking', async () => {
    run();
    links = [link()];
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    await show();
    await press('Share Shop');
    await press('Stop sharing');
    expect(client.stopPublicPreviewShare).not.toHaveBeenCalled();
    const [, , buttons] = alert.mock.calls[0]!;
    await act(async () => buttons!.find((button) => button.style === 'destructive')!.onPress!());
    expect(client.stopPublicPreviewShare).toHaveBeenCalledWith('link-1');
    expect(await screen.findByText('Available for')).toBeTruthy();
  });

  it('points to Premium instead of offering a link that cannot be made', async () => {
    client.getPreviewCapabilities.mockResolvedValue({ publicSharing: 'premium-required' });
    await show();
    await press('Share Shop');
    expect(await screen.findByText(/part of Verity Premium/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Create link' })).toBeNull();
    await press('Open settings');
    expect(settings).toHaveBeenCalled();
    // The dialog is a modal: left open, it would hide the settings behind it.
    await waitFor(() => expect(screen.queryByText(/part of Verity Premium/u)).toBeNull());
  });

  it('asks before the local address of a server running for a link alone', async () => {
    run();
    server = {
      ...server,
      approved: false,
      instance: { ...server.instance!, url: null, localOn: false },
    };
    await show();
    await press(/^Shop/);
    expect(await screen.findByText('Start Shop?')).toBeTruthy();
    expect(client.setManagedDevServerLocal).not.toHaveBeenCalled();
  });
});

describe('the header button', () => {
  const header = async () => fireEvent.press(screen.getByText('header button'));

  // A session still catching up holds back its background reads; a tap must not wait for them.
  it('keeps the list current once opened, even before background work is admitted', async () => {
    shown = [preview(), preview({ id: 'report', name: 'Report' })];
    await render(<Session card={null} enabled={false} />);
    expect(client.listSessionPreviews).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('header button'));
    expect(await screen.findByText('Report')).toBeTruthy();
    // Only the live subscription reads this, not the one-off refresh of the tap.
    expect(client.getPreviewCapabilities).toHaveBeenCalled();
  });

  it('opens a single preview at once and lists several', async () => {
    run();
    await show();
    await waitFor(() => expect(client.listPublicPreviewShares).toHaveBeenCalled());
    await act(async () => undefined);
    await header();
    expect(await screen.findByLabelText('Close preview')).toBeTruthy();
    await press('Close preview');

    shown = [preview(), preview({ id: 'api', name: 'Shop API', kind: 'api' })];
    await header();
    await press('Close preview');
    await header();
    expect(await screen.findByText('Previews')).toBeTruthy();
    expect(screen.getByText('Shop API')).toBeTruthy();
  });

  it('offers to ask the agent while there is nothing', async () => {
    shown = [];
    await render(<Session card={null} />);
    await act(async () => undefined);
    await header();
    expect(await screen.findByText('Nothing to preview yet')).toBeTruthy();
    await press('Ask the agent for a preview');
    expect(ask).toHaveBeenCalled();
  });

  it('lists the servers of a Server that knows no previews', async () => {
    shown = null;
    server = { ...server, accessSwitches: undefined };
    await render(<Session card={null} />);
    await act(async () => undefined);
    await header();
    await screen.findByTestId('preview-app');
    // Its start route takes no options.
    expect(client.controlManagedDevServer).toHaveBeenCalledWith('s1', 'server-1', 'start', {});
  });
});

it('names the browser with Safari’s compass on Apple devices only', async () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'android');
  run();
  await show();
  await press(/^Shop/);
  await screen.findByTestId('preview-app');
  const icons = JSON.stringify(screen.toJSON());
  platform.restore();
  expect(icons).not.toContain('compass');
});
