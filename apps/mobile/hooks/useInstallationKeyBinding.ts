import type { VerityClient } from '@verity/mobile';
import { useEffect } from 'react';
import { Platform } from 'react-native';

import { getAuthTokenId, getStoredAuthTokenId } from '../lib/authToken';
import { getBrowserSession } from '../lib/browserSession';
import { isDemoMode } from '../lib/demoMode';
import { browserInstallationKeys } from '../lib/installationKeyBrowser';
import { nativeInstallationKeys } from '../lib/installationKeyNative';
import { getServerProfile } from '../lib/serverProfile';

/**
 * Bind this installation's key to its device entry once, for devices paired
 * before installation keys existed. With the key bound, the next pairing of this
 * installation replaces the entry instead of adding a second one. Best effort and
 * silent: a failure only means it is tried again on the next launch.
 */
export function useInstallationKeyBinding(client: VerityClient | null, baseUrl: string | null) {
  useEffect(() => {
    if (client === null || isDemoMode()) return;
    void (async () => {
      const browser = Platform.OS === 'web' ? getBrowserSession() : null;
      const serverId = browser?.serverId ?? getServerProfile()?.serverId;
      const deviceId =
        browser?.tokenId ?? getAuthTokenId(baseUrl) ?? (await getStoredAuthTokenId(baseUrl));
      if (serverId === undefined || deviceId === null) return;
      const keys = Platform.OS === 'web' ? browserInstallationKeys : nativeInstallationKeys;
      await keys.bindInstallationKeyOnce(client, serverId, deviceId);
    })().catch(() => undefined);
  }, [client, baseUrl]);
}
