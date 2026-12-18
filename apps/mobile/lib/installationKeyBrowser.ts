import { createInstallationKeys } from './installationKey';

/** A browser profile's installation keys, in local storage for this origin. */
export const browserInstallationKeys = createInstallationKeys({
  read: async (key) => globalThis.localStorage?.getItem(key) ?? null,
  write: async (key, value) => {
    if (globalThis.localStorage === undefined) throw new Error('No local storage.');
    globalThis.localStorage.setItem(key, value);
  },
  random: () => globalThis.crypto.getRandomValues(new Uint8Array(32)),
});
