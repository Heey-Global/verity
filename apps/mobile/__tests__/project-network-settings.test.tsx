import { fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());

import ProjectNetworkScreen from '../app/project/[id]/settings/network';
import { makeClient } from './support/projectHarness';
import {
  mockCreateVerityClient,
  mockPush,
  resetSettingsHarness,
  setSearchParams,
} from './support/settingsHarness';

beforeEach(() => {
  setSearchParams({ id: 'p/1' });
});

afterEach(() => {
  resetSettingsHarness();
});

it('opens project network settings and routes administrators to the scoped global logs', async () => {
  const client = Object.assign(makeClient(), {
    getProjectEgress: jest.fn().mockResolvedValue({
      revision: 0,
      requests: {},
      grants: [],
      protection: 'unavailable',
      sandboxProtection: 'unknown',
    }),
    projectNetworkActivity: jest.fn().mockResolvedValue({ events: [], nextBefore: null }),
  });
  mockCreateVerityClient.mockReturnValue(client);
  await render(<ProjectNetworkScreen />);
  await screen.findByText('Unavailable');
  expect(client.getProjectEgress).toHaveBeenCalledWith('p/1', true);
  await fireEvent.press(screen.getByText('Show all in Logs'));
  expect(mockPush).toHaveBeenCalledWith({
    pathname: '/settings/audit-logs',
    params: { category: 'network', projectId: 'p/1' },
  });
});
