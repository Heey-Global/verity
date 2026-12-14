import type { ManagedDevServerPlaceholders } from './managed-dev-server-placeholders.js';

/** For resolver tests whose secrets have no destinations: nothing goes out as a
 *  placeholder. Kept out of production code so no composition can skip placeholders. */
export const NO_DEV_SERVER_PLACEHOLDERS: Pick<ManagedDevServerPlaceholders, 'deliver' | 'release'> =
  {
    deliver: () =>
      Promise.resolve({ placeholders: new Map(), delivered: [], release: () => Promise.resolve() }),
    release: () => Promise.resolve(),
  };
