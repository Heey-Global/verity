import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import { McpAppCard } from '../components/McpAppCard';
import type { McpAppCardEvent } from '../components/McpAppCard.shared';

const mockGetDocument = jest.fn(
  async (_session: string, _app: string, _signal: AbortSignal) => '<p>SDK app</p>',
);
const mockCall = jest.fn(async () => ({ content: [] }));
const mockBridges: Array<{
  close: jest.Mock;
  oninitialized?: () => void;
  onsizechange?: (size: { height: number }) => void;
  oncalltool?: (call: { name: string; arguments: Record<string, unknown> }) => Promise<unknown>;
  sendToolInput: jest.Mock;
  sendToolResult: jest.Mock;
  setHostContext: jest.Mock;
  ondownloadfile?: (params: unknown) => Promise<unknown>;
}> = [];
jest.mock('../lib/client', () => ({
  createVerityClient: () => ({ getMcpAppDocument: mockGetDocument, callMcpAppTool: mockCall }),
}));
jest.mock('expo-crypto', () => ({ randomUUID: () => '50cccf75-0b30-45fc-9e53-c8d5a5c03f80' }));
const mockDownload = jest.fn(async (_params: unknown) => ({}));
jest.mock('../lib/mcpAppDownload.native', () => ({
  downloadMcpAppFiles: (params: unknown) => mockDownload(params),
}));
jest.mock('expo-localization', () => ({ getLocales: () => [{ languageTag: 'en-GB' }] }));
jest.mock('react-native-webview', () => {
  const React = require('react');
  const { View } = require('react-native');
  return {
    __esModule: true,
    default: React.forwardRef((props: object, ref: unknown) => {
      React.useImperativeHandle(ref, () => ({ injectJavaScript: jest.fn() }));
      return <View {...props} />;
    }),
  };
});
jest.mock('@modelcontextprotocol/ext-apps/app-bridge', () => ({
  AppBridge: class {
    close = jest.fn(async () => undefined);
    sendToolInput = jest.fn(async () => undefined);
    sendToolResult = jest.fn(async () => undefined);
    setHostContext = jest.fn();
    constructor() {
      mockBridges.push(this);
    }
    async connect(transport: { start(): Promise<void> }) {
      await transport.start();
    }
  },
  McpUiToolResultNotificationSchema: { parse: (value: unknown) => value },
}));

const event: McpAppCardEvent = {
  t: 'mcp_app',
  appId: '00000000-0000-4000-8000-000000000001',
  projectId: 'p',
  sessionId: 's',
  turnId: 't',
  connectionId: 'c',
  connectionFingerprint: 'fingerprint',
  toolName: 'list_documents',
  resourceUri: 'ui://documents',
  input: { query: 'latest' },
  result: { content: [{ type: 'text', text: 'Saved document result' }] },
};

beforeEach(() => {
  jest.spyOn(AppState, 'addEventListener').mockReturnValue({ remove: jest.fn() });
  mockBridges.length = 0;
  mockGetDocument.mockClear();
  mockCall.mockClear();
  Object.defineProperty(AppState, 'currentState', { value: 'active', configurable: true });
});

afterEach(() => jest.restoreAllMocks());

it('loads authenticated HTML, preserves inputs/results and revokes the bridge before blocked navigation', async () => {
  await render(<McpAppCard event={event} />);
  const view = await screen.findByTestId('mcp-app-webview');
  expect(view.props.source.html).toContain('sandbox="allow-scripts"');
  expect(view.props.sharedCookiesEnabled).toBe(false);
  expect(view.props.allowFileAccess).toBe(false);
  expect(view.props.mediaCapturePermissionGrantType).toBe('deny');
  const bridge = mockBridges[0]!;
  await act(async () => bridge.oninitialized?.());
  expect(bridge.sendToolInput).toHaveBeenCalledWith({ arguments: event.input });
  expect(bridge.sendToolResult).toHaveBeenCalledWith(event.result);
  await act(async () => {
    await bridge.oncalltool?.({ name: 'refresh', arguments: {} });
  });
  expect(mockCall).toHaveBeenCalledWith(
    's',
    event.appId,
    { name: 'refresh', arguments: {} },
    expect.any(AbortSignal),
  );
  let allowed: boolean | undefined;
  await act(() => {
    allowed = view.props.onShouldStartLoadWithRequest({ url: 'https://untrusted.example' });
  });
  expect(allowed).toBe(false);
  expect(bridge.close).toHaveBeenCalled();
  expect(mockGetDocument.mock.calls[0]![2].aborted).toBe(true);
  await expect(bridge.oncalltool?.({ name: 'refresh', arguments: {} })).rejects.toThrow('closed');
  expect(screen.getByText('Saved document result')).toBeOnTheScreen();
  await fireEvent.press(screen.getByText('Try again'));
  await screen.findByTestId('mcp-app-webview');
  expect(mockBridges).toHaveLength(2);
});

it('disposes old instances on app changes, backgrounding and unmount, and starts fresh on resume', async () => {
  let stateChange: ((state: AppStateStatus) => void) | undefined;
  const subscription = jest
    .spyOn(AppState, 'addEventListener')
    .mockImplementation((_kind, listener) => {
      stateChange = listener;
      return { remove: jest.fn() };
    });
  const { rerender, unmount } = await render(<McpAppCard event={event} />);
  await screen.findByTestId('mcp-app-webview');
  await act(async () => mockBridges[0]!.oninitialized?.());
  await act(() => mockBridges[0]!.onsizechange?.({ height: 5000 }));
  expect(screen.getByTestId('mcp-app-webview')).toHaveStyle({ height: 800 });
  await act(() => mockBridges[0]!.onsizechange?.({ height: 1 }));
  expect(screen.getByTestId('mcp-app-webview')).toHaveStyle({ height: 120 });
  // The tool result notification carries the result of the call that created the card,
  // once. Re-sending on a changed event handed views the answer of their own later calls.
  const changedResult = { content: [{ type: 'text', text: 'Updated document result' }] };
  await rerender(<McpAppCard event={{ ...event, result: changedResult }} />);
  await act(async () => undefined);
  expect(mockBridges[0]!.sendToolResult).toHaveBeenCalledTimes(1);
  // iPadOS goes `inactive` for Stage Manager or system sheets; the view must survive it.
  await act(() => stateChange?.('inactive'));
  expect(screen.getByTestId('mcp-app-webview')).toBeOnTheScreen();
  expect(mockBridges[0]!.close).not.toHaveBeenCalled();
  await rerender(
    <McpAppCard event={{ ...event, appId: '00000000-0000-4000-8000-000000000002' }} />,
  );
  await waitFor(() => expect(mockBridges).toHaveLength(2));
  expect(mockBridges[0]!.close).toHaveBeenCalled();
  await act(() => stateChange?.('background'));
  expect(screen.queryByTestId('mcp-app-webview')).toBeNull();
  expect(mockBridges[1]!.close).toHaveBeenCalled();
  await act(() => stateChange?.('active'));
  await screen.findByTestId('mcp-app-webview');
  expect(mockBridges).toHaveLength(3);
  await unmount();
  expect(mockBridges[2]!.close).toHaveBeenCalled();
  subscription.mockRestore();
});

it('shows the last result after initialization times out and permits a controlled retry', async () => {
  jest.useFakeTimers();
  try {
    await render(<McpAppCard event={event} />);
    await act(async () => undefined);
    await act(() => jest.advanceTimersByTime(15_000));
    expect(screen.getByText('The interactive app could not be loaded.')).toBeOnTheScreen();
    expect(screen.getByText('Saved document result')).toBeOnTheScreen();
    expect(mockBridges[0]!.close).toHaveBeenCalled();
  } finally {
    jest.useRealTimers();
  }
});

it('offers downloads to the view and tells it about a new width only', async () => {
  await render(<McpAppCard event={event} />);
  await screen.findByTestId('mcp-app-webview');
  const bridge = mockBridges[0]!;
  const download = {
    contents: [{ type: 'resource', resource: { uri: 'file:///a.txt', text: 'a' } }],
  };
  await expect(bridge.ondownloadfile?.(download)).resolves.toEqual({});
  expect(mockDownload).toHaveBeenCalledWith(download);
  const container = screen.getByTestId('mcp-app-webview').parent!;
  const layout = async (width: number, height: number) =>
    await fireEvent(container, 'layout', {
      nativeEvent: { layout: { x: 0, y: 0, width, height } },
    });
  const before = bridge.setHostContext.mock.calls.length;
  await layout(600, 400);
  // A keyboard or list movement changes the height or position, not the width.
  await layout(600, 300);
  await layout(600.2, 300);
  expect(bridge.setHostContext).toHaveBeenCalledTimes(before + 1);
  await layout(700, 300);
  expect(bridge.setHostContext).toHaveBeenCalledTimes(before + 2);
});
