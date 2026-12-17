import { getRandomBytes } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

import { createInstallationKeys } from './installationKey';

/** The app's installation keys, kept in the Keychain. */
export const nativeInstallationKeys = createInstallationKeys({
  read: (key) => SecureStore.getItemAsync(key),
  // Readable after the first unlock, like the device token. THIS_DEVICE_ONLY
  // keeps it out of backups: a phone restored from this one's backup is another
  // installation and must not replace this one's entry.
  write: (key, value) =>
    SecureStore.setItemAsync(key, value, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    }),
  random: () => getRandomBytes(32),
});
