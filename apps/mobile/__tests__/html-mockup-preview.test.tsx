import { act, render, screen } from '@testing-library/react-native';
import { Platform } from 'react-native';

import { HtmlMockupPreview } from '../components/session/HtmlMockupPreview';
import {
  PREVIEW_CACHE_LIMIT,
  clearMockupPreviewCache,
} from '../components/session/mockupPreviewDocument';

const mockGetDocument = jest.fn(
  async (_sessionId: string, _attachment: string, _signal: AbortSignal) =>
    '<details><summary>Plans</summary></details>',
);

function deferPreview() {
  let finish!: () => void;
  mockGetDocument.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve('<details><summary>Plans</summary></details>');
      }),
  );
  return () => finish();
}

const mockPreviewStatus = jest.fn();
jest.mock('../components/session/mockupPreviewDocument', () => {
  const actual = jest.requireActual<typeof import('../components/session/mockupPreviewDocument')>(
    '../components/session/mockupPreviewDocument',
  );
  return {
    ...actual,
    MockupPreviewStatus: (props: Parameters<typeof actual.MockupPreviewStatus>[0]) => {
      mockPreviewStatus(props);
      return <actual.MockupPreviewStatus {...props} />;
    },
  };
});

const mockEndpointListeners: (() => void)[] = [];
jest.mock('../lib/client', () => ({
  createVerityClient: () => ({ getMockupPreviewDocument: mockGetDocument }),
  subscribeVerityBaseUrl: (listener: () => void) => {
    mockEndpointListeners.push(listener);
    return () => undefined;
  },
}));
jest.mock('react-native-webview', () => ({
  __esModule: true,
  default: require('react-native').View,
}));

// Runs before any other test loads a preview, so the cache is not yet watching
// the endpoint when this load starts.
it('does not keep a first load that was still running when the endpoint changed', async () => {
  let finish: (html: string) => void = () => undefined;
  mockGetDocument.mockImplementationOnce(
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
  );
  const first = await render(<HtmlMockupPreview sessionId="s0" attachment="first" name="First" />);
  expect(mockEndpointListeners.length).toBeGreaterThan(0);
  for (const listener of mockEndpointListeners) listener();
  await act(async () => finish('<p>from the old server</p>'));
  await first.unmount();

  const finishReload = deferPreview();
  await render(<HtmlMockupPreview sessionId="s0" attachment="first" name="First" />);
  expect(screen.getByText('Loading mockup…')).toBeOnTheScreen();
  await act(() => finishReload());
  await screen.findByLabelText('First mockup');
});

it('loads the authorized preview into a local WebView without scripting or a bridge', async () => {
  const preview = await render(
    <HtmlMockupPreview sessionId="embedded-session" attachment="saved-screen" name="Pricing" />,
  );
  const view = await screen.findByLabelText('Pricing mockup');

  expect(mockGetDocument).toHaveBeenCalledWith(
    'embedded-session',
    'saved-screen',
    expect.any(AbortSignal),
  );
  expect(view.props).toMatchObject({
    source: { html: '<details><summary>Plans</summary></details>', baseUrl: 'about:blank' },
    javaScriptEnabled: false,
    incognito: Platform.OS === 'ios',
    sharedCookiesEnabled: false,
    allowFileAccess: false,
    allowFileAccessFromFileURLs: false,
    allowUniversalAccessFromFileURLs: false,
  });
  expect(view.props).not.toHaveProperty('onMessage');
  const { onShouldStartLoadWithRequest } = view.props as {
    onShouldStartLoadWithRequest: (request: { url: string }) => boolean;
  };
  expect(onShouldStartLoadWithRequest({ url: 'about:blank' })).toBe(true);
  expect(onShouldStartLoadWithRequest({ url: 'https://example.test/' })).toBe(false);
  const [, , signal] = mockGetDocument.mock.calls[0]!;
  await preview.unmount();
  expect(signal.aborted).toBe(true);
});

it('shows an unavailable state when the preview cannot be fetched', async () => {
  mockGetDocument.mockRejectedValueOnce(new Error('Unauthorized'));
  await render(
    <HtmlMockupPreview
      sessionId="embedded-session"
      attachment="unavailable-screen"
      name="Missing"
    />,
  );
  expect(await screen.findByText('The mockup could not be loaded.')).toBeOnTheScreen();
  expect(screen.queryByLabelText('Missing mockup')).toBeNull();
});

describe('kept previews', () => {
  beforeEach(() => {
    clearMockupPreviewCache();
    mockGetDocument.mockClear();
  });

  it('shows a screen swiped back to at once, without loading it again', async () => {
    const first = await render(<HtmlMockupPreview sessionId="s1" attachment="kept" name="Kept" />);
    await screen.findByLabelText('Kept mockup');
    await first.unmount();
    mockPreviewStatus.mockClear();

    await render(<HtmlMockupPreview sessionId="s1" attachment="kept" name="Kept" />);
    // Present on the first render: no "Loading mockup…" in between.
    expect(screen.getByLabelText('Kept mockup')).toBeOnTheScreen();
    expect(mockPreviewStatus).not.toHaveBeenCalled();
    expect(screen.queryByText('Loading mockup…')).toBeNull();
    expect(mockGetDocument).toHaveBeenCalledTimes(1);
  });

  it('loads a kept preview again after the server endpoint changes', async () => {
    const first = await render(
      <HtmlMockupPreview sessionId="s1" attachment="moved" name="Moved" />,
    );
    await screen.findByLabelText('Moved mockup');
    await first.unmount();
    // Unpairing or switching servers: what was authorized there is not here.
    for (const listener of mockEndpointListeners) listener();

    const finishReload = deferPreview();
    await render(<HtmlMockupPreview sessionId="s1" attachment="moved" name="Moved" />);
    expect(screen.getByText('Loading mockup…')).toBeOnTheScreen();
    await act(() => finishReload());
    await screen.findByLabelText('Moved mockup');
    expect(mockGetDocument).toHaveBeenCalledTimes(2);
  });

  it('does not keep a preview whose load began before the endpoint changed', async () => {
    let finish: (html: string) => void = () => undefined;
    mockGetDocument.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    // The very first load of the app, still running when the endpoint changes.
    const first = await render(<HtmlMockupPreview sessionId="s1" attachment="late" name="Late" />);
    for (const listener of mockEndpointListeners) listener();
    await act(async () => finish('<p>from the old server</p>'));
    await first.unmount();

    const finishReload = deferPreview();
    await render(<HtmlMockupPreview sessionId="s1" attachment="late" name="Late" />);
    expect(screen.getByText('Loading mockup…')).toBeOnTheScreen();
    await act(() => finishReload());
    await screen.findByLabelText('Late mockup');
  });

  it('keeps previews per session, as each session authorizes its own', async () => {
    const first = await render(<HtmlMockupPreview sessionId="s1" attachment="shared" name="A" />);
    await screen.findByLabelText('A mockup');
    await first.unmount();
    await render(<HtmlMockupPreview sessionId="s2" attachment="shared" name="B" />);
    await screen.findByLabelText('B mockup');
    expect(mockGetDocument).toHaveBeenCalledTimes(2);
  });

  it('forgets the oldest previews beyond its bound', async () => {
    const big = 'x'.repeat(PREVIEW_CACHE_LIMIT / 2 + 1);
    mockGetDocument.mockImplementation(async () => big);
    for (const attachment of ['one', 'two']) {
      const view = await render(
        <HtmlMockupPreview sessionId="s1" attachment={attachment} name="P" />,
      );
      await screen.findByLabelText('P mockup');
      await view.unmount();
    }
    const finishReload = deferPreview();
    await render(<HtmlMockupPreview sessionId="s1" attachment="one" name="P" />);
    expect(screen.getByText('Loading mockup…')).toBeOnTheScreen();
    await act(() => finishReload());
    await screen.findByLabelText('P mockup');
    expect(mockGetDocument).toHaveBeenCalledTimes(3);
  });
});
