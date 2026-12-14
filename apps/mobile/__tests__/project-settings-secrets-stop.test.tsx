// Project settings: the Secrets row while the project's secrets are stopped (ADR 0038).
import { render, screen } from '@testing-library/react-native';

jest.mock('expo-clipboard', () => require('./support/settingsHarness').clipboardMock());
jest.mock('expo-router', () => require('./support/settingsHarness').expoRouterMock());
jest.mock('../lib/client', () => require('./support/settingsHarness').clientMock());
jest.mock('../lib/homePreferences', () => ({ useNewDesignChoice: () => false }));

import ProjectSettingsIndexScreen from '../app/project/[id]/settings/index';
import { makeClient, makeDetail } from './support/projectHarness';
import {
  mockCreateVerityClient,
  resetSettingsHarness,
  setSearchParams,
} from './support/settingsHarness';

beforeEach(() => setSearchParams({ id: 'p/1' }));
afterEach(() => {
  resetSettingsHarness();
  jest.restoreAllMocks();
});

// Someone with Manage learns of a stop (a canary may have fired) without opening Secrets.
it.each([
  [true, 'Stopped'],
  [false, '1'],
])('marks the Secrets row while stopped (%s)', async (stopped, shown) => {
  const detail = makeDetail();
  const client = makeClient({
    detail: {
      ...detail,
      viewer: { canExecute: true, canCode: true, canManage: true, isAdministrator: false },
    },
  });
  Object.assign(client, {
    safeSecrets: {
      list: jest.fn().mockResolvedValue({ viewerId: 'anna', secrets: [{ id: 'stripe' }] }),
      emergencyStop: {
        get: jest.fn().mockResolvedValue(
          stopped
            ? {
                projectId: 'p/1',
                stopped: true,
                sequence: 2,
                since: '2026-12-13T14:32:00Z',
                cause: { kind: 'manual', personId: 'anna' },
              }
            : { projectId: 'p/1', stopped: false, lastSequence: 0 },
        ),
      },
    },
  });
  mockCreateVerityClient.mockReturnValue(client);
  await render(<ProjectSettingsIndexScreen />);
  expect(await screen.findByText(shown)).toBeOnTheScreen();
  expect(screen.queryByText(stopped ? '1' : 'Stopped')).toBeNull();
});
