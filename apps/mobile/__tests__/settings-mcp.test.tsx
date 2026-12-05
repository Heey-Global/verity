// MCP connections — the list and the screen that adds one.
//
// They are two routes rather than a list with a form stapled underneath it,
// which puts one thing at risk: a connection created on the add screen is
// created against a list that is no longer mounted in front of the operator.
// The list reloads on focus for exactly that reason, and the first test below
// is what keeps it honest.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { VerityApiError } from '@verity/mobile';

jest.mock('expo-clipboard', () => require('./support/settingsHarness').clipboardMock());
jest.mock('react-native/Libraries/Linking/Linking', () =>
  require('./support/settingsHarness').linkingMock(),
);
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());

const mockRunMcpOAuth = jest.fn();
jest.mock('../lib/mcpOAuth', () => ({
  // The URL predicate stays real: it is what decides whether the Google
  // endpoints are filled in, and a stub of it would test nothing.
  ...jest.requireActual('../lib/mcpOAuth'),
  runMcpOAuth: (connection: unknown) => mockRunMcpOAuth(connection),
}));

import McpConnectionsScreen from '../app/settings/services/mcp/index';
import NewMcpConnectionScreen from '../app/settings/services/mcp/new';
import {
  makeClient,
  mockBack,
  mockCreateVerityClient,
  mockPush,
  refocus,
  resetSettingsHarness,
} from './support/settingsHarness';

type Connection = {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  authorizationConfigured: boolean;
  authType: 'none' | 'static' | 'oauth';
  oauthConnected: boolean;
  oauthClientId: string | null;
  oauthAuthorizationEndpoint: string | null;
  oauthTokenEndpoint: string | null;
  oauthScopes: string | null;
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeConnection(overrides: Partial<Connection> = {}): Connection {
  return {
    id: 'conn-1',
    name: 'gmail',
    url: 'https://mcp.example.test/gmail',
    enabled: true,
    authorizationConfigured: false,
    authType: 'none',
    oauthConnected: false,
    oauthClientId: null,
    oauthAuthorizationEndpoint: null,
    oauthTokenEndpoint: null,
    oauthScopes: null,
    ...overrides,
  };
}

const OAUTH_CONNECTION = makeConnection({
  authType: 'oauth',
  oauthClientId: 'client-id',
  oauthAuthorizationEndpoint: 'https://accounts.example.test/authorize',
  oauthTokenEndpoint: 'https://accounts.example.test/token',
  oauthScopes: 'openid',
});

afterEach(() => {
  resetSettingsHarness();
  mockRunMcpOAuth.mockReset();
  jest.restoreAllMocks();
});

describe('settings/services/mcp — the list', () => {
  it('shows the connections the server holds', async () => {
    const connection = makeConnection();
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        listHttpMcpConnections: jest.fn().mockResolvedValue([connection]),
      }),
    );
    await render(<McpConnectionsScreen />);

    expect(await screen.findByText(connection.name)).toBeOnTheScreen();
    expect(screen.getByText(connection.url)).toBeOnTheScreen();
  });

  // The add screen pops back to this one. Without a reload on focus the
  // connection the operator just created would be missing from the only list
  // that shows it, which reads as a save that did not happen.
  it('picks up a connection added on the other screen when focus returns', async () => {
    const listHttpMcpConnections = jest
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValue([makeConnection({ name: 'drive' })]);
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked', { listHttpMcpConnections }));
    await render(<McpConnectionsScreen />);

    expect(await screen.findByText('No MCP connections yet.')).toBeOnTheScreen();
    await act(async () => refocus());
    expect(await screen.findByText('drive')).toBeOnTheScreen();
  });

  it('does not let an older focus response replace the newest list', async () => {
    const first = deferred<Connection[]>();
    const listHttpMcpConnections = jest
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce([makeConnection({ name: 'newest' })]);
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked', { listHttpMcpConnections }));
    await render(<McpConnectionsScreen />);

    await act(async () => refocus());
    expect(await screen.findByText('newest')).toBeOnTheScreen();
    await act(async () => first.resolve([makeConnection({ name: 'stale' })]));

    expect(screen.queryByText('stale')).toBeNull();
    expect(screen.getByText('newest')).toBeOnTheScreen();
  });

  it('leads to the add screen rather than expanding a form in place', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    await render(<McpConnectionsScreen />);

    await fireEvent.press(await screen.findByLabelText('Add connection'));
    expect(mockPush).toHaveBeenCalledWith('/settings/services/mcp/new');
    expect(screen.queryByLabelText('Remote HTTPS MCP URL')).toBeNull();
  });

  it('reports an OAuth connection that has not been authorized yet', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        listHttpMcpConnections: jest.fn().mockResolvedValue([OAUTH_CONNECTION]),
      }),
    );
    await render(<McpConnectionsScreen />);

    expect(await screen.findByText('Not authorized')).toBeOnTheScreen();
    expect(screen.getByLabelText(`Connect OAuth for ${OAUTH_CONNECTION.name}`)).toBeOnTheScreen();
  });

  it('completes an OAuth authorization and re-reads the connection', async () => {
    const completeHttpMcpOAuth = jest.fn().mockResolvedValue(undefined);
    const listHttpMcpConnections = jest
      .fn()
      .mockResolvedValueOnce([OAUTH_CONNECTION])
      .mockResolvedValue([{ ...OAUTH_CONNECTION, oauthConnected: true }]);
    mockRunMcpOAuth.mockResolvedValue({
      kind: 'success',
      code: 'auth-code',
      state: 'state',
    });
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', { listHttpMcpConnections, completeHttpMcpOAuth }),
    );
    await render(<McpConnectionsScreen />);

    await fireEvent.press(
      await screen.findByLabelText(`Connect OAuth for ${OAUTH_CONNECTION.name}`),
    );

    await waitFor(() => expect(completeHttpMcpOAuth).toHaveBeenCalledTimes(1));
    expect(completeHttpMcpOAuth.mock.calls[0]?.[0]).toBe(OAUTH_CONNECTION.id);
    expect(await screen.findByText('Authorized')).toBeOnTheScreen();
  });

  // A cancelled browser sheet is not a failure: nothing was authorized, and
  // nothing should be sent to the server or reported as broken.
  it('sends nothing when the operator cancels the OAuth sheet', async () => {
    const completeHttpMcpOAuth = jest.fn();
    mockRunMcpOAuth.mockResolvedValue({ kind: 'cancelled' });
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        listHttpMcpConnections: jest.fn().mockResolvedValue([OAUTH_CONNECTION]),
        completeHttpMcpOAuth,
      }),
    );
    await render(<McpConnectionsScreen />);

    await fireEvent.press(
      await screen.findByLabelText(`Connect OAuth for ${OAUTH_CONNECTION.name}`),
    );

    await waitFor(() =>
      expect(screen.getByLabelText(`Connect OAuth for ${OAUTH_CONNECTION.name}`)).toBeEnabled(),
    );
    expect(completeHttpMcpOAuth).not.toHaveBeenCalled();
    expect(screen.queryByText('Could not authorize the MCP connection.')).toBeNull();
  });

  it('removes a connection only after the destructive confirmation', async () => {
    const connection = makeConnection();
    const deleteHttpMcpConnection = jest.fn().mockResolvedValue(undefined);
    const listHttpMcpConnections = jest
      .fn()
      .mockResolvedValueOnce([connection])
      .mockResolvedValue([]);
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', { listHttpMcpConnections, deleteHttpMcpConnection }),
    );
    await render(<McpConnectionsScreen />);

    await fireEvent.press(await screen.findByLabelText(`Remove ${connection.name} MCP connection`));
    expect(deleteHttpMcpConnection).not.toHaveBeenCalled();

    // The confirmation says what else it takes with it — removing a connection
    // also removes it from every project.
    expect(
      screen.getByText(`This also removes ${connection.name} from every project.`),
    ).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole('button', { name: 'Remove connection' }));

    await waitFor(() => expect(deleteHttpMcpConnection).toHaveBeenCalledWith(connection.id));
    expect(await screen.findByText('No MCP connections yet.')).toBeOnTheScreen();
  });

  // A server predating MCP connections has no endpoint to call. That is an empty
  // list, not a broken one — an error banner here would be a lie.
  it('shows an empty list, not an error, on a server without the endpoint', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', { listHttpMcpConnections: null }),
    );
    await render(<McpConnectionsScreen />);

    expect(await screen.findByText('No MCP connections yet.')).toBeOnTheScreen();
    expect(screen.queryByText('Could not load MCP connections.')).toBeNull();
    expect(screen.queryByLabelText('Add connection')).toBeNull();
  });

  it('says so when the list could not be loaded', async () => {
    mockCreateVerityClient.mockReturnValue(
      makeClient('unlocked', {
        listHttpMcpConnections: jest.fn().mockRejectedValue(new Error('offline')),
      }),
    );
    await render(<McpConnectionsScreen />);

    expect(await screen.findByText('Could not load MCP connections.')).toBeOnTheScreen();
  });

  it('renders a not-connected message when no server URL is configured', async () => {
    mockCreateVerityClient.mockReturnValue(null);
    await render(<McpConnectionsScreen />);
    expect(screen.getByText('Not connected')).toBeOnTheScreen();
  });
});

describe('settings/services/mcp/new — adding one', () => {
  it('will not submit until it has a name and a URL', async () => {
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked'));
    await render(<NewMcpConnectionScreen />);

    const add = await screen.findByLabelText('Add MCP connection');
    expect(add).toBeDisabled();

    await fireEvent.changeText(screen.getByLabelText('Connection name'), 'gmail');
    expect(add).toBeDisabled();
    await fireEvent.changeText(
      screen.getByLabelText('Remote HTTPS MCP URL'),
      'https://mcp.example.test/gmail',
    );
    await waitFor(() => expect(add).toBeEnabled());
  });

  // The server rejects a display-style name, and before this check the form only
  // reported "invalid request" after the round trip, with nothing to fix by.
  it('explains a name the server would reject and suggests one it accepts', async () => {
    const createHttpMcpConnection = jest.fn();
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked', { createHttpMcpConnection }));
    await render(<NewMcpConnectionScreen />);

    await fireEvent.changeText(await screen.findByLabelText('Connection name'), 'Heey Docs Privat');
    await fireEvent.changeText(
      screen.getByLabelText('Remote HTTPS MCP URL'),
      'https://mcp.example.test/mcp/privat',
    );

    expect(screen.getByText('Invalid name')).toBeOnTheScreen();
    expect(screen.getByText(/for example heey-docs-privat\./u)).toBeOnTheScreen();
    const add = screen.getByLabelText('Add MCP connection');
    expect(add).toBeDisabled();

    await fireEvent.changeText(screen.getByLabelText('Connection name'), 'heey-docs-privat');
    expect(screen.queryByText('Invalid name')).toBeNull();
    await waitFor(() => expect(add).toBeEnabled());
    expect(createHttpMcpConnection).not.toHaveBeenCalled();
  });

  it('creates an unauthenticated connection and returns to the list', async () => {
    const createHttpMcpConnection = jest.fn().mockResolvedValue(undefined);
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked', { createHttpMcpConnection }));
    await render(<NewMcpConnectionScreen />);

    await fireEvent.changeText(await screen.findByLabelText('Connection name'), 'gmail');
    await fireEvent.changeText(
      screen.getByLabelText('Remote HTTPS MCP URL'),
      'https://mcp.example.test/gmail',
    );
    await fireEvent.press(screen.getByLabelText('Add MCP connection'));

    await waitFor(() => expect(createHttpMcpConnection).toHaveBeenCalledTimes(1));
    expect(createHttpMcpConnection.mock.calls[0]?.[0]).toEqual({
      name: 'gmail',
      url: 'https://mcp.example.test/gmail',
      authType: 'none',
    });
    // Back to the list, which reloads on focus and shows what was just created.
    await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  });

  it('creates only one connection when the add button is pressed twice quickly', async () => {
    const created = deferred<void>();
    const createHttpMcpConnection = jest.fn().mockReturnValue(created.promise);
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked', { createHttpMcpConnection }));
    await render(<NewMcpConnectionScreen />);

    await fireEvent.changeText(await screen.findByLabelText('Connection name'), 'gmail');
    await fireEvent.changeText(
      screen.getByLabelText('Remote HTTPS MCP URL'),
      'https://mcp.example.test/gmail',
    );
    const add = screen.getByLabelText('Add MCP connection');
    await act(async () => {
      await fireEvent.press(add);
      await fireEvent.press(add);
    });

    expect(createHttpMcpConnection).toHaveBeenCalledTimes(1);
    await act(async () => created.resolve());
  });

  it('sends a pasted Authorization header as a static credential', async () => {
    const createHttpMcpConnection = jest.fn().mockResolvedValue(undefined);
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked', { createHttpMcpConnection }));
    await render(<NewMcpConnectionScreen />);

    await fireEvent.changeText(await screen.findByLabelText('Connection name'), 'internal');
    await fireEvent.changeText(
      screen.getByLabelText('Remote HTTPS MCP URL'),
      'https://mcp.example.test/internal',
    );
    await fireEvent.changeText(
      screen.getByLabelText('Authorization header'),
      'Bearer token-fixture',
    );
    await fireEvent.press(screen.getByLabelText('Add MCP connection'));

    await waitFor(() => expect(createHttpMcpConnection).toHaveBeenCalledTimes(1));
    expect(createHttpMcpConnection.mock.calls[0]?.[0]).toEqual({
      name: 'internal',
      url: 'https://mcp.example.test/internal',
      authType: 'static',
      authorization: 'Bearer token-fixture',
    });
  });

  it('detects generic OAuth settings and permits automatic client registration', async () => {
    const createHttpMcpConnection = jest.fn().mockResolvedValue(undefined);
    const discoverHttpMcpOAuth = jest.fn().mockResolvedValue({
      authorizationEndpoint: 'https://identity.example/authorize',
      tokenEndpoint: 'https://identity.example/token',
      scopes: 'read,write',
      registrationAvailable: true,
    });
    const api = makeClient('unlocked', { createHttpMcpConnection });
    Object.assign(api, { discoverHttpMcpOAuth });
    mockCreateVerityClient.mockReturnValue(api);
    await render(<NewMcpConnectionScreen />);
    await fireEvent.changeText(await screen.findByLabelText('Connection name'), 'tools');
    await fireEvent.changeText(
      screen.getByLabelText('Remote HTTPS MCP URL'),
      'https://tools.example/mcp',
    );
    await fireEvent.press(screen.getByText('Use OAuth 2.0'));
    await fireEvent.press(screen.getByText('Detect OAuth settings'));
    expect(
      await screen.findByText('OAuth detected. Verity can register a client automatically.'),
    ).toBeOnTheScreen();
    expect(screen.getByLabelText('Add MCP connection')).toBeEnabled();
    await fireEvent.press(screen.getByLabelText('Add MCP connection'));
    await waitFor(() =>
      expect(createHttpMcpConnection).toHaveBeenCalledWith({
        name: 'tools',
        url: 'https://tools.example/mcp',
        authType: 'oauth',
        oauthAuthorizationEndpoint: 'https://identity.example/authorize',
        oauthTokenEndpoint: 'https://identity.example/token',
        oauthScopes: 'read,write',
      }),
    );
  });

  it('requires a client ID when the detected provider cannot register clients', async () => {
    const api = makeClient('unlocked');
    Object.assign(api, {
      discoverHttpMcpOAuth: jest.fn().mockResolvedValue({
        authorizationEndpoint: 'https://identity.example/authorize',
        tokenEndpoint: 'https://identity.example/token',
        scopes: '',
        registrationAvailable: false,
      }),
    });
    mockCreateVerityClient.mockReturnValue(api);
    await render(<NewMcpConnectionScreen />);
    await fireEvent.changeText(await screen.findByLabelText('Connection name'), 'tools');
    await fireEvent.changeText(
      screen.getByLabelText('Remote HTTPS MCP URL'),
      'https://tools.example/mcp',
    );
    await fireEvent.press(screen.getByText('Use OAuth 2.0'));
    await fireEvent.press(screen.getByText('Detect OAuth settings'));
    await screen.findByText('OAuth detected. This provider requires your own OAuth client ID.');
    expect(screen.getByLabelText('Add MCP connection')).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('OAuth client ID'), 'client');
    expect(screen.getByLabelText('Add MCP connection')).toBeEnabled();
  });

  it('keeps manual OAuth configuration available when discovery fails', async () => {
    const api = makeClient('unlocked');
    Object.assign(api, { discoverHttpMcpOAuth: jest.fn().mockRejectedValue(new Error('missing')) });
    mockCreateVerityClient.mockReturnValue(api);
    await render(<NewMcpConnectionScreen />);
    await fireEvent.changeText(await screen.findByLabelText('Connection name'), 'tools');
    await fireEvent.changeText(
      screen.getByLabelText('Remote HTTPS MCP URL'),
      'https://tools.example/mcp',
    );
    await fireEvent.press(screen.getByText('Use OAuth 2.0'));
    await fireEvent.press(screen.getByText('Detect OAuth settings'));
    await screen.findByLabelText('Authorization endpoint');
    expect(screen.getByLabelText('Add MCP connection')).toBeDisabled();
    await fireEvent.changeText(screen.getByLabelText('OAuth client ID'), 'client');
    await fireEvent.changeText(
      screen.getByLabelText('Authorization endpoint'),
      'https://identity.example/authorize',
    );
    await fireEvent.changeText(
      screen.getByLabelText('Token endpoint'),
      'https://identity.example/token',
    );
    expect(screen.getByLabelText('Add MCP connection')).toBeEnabled();
    expect(screen.getByText('Copy callback URL')).toBeOnTheScreen();
  });

  // A bare "OAuth not detected" sent people looking for a fault in their MCP
  // server when the Verity server had refused its address or could not resolve it.
  it('shows the server’s reason when OAuth detection fails', async () => {
    const reason =
      'heey-docs.example.ts.net resolves to 127.0.0.1 (loopback), which MCP connections may not reach.';
    const api = makeClient('unlocked');
    Object.assign(api, {
      discoverHttpMcpOAuth: jest
        .fn()
        .mockRejectedValue(new VerityApiError(400, reason, { code: 'address_refused' })),
    });
    mockCreateVerityClient.mockReturnValue(api);
    await render(<NewMcpConnectionScreen />);
    await fireEvent.changeText(await screen.findByLabelText('Connection name'), 'docs');
    await fireEvent.changeText(
      screen.getByLabelText('Remote HTTPS MCP URL'),
      'https://heey-docs.example.ts.net/mcp/privat',
    );
    await fireEvent.press(screen.getByText('Use OAuth 2.0'));
    await fireEvent.press(screen.getByText('Detect OAuth settings'));

    expect(await screen.findByText('OAuth not detected')).toBeOnTheScreen();
    expect(
      screen.getByText(`${reason} Check the URL or enter the provider settings under Advanced.`),
    ).toBeOnTheScreen();
  });

  it.each([
    ['a transport error', new Error('Network request failed')],
    ['a 400 without a discovery step', new VerityApiError(400, 'invalid request')],
    [
      'an unexpected setup failure',
      new VerityApiError(400, 'OAuth discovery failed. Check the server URL.', {
        code: 'setup_failed',
      }),
    ],
  ])('does not show %s as a detection reason', async (_label, failure) => {
    const api = makeClient('unlocked');
    Object.assign(api, {
      discoverHttpMcpOAuth: jest.fn().mockRejectedValue(failure),
    });
    mockCreateVerityClient.mockReturnValue(api);
    await render(<NewMcpConnectionScreen />);
    await fireEvent.changeText(await screen.findByLabelText('Connection name'), 'docs');
    await fireEvent.changeText(
      screen.getByLabelText('Remote HTTPS MCP URL'),
      'https://tools.example/mcp',
    );
    await fireEvent.press(screen.getByText('Use OAuth 2.0'));
    await fireEvent.press(screen.getByText('Detect OAuth settings'));

    expect(
      await screen.findByText('Check the URL or enter the provider settings under Advanced.'),
    ).toBeOnTheScreen();
  });

  it('explains a rejected connection instead of leaving the button silent', async () => {
    const createHttpMcpConnection = jest.fn().mockRejectedValue(new Error('bad url'));
    mockCreateVerityClient.mockReturnValue(makeClient('unlocked', { createHttpMcpConnection }));
    await render(<NewMcpConnectionScreen />);

    await fireEvent.changeText(await screen.findByLabelText('Connection name'), 'gmail');
    await fireEvent.changeText(
      screen.getByLabelText('Remote HTTPS MCP URL'),
      'http://10.0.0.1/mcp',
    );
    await fireEvent.press(screen.getByLabelText('Add MCP connection'));

    expect(await screen.findByText('bad url')).toBeOnTheScreen();
    expect(mockBack).not.toHaveBeenCalled();
  });

  it('renders a not-connected message when no server URL is configured', async () => {
    mockCreateVerityClient.mockReturnValue(null);
    await render(<NewMcpConnectionScreen />);
    expect(screen.getByText('Not connected')).toBeOnTheScreen();
  });
});
