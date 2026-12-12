// Saving a secret stored in Verity (docs/adr/0035-built-in-safe-storage.md): the
// value is encrypted on this device for the Safe's import key, whose fingerprint
// this device pins per Verity instance on first use.
import {
  createSafeImportChallenge,
  safeImportKeyFingerprint,
  sealForSafe,
  sealForSafeHybrid,
  verifySafeImportUpgrade,
  VerityApiError,
  type DeviceSignedApproval,
  type SafeImportBinding,
  type SafeImportEnvelope,
  type SafeSecret,
  type SafeSecretUsage,
  type VerityClient,
} from '@verity/mobile';
import { CryptoDigestAlgorithm, digestStringAsync, getRandomBytes, randomUUID } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

import { getServerProfile } from './serverProfile';

/** The Safe presents a different import key than this device pinned. */
export class SafeKeyChangedError extends Error {
  constructor() {
    super("This server's secret storage presents a different key than before.");
    this.name = 'SafeKeyChangedError';
  }
}

/**
 * One pin per Verity instance and key kind: its server ID, or its address before pairing
 * knew one. `v1` pins the X25519 import key, `v2` the hybrid key that replaces it.
 */
async function pinStorageKey(client: VerityClient, kind: 'v1' | 'v2'): Promise<string> {
  const instance = getServerProfile()?.serverId ?? client.liveBaseUrl();
  const hash = await digestStringAsync(CryptoDigestAlgorithm.SHA256, instance);
  return `verity.safeKeyPin.${kind}.${hash}`;
}

/** Whether saving is blocked because the key changed; checked before the sheet opens. */
export async function safeKeyChanged(client: VerityClient, projectId: string): Promise<boolean> {
  try {
    await pinnedImportKey(client, projectId);
    return false;
  } catch (error) {
    if (error instanceof SafeKeyChangedError) return true;
    throw error;
  }
}

/** Base64 length of a 1216-byte X-Wing public key. */
const XWING_PUBLIC_KEY_BASE64 = 1624;

/** The pinned import key's ID and how to encrypt a value for it. */
interface PinnedImportKey {
  keyId: string;
  seal(binding: SafeImportBinding, value: string): SafeImportEnvelope;
}

/**
 * The Safe's import key, checked against the fingerprint this device pinned the first
 * time. The Server only sends the key, so it cannot send a matching fingerprint along.
 *
 * The hybrid key of ADR 0037 is preferred. A device that pinned the X25519 key moves its
 * pin to the hybrid key only when the Safe proves it holds that X25519 key's private
 * half for exactly this hybrid key; a Server alone cannot produce that proof. Once moved,
 * the device never falls back to the X25519 key, so a Server cannot downgrade it.
 */
async function pinnedImportKey(client: VerityClient, projectId: string): Promise<PinnedImportKey> {
  const hybridPinKey = await pinStorageKey(client, 'v2');
  const hybridPin = await SecureStore.getItemAsync(hybridPinKey);
  const { challenge, secret } = createSafeImportChallenge(getRandomBytes);
  try {
    const answer = await client.safeSecrets.hybridImportKey(projectId, challenge);
    if (answer === undefined) {
      if (hybridPin !== null) {
        // An unavailable Safe or a missing project answers here as well; the X25519
        // key's own request reports those, so only a Server that dropped the hybrid
        // key is taken for a changed key.
        await client.safeSecrets.importKey(projectId);
        throw new SafeKeyChangedError();
      }
      const key = await pinnedClassicKey(client, projectId);
      return {
        keyId: key.keyId,
        seal: (binding, value) => sealForSafe(key, binding, value, getRandomBytes),
      };
    }
    const key = answer.key;
    // Only a whole X-Wing key, or a wrong-sized key would stay pinned for good.
    if (key.publicKey.length !== XWING_PUBLIC_KEY_BASE64) throw new SafeKeyChangedError();
    const fingerprint = safeImportKeyFingerprint(key.publicKey);
    if (hybridPin !== null) {
      if (hybridPin !== fingerprint) throw new SafeKeyChangedError();
    } else {
      const classicPin = await SecureStore.getItemAsync(await pinStorageKey(client, 'v1'));
      // Without an X25519 pin this is the first use: the hybrid key is pinned as that was.
      if (classicPin !== null) {
        const classic = await pinnedClassicKey(client, projectId);
        if (!verifySafeImportUpgrade(classic, secret, answer)) throw new SafeKeyChangedError();
      }
      await SecureStore.setItemAsync(hybridPinKey, fingerprint);
    }
    return {
      keyId: key.keyId,
      seal: (binding, value) => sealForSafeHybrid(key, binding, value, getRandomBytes),
    };
  } finally {
    secret.fill(0);
  }
}

/** The X25519 import key of ADR 0035, pinned on first use. */
async function pinnedClassicKey(client: VerityClient, projectId: string) {
  const key = await client.safeSecrets.importKey(projectId);
  // Only a 32-byte key here: the fingerprint would accept a hybrid key in its place.
  if (key.publicKey.length !== 44) throw new SafeKeyChangedError();
  const fingerprint = safeImportKeyFingerprint(key.publicKey);
  const storageKey = await pinStorageKey(client, 'v1');
  const pinned = await SecureStore.getItemAsync(storageKey);
  if (pinned === null) await SecureStore.setItemAsync(storageKey, fingerprint);
  else if (pinned !== fingerprint) throw new SafeKeyChangedError();
  return key;
}

/**
 * The Safe's identity as device statements name it: the fingerprint of its X25519 import
 * key (ADR 0038). Taken from this device's pin, never from what the Server reports. A
 * device that pinned only the hybrid key accepts the X25519 key once the Safe proves it
 * holds it for that hybrid key, and pins it from then on.
 */
export async function pinnedSafeIdentity(client: VerityClient, projectId: string): Promise<string> {
  const classicPinKey = await pinStorageKey(client, 'v1');
  if ((await SecureStore.getItemAsync(classicPinKey)) !== null)
    return safeImportKeyFingerprint((await pinnedClassicKey(client, projectId)).publicKey);
  // Pins the hybrid key on first use, or the X25519 key on a Safe without one.
  await pinnedImportKey(client, projectId);
  const hybridPin = await SecureStore.getItemAsync(await pinStorageKey(client, 'v2'));
  if (hybridPin === null)
    return safeImportKeyFingerprint((await pinnedClassicKey(client, projectId)).publicKey);
  const classic = await client.safeSecrets.importKey(projectId);
  if (classic.publicKey.length !== 44) throw new SafeKeyChangedError();
  const { challenge, secret } = createSafeImportChallenge(getRandomBytes);
  try {
    const answer = await client.safeSecrets.hybridImportKey(projectId, challenge);
    if (
      answer === undefined ||
      safeImportKeyFingerprint(answer.key.publicKey) !== hybridPin ||
      !verifySafeImportUpgrade(classic, secret, answer)
    )
      throw new SafeKeyChangedError();
  } finally {
    secret.fill(0);
  }
  const fingerprint = safeImportKeyFingerprint(classic.publicKey);
  await SecureStore.setItemAsync(classicPinKey, fingerprint);
  return fingerprint;
}

function ownerFor(
  usage: SafeSecretUsage,
  projectId: string,
  viewerId: string,
): SafeImportBinding['owner'] {
  return usage === 'owner'
    ? { kind: 'person', personId: viewerId }
    : { kind: 'project', projectId };
}

/** Stores a new secret. The app picks its ID, which the value is bound to. */
export async function createSafeSecret(
  client: VerityClient,
  input: {
    projectId: string;
    viewerId: string;
    name: string;
    value: string;
    usage: SafeSecretUsage;
  },
): Promise<SafeSecret> {
  for (let attempt = 0; ; attempt += 1) {
    const key = await pinnedImportKey(client, input.projectId);
    const id = randomUUID();
    const envelope = key.seal(
      {
        projectId: input.projectId,
        secretId: id,
        name: input.name,
        owner: ownerFor(input.usage, input.projectId, input.viewerId),
        version: 1,
        importKeyId: key.keyId,
      },
      input.value,
    );
    try {
      return await client.safeSecrets.create(input.projectId, {
        id,
        name: input.name,
        usage: input.usage,
        importKeyId: key.keyId,
        envelope,
      });
    } catch (error) {
      // A taken ID or a first data key saved concurrently: encrypt again once.
      const retry =
        error instanceof VerityApiError &&
        (error.code === 'secret_id_taken' || error.code === 'secret_changed');
      if (!retry || attempt > 0) throw error;
    }
  }
}

/** Replaces the value with the next version, bound to the secret as it was opened. */
export async function replaceSafeSecretValue(
  client: VerityClient,
  input: {
    projectId: string;
    viewerId: string;
    secret: SafeSecret;
    value: string;
    /** Signs the new value on this device (ADR 0038); used when the secret is protected. */
    sign?: (
      binding: SafeImportBinding,
      envelope: SafeImportEnvelope,
    ) => Promise<DeviceSignedApproval>;
    /** Known to be protected: sign right away rather than after the Server asks. */
    protected?: boolean;
  },
): Promise<SafeSecret> {
  const key = await pinnedImportKey(client, input.projectId);
  const version = input.secret.version + 1;
  const binding: SafeImportBinding = {
    projectId: input.projectId,
    secretId: input.secret.id,
    name: input.secret.name,
    owner:
      input.secret.owner === 'person'
        ? { kind: 'person', personId: input.viewerId }
        : { kind: 'project', projectId: input.projectId },
    version,
    importKeyId: key.keyId,
  };
  const envelope = key.seal(binding, input.value);
  const send = (approval?: DeviceSignedApproval) =>
    client.safeSecrets.replace(input.projectId, input.secret.id, {
      version,
      importKeyId: key.keyId,
      envelope,
      ...(approval === undefined ? {} : { approval }),
    });
  if (input.sign === undefined) return send();
  if (input.protected === true) return send(await input.sign(binding, envelope));
  try {
    return await send();
  } catch (error) {
    // Protected after all, as when its state was not read yet: sign the same envelope.
    if (!(error instanceof VerityApiError) || error.code !== 'secret_value_approval_required')
      throw error;
    return send(await input.sign(binding, envelope));
  }
}

const usageLabel: Record<SafeSecretUsage, string> = {
  everyone: 'Everyone in the project',
  code: 'Everyone who can work with code',
  owner: 'Only you',
};

/** A listed secret's rule as this person reads it: someone else's "Only me" is not theirs. */
export function secretUsageText(secret: Pick<SafeSecret, 'usage' | 'ownedByYou'>): string {
  return secret.usage === 'owner' && !secret.ownedByYou
    ? 'Only the person who chose “Only me”'
    : usageLabel[secret.usage];
}

/** How many secrets of the list people with these rights could use after approval. */
export function usableSecretCount(
  secrets: readonly Pick<SafeSecret, 'usage'>[],
  rights: { canExecute: boolean; canCode: boolean },
): number {
  return secrets.filter(
    ({ usage }) =>
      (usage === 'everyone' && rights.canExecute) || (usage === 'code' && rights.canCode),
  ).length;
}

/** The person-facing message for a refused save, from the Server's stable codes. */
export function safeSecretErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof SafeKeyChangedError) return error.message;
  if (error instanceof VerityApiError) {
    switch (error.code) {
      case 'secret_name_taken':
        return 'A secret with this name already exists in this project.';
      case 'secret_name_in_doppler':
        return "The project's default Doppler config already has this name. Choose another name.";
      case 'secret_changed':
        return 'The secret changed in the meantime. Open it again.';
      case 'safe_unavailable':
        return "Verity's secret storage is not available. Ask the administrator to check the server.";
      default:
        return error.message;
    }
  }
  return error instanceof Error ? error.message : fallback;
}
