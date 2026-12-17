import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  setVerityBaseUrl,
  getVerityBaseUrl,
  subscribeVerityBaseUrl,
  getActiveMeetingServerId,
  hydrateVerityBaseUrl,
} from './client';

const mockResetVeritySettingsStore = jest.fn();

jest.mock('./settingsStore', () => ({
  resetVeritySettingsStore: () => mockResetVeritySettingsStore(),
}));
jest.mock('./serverProfile', () => ({
  getServerProfile: () => null,
  hydrateServerProfile: jest.fn().mockResolvedValue(null),
}));
jest.mock('./authToken', () => ({
  clearAuthToken: jest.fn(),
  clearRejectedAuthToken: jest.fn(),
  getAuthToken: jest.fn(),
}));
jest.mock('./pinnedTransport', () => ({ createPinnedFetch: jest.fn() }));
jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));

beforeEach(() => {
  jest.clearAllMocks();
  (AsyncStorage.setItem as jest.Mock).mockResolvedValue(undefined);
});

it('invalidates cached settings when the selected server changes', async () => {
  await setVerityBaseUrl('https://server-a.test');
  mockResetVeritySettingsStore.mockClear();

  await setVerityBaseUrl('https://server-b.test');

  expect(mockResetVeritySettingsStore).toHaveBeenCalledTimes(1);
});

it('keeps the cache when the selected server is unchanged', async () => {
  await setVerityBaseUrl('https://server.test');
  mockResetVeritySettingsStore.mockClear();

  await setVerityBaseUrl('https://server.test/ignored/path');

  expect(mockResetVeritySettingsStore).not.toHaveBeenCalled();
});

it('notifies live consumers after the runtime endpoint changes', async () => {
  await setVerityBaseUrl('https://first.test');
  const seen: (string | null)[] = [];
  const unsubscribe = subscribeVerityBaseUrl(() => seen.push(getVerityBaseUrl()));
  await setVerityBaseUrl('https://second.test');
  expect(seen).toEqual(['https://second.test']);
  unsubscribe();
  await setVerityBaseUrl('https://third.test');
  expect(seen).toEqual(['https://second.test']);
});

it('scopes browser meetings to the authenticated origin without a native pairing profile', async () => {
  const previous = Platform.OS;
  Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
  const location = Object.getOwnPropertyDescriptor(window, 'location');
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { origin: 'https://browser.test' },
  });
  try {
    await hydrateVerityBaseUrl();
    expect(getActiveMeetingServerId()).toBe('web:https://browser.test');
    await setVerityBaseUrl('https://other.test');
    expect(getActiveMeetingServerId()).toBe('web:https://other.test');
  } finally {
    Object.defineProperty(Platform, 'OS', { configurable: true, value: previous });
    if (location) Object.defineProperty(window, 'location', location);
    else Reflect.deleteProperty(window, 'location');
  }
});

it('keeps the runtime connection and credential unchanged when cancelled during URL persistence', async () => {
  await setVerityBaseUrl('https://previous.test');
  const controller = new AbortController();
  const commit = jest.fn();
  const listener = jest.fn();
  const unsubscribe = subscribeVerityBaseUrl(listener);
  (AsyncStorage.setItem as jest.Mock).mockImplementationOnce(async () => {
    controller.abort();
  });
  await expect(
    setVerityBaseUrl('https://joining.test', controller.signal, commit),
  ).rejects.toThrow();
  expect(getVerityBaseUrl()).toBe('https://previous.test');
  expect(AsyncStorage.setItem).toHaveBeenLastCalledWith(
    'verity.serverUrl',
    'https://previous.test',
  );
  expect(commit).not.toHaveBeenCalled();
  expect(listener).not.toHaveBeenCalled();
  unsubscribe();
});
