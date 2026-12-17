// This installation's key for one server, and the proofs made with it.
//
// The app keeps one random Ed25519 secret per server in the Keychain; a browser
// keeps it in the profile's local storage for the server's origin. Pairing with
// a proof lets the server replace this installation's earlier entry instead of
// listing it twice (server: installation-proof.ts). Everything here is best
// effort: without a stored secret the device simply pairs as a new entry.
//
// No platform imports here: the browser session code must not load React
// Native (which replaces `fetch`), so each platform passes its own storage —
// installationKeyNative.ts and installationKeyBrowser.ts.
import {
  base64Url,
  bindingProofMessage,
  enrollmentProofMessage,
  installationProof,
  type InstallationProof,
  type VerityClient,
} from '@verity/mobile';

export interface InstallationKeyStorage {
  read(key: string): Promise<string | null>;
  write(key: string, value: string): Promise<void>;
  random(): Uint8Array;
}

const SECRET = /^[A-Za-z0-9_-]{43}$/u;
const secretKey = (serverId: string): string => `verity.installationKey.v1.${serverId}`;
const boundKey = (serverId: string): string => `verity.installationKeyBound.v1.${serverId}`;

function decode(value: string): Uint8Array {
  const binary = atob(value.replace(/-/g, '+').replace(/_/g, '/') + '=');
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export function createInstallationKeys(storage: InstallationKeyStorage) {
  // A pairing proof and the launch-time binding can ask at once on first use;
  // two racing creations would each keep a different secret.
  const inFlight = new Map<string, Promise<Uint8Array | null>>();

  /** This installation's secret for `serverId`, created on first use; null if it cannot be kept. */
  function installationSecret(serverId: string): Promise<Uint8Array | null> {
    const running = inFlight.get(serverId);
    if (running !== undefined) return running;
    const next = loadOrCreate(serverId).finally(() => inFlight.delete(serverId));
    inFlight.set(serverId, next);
    return next;
  }

  async function loadOrCreate(serverId: string): Promise<Uint8Array | null> {
    try {
      const stored = await storage.read(secretKey(serverId));
      if (stored !== null && SECRET.test(stored)) return decode(stored);
      const secret = storage.random();
      await storage.write(secretKey(serverId), base64Url(secret));
      // Read back: a secret that did not persist would prove an installation
      // that no longer exists after the next launch.
      return (await storage.read(secretKey(serverId))) === base64Url(secret) ? secret : null;
    } catch {
      return null;
    }
  }

  /** Remember that `deviceId` already carries this installation's key. */
  async function markInstallationBound(serverId: string, deviceId: string): Promise<void> {
    try {
      await storage.write(boundKey(serverId), deviceId);
    } catch {
      // Only costs one more binding request, answered "already bound".
    }
  }

  return {
    installationSecret,
    markInstallationBound,

    /** The proof to send with a pairing, or undefined when the server cannot take one. */
    async enrollmentProof(input: {
      serverId: string;
      enrollmentId: string;
      code: string;
      browser: boolean;
      supported: boolean;
    }): Promise<InstallationProof | undefined> {
      if (!input.supported) return undefined;
      const secret = await installationSecret(input.serverId);
      return secret === null ? undefined : installationProof(secret, enrollmentProofMessage(input));
    },

    /**
     * Bind this installation's key to a device paired before keys existed, once
     * per device entry. The server accepts it only from a valid credential,
     * signed over the device's own id, and never replaces a key already bound.
     */
    async bindInstallationKeyOnce(
      client: Pick<VerityClient, 'bindInstallationKey'>,
      serverId: string,
      deviceId: string,
    ): Promise<void> {
      if ((await storage.read(boundKey(serverId)).catch(() => null)) === deviceId) return;
      const secret = await installationSecret(serverId);
      if (secret === null) return;
      const outcome = await client.bindInstallationKey(
        installationProof(secret, bindingProofMessage({ serverId, deviceId })),
      );
      // An older server keeps no keys; ask again after the next launch.
      if (outcome !== 'unsupported') await markInstallationBound(serverId, deviceId);
    },
  };
}
