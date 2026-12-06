// The instance-wide connector screens as an invited member reaches them, through
// an older link or a screen that offered the way in. The server refuses each of
// their requests, so firing them only fills the screen with "forbidden".
import { render, screen } from '@testing-library/react-native';

jest.mock('expo-clipboard', () => require('./support/settingsHarness').clipboardMock());
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());

import MatrixScreen from '../app/settings/services/matrix/index';
import McpConnectionsScreen from '../app/settings/services/mcp/index';
import NetworkSharesScreen from '../app/settings/services/network-shares';
import AttendeeScreen from '../app/settings/services/attendee';
import ConnectionsScreen from '../app/settings/services/index';
import GoogleSettings from '../app/settings/google';
import {
  makeClient,
  mockCreateVerityClient,
  resetSettingsHarness,
} from './support/settingsHarness';

afterEach(() => resetSettingsHarness());

it.each([
  ['Connectors', ConnectionsScreen],
  ['Matrix', MatrixScreen],
  ['MCP', McpConnectionsScreen],
  ['Network shares', NetworkSharesScreen],
  ['Attendee', AttendeeScreen],
  ['Google', GoogleSettings],
])('tells a member who sets up %s instead of asking the server', async (_name, Screen) => {
  const client = makeClient('unlocked', {
    myProfile: jest.fn().mockResolvedValue({ role: 'member' }),
  });
  mockCreateVerityClient.mockReturnValue(client);
  await render(<Screen />);
  expect(await screen.findByText('Set up by an administrator')).toBeOnTheScreen();
  expect(screen.queryByText(/forbidden/i)).toBeNull();
  expect(client.getVeritySettings).not.toHaveBeenCalled();
  expect(client.listHttpMcpConnections).not.toHaveBeenCalled();
});
