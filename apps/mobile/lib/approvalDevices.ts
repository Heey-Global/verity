// This device as a Secret Safe approval device (docs/adr/0038-device-signed-approvals.md):
// its key in secure hardware, setting up the first device of an instance, adding a
// further one by comparing six digits, and removing one. Signing asks for the biometric
// check, so every function that signs is one the person started.
import {
  answerDevicePairing,
  approvalDeviceKeyId,
  confirmingPairingDigits,
  deviceApprovalSigningText,
  deviceRegistryStatement,
  newDevicePairingDigits,
  secretUseStatement,
  startDevicePairing,
  type ApprovalDevice,
  type DeviceApprovalStatement,
  type DevicePairing,
  type DevicePairingAnswer,
  type DevicePairingReveal,
  type DeviceSignedApproval,
  type RegisteredApprovalDevice,
  type SecretApprovalCard,
  type SecretUse,
  type StatementContext,
  type VerityClient,
} from '@verity/mobile';
import { CryptoDigestAlgorithm, digestStringAsync, getRandomBytes } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';

import {
  approvalSignerAvailability,
  createApprovalSigningKey,
  deleteApprovalSigningKey,
  signApprovalText,
} from './approvalSigner';
import { deviceLabel } from './deviceLabel';
import { pinnedSafeIdentity } from './safeSecrets';
import { getServerProfile } from './serverProfile';

/** The key this device keeps for one Safe and account: only the handle into secure hardware. */
interface LocalKey {
  handle: string;
  keyId: string;
  publicKey: string;
  label: string;
}

/** What the Safe and this device know about this device. */
export interface ApprovalDevicesState {
  safe: string;
  personId: string;
  devices: RegisteredApprovalDevice[];
  /** This device's registry entry, once the Safe accepted its key. */
  thisDevice: RegisteredApprovalDevice | undefined;
}

/**
 * Runs the steps that create, register or remove this device's key one at a time. Each
 * reads the registry first and decides from it; two overlapping ones, such as a double
 * tap, could otherwise replace a key while the other is registering it.
 */
let keyQueue: Promise<unknown> = Promise.resolve();
function oneAtATime<T>(step: () => Promise<T>): Promise<T> {
  const run = keyQueue.then(step, step);
  keyQueue = run.catch(() => undefined);
  return run;
}

/** A device label the contracts accept: printable ASCII, so it hashes alike everywhere. */
export function approvalDeviceLabel(name = deviceLabel()): string {
  const ascii = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[‘’]/gu, "'")
    .replace(/[^\x20-\x7e]/gu, '')
    .trim()
    .slice(0, 64)
    .trim();
  return ascii === '' ? 'Verity device' : ascii;
}

async function storageKey(client: VerityClient, safe: string, personId: string) {
  const instance = getServerProfile()?.serverId ?? client.liveBaseUrl();
  const hash = await digestStringAsync(
    CryptoDigestAlgorithm.SHA256,
    JSON.stringify([instance, safe, personId]),
  );
  return `verity.approvalKey.${hash}`;
}

/**
 * How many keys this device keeps per Safe and account. A new attempt adds a key rather
 * than deleting the last one: the registry comes through the Server, and a wrong answer
 * from it must never destroy a key the Safe still has.
 */
const KEPT_KEYS = 4;

async function readLocalKeys(key: string): Promise<LocalKey[]> {
  const stored = await SecureStore.getItemAsync(key);
  if (stored === null) return [];
  try {
    const parsed = JSON.parse(stored) as LocalKey | LocalKey[];
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

/** This device's key that the registry lists, newest first. */
function registeredKey(keys: LocalKey[], devices: RegisteredApprovalDevice[]) {
  return [...keys]
    .reverse()
    .find((local) => devices.some((device) => device.keyId === local.keyId));
}

/**
 * The registry, with this device's entry when one of its keys is in it. Read before every
 * attempt to register: a registration whose reply was lost has already succeeded, and its
 * key is used rather than replaced.
 */
export async function loadApprovalDevices(
  client: VerityClient,
  projectId: string,
): Promise<ApprovalDevicesState> {
  const safe = await pinnedSafeIdentity(client, projectId);
  const { devices, personId } = await client.safeSecrets.approvalDevices.list();
  const local = registeredKey(
    await readLocalKeys(await storageKey(client, safe, personId)),
    devices,
  );
  const thisDevice =
    local === undefined ? undefined : devices.find((device) => device.keyId === local.keyId);
  return { safe, personId, devices, thisDevice };
}

/** The key behind this device's registry entry. */
async function thisDeviceKey(client: VerityClient, state: ApprovalDevicesState) {
  const keys = await readLocalKeys(await storageKey(client, state.safe, state.personId));
  return keys.find((local) => local.keyId === state.thisDevice?.keyId);
}

/**
 * A new key for an attempt to register this device, after the registry showed none of its
 * keys. Earlier keys stay, so a registry that wrongly left one out costs nothing: once it
 * lists that key again, this device uses it.
 */
async function freshLocalKey(
  client: VerityClient,
  state: ApprovalDevicesState,
  label: string,
): Promise<LocalKey> {
  if (state.thisDevice !== undefined) throw new Error('This device already approves secrets.');
  const key = await storageKey(client, state.safe, state.personId);
  const keys = await readLocalKeys(key);
  const created = await createApprovalSigningKey();
  const local = { ...created, label };
  const kept = [...keys, local];
  const evicted = kept.splice(0, Math.max(0, kept.length - KEPT_KEYS));
  await SecureStore.setItemAsync(key, JSON.stringify(kept));
  // Only after several attempts the registry never confirmed; free their hardware keys.
  for (const old of evicted) await deleteApprovalSigningKey(old.handle).catch(() => undefined);
  return local;
}

async function signed(handle: string, statement: DeviceApprovalStatement) {
  const signature = await signApprovalText(handle, deviceApprovalSigningText(statement));
  return { statement, signature } satisfies DeviceSignedApproval;
}

function deviceOf(local: LocalKey, personId: string): ApprovalDevice {
  return { keyId: local.keyId, publicKey: local.publicKey, label: local.label, personId };
}

async function signEnrollment(state: ApprovalDevicesState, local: LocalKey) {
  return signed(
    local.handle,
    deviceRegistryStatement(
      { kind: 'device-enroll', device: deviceOf(local, state.personId) },
      { safe: state.safe, signerKeyId: local.keyId, now: Date.now(), random: getRandomBytes },
    ),
  );
}

/**
 * Sets this device up as the first approval device of the instance, after the biometric
 * check. The Safe accepts a self-signed enrollment only while its registry is empty.
 */
export async function enrollFirstApprovalDevice(
  client: VerityClient,
  projectId: string,
  label = approvalDeviceLabel(),
): Promise<RegisteredApprovalDevice> {
  return oneAtATime(async () => {
    const state = await loadApprovalDevices(client, projectId);
    if (state.thisDevice !== undefined) return state.thisDevice;
    if (state.devices.length > 0)
      throw new Error('Another device already approves secrets. Confirm this one there.');
    const local = await freshLocalKey(client, state, label);
    return client.safeSecrets.approvalDevices.enroll({
      enrollment: await signEnrollment(state, local),
    });
  });
}

/**
 * Whether this device can sign a use of a protected secret now (ADR 0038): it approves
 * already, it can become the first approval device of this instance, another device has
 * to add it first, or it cannot approve at all, such as in a browser.
 */
export type SecretSigningReadiness =
  | { state: 'ready' }
  | { state: 'first-device' }
  | { state: 'add-device' }
  | { state: 'unavailable'; message: string };

export async function secretSigningReadiness(
  client: VerityClient,
  projectId: string,
): Promise<SecretSigningReadiness> {
  const signer = await approvalSignerAvailability();
  if (!signer.available) return { state: 'unavailable', message: signer.message };
  const state = await loadApprovalDevices(client, projectId);
  if (state.thisDevice !== undefined && (await thisDeviceKey(client, state)) !== undefined)
    return { state: 'ready' };
  return { state: state.devices.length === 0 ? 'first-device' : 'add-device' };
}

/**
 * Signs one use of protected secrets after the biometric check: the statement names the
 * request the card shows and the secrets as the card describes them, for this device's
 * Safe. Throws when this device does not approve yet.
 */
export async function signSecretUse(
  client: VerityClient,
  projectId: string,
  card: SecretApprovalCard,
  use: SecretUse,
): Promise<DeviceSignedApproval> {
  return signWithThisDevice(client, projectId, (context) => secretUseStatement(card, use, context));
}

/**
 * Signs a statement `build` makes for this device and its pinned Safe, after the
 * biometric check. Throws when this device does not approve secrets yet.
 */
export async function signWithThisDevice(
  client: VerityClient,
  projectId: string,
  build: (context: StatementContext) => DeviceApprovalStatement,
): Promise<DeviceSignedApproval> {
  const state = await loadApprovalDevices(client, projectId);
  const local = await thisDeviceKey(client, state);
  if (state.thisDevice === undefined || local === undefined)
    throw new Error('This device does not approve secrets yet.');
  return signed(
    local.handle,
    build({ safe: state.safe, signerKeyId: local.keyId, now: Date.now(), random: getRandomBytes }),
  );
}

/** A request this device started; the random value never leaves it before the answer. */
export interface NewDevicePairing {
  pairing: DevicePairing;
  reveal: DevicePairingReveal;
  label: string;
  personId: string;
}

/** Starts adding this device: a fresh random value and commitment for every request. */
export async function startAddingThisDevice(
  client: VerityClient,
  projectId: string,
  label = approvalDeviceLabel(),
): Promise<NewDevicePairing> {
  return oneAtATime(async () => {
    const state = await loadApprovalDevices(client, projectId);
    if (state.devices.length === 0)
      throw new Error('No device approves secrets yet. Set up this one directly.');
    const local = await freshLocalKey(client, state, label);
    const { reveal, commitment } = startDevicePairing(local.publicKey, getRandomBytes);
    const pairing = await client.safeSecrets.approvalDevices.pairings.start({
      label: local.label,
      commitment,
    });
    return { pairing, reveal, label: local.label, personId: state.personId };
  });
}

/**
 * Once a registered device answered: reveals the key and returns the digits to show. The
 * new device reveals once per request, and only to a request that still names its own
 * commitment, label and person.
 */
export async function revealThisDevice(
  client: VerityClient,
  started: NewDevicePairing,
  answered: DevicePairing,
): Promise<{ pairing: DevicePairing; digits: string }> {
  const digits = newDevicePairingDigits(answered, started);
  const pairing = await client.safeSecrets.approvalDevices.pairings.reveal(
    answered.id,
    started.reveal,
  );
  return { pairing, digits };
}

/** After the other device approved: signs this device's enrollment and submits both. */
export async function finishAddingThisDevice(
  client: VerityClient,
  projectId: string,
  started: NewDevicePairing,
  approved: DevicePairing,
): Promise<RegisteredApprovalDevice> {
  return oneAtATime(async () => {
    if (approved.state !== 'approved') throw new Error('The request has not been approved yet.');
    newDevicePairingDigits(approved, started);
    const state = await loadApprovalDevices(client, projectId);
    if (state.thisDevice !== undefined) return state.thisDevice;
    const keys = await readLocalKeys(await storageKey(client, state.safe, state.personId));
    const local = keys.find((candidate) => candidate.publicKey === started.reveal.publicKey);
    if (local === undefined)
      throw new Error('This request was for another key on this device. Start again.');
    const { statement } = approved.approval;
    // The Safe would refuse a mismatch too, but only after this device signed behind a
    // biometric prompt for nothing.
    if (
      statement.kind !== 'device-add' ||
      statement.safe !== state.safe ||
      statement.deviceKeyId !== approved.response.keyId ||
      statement.device.publicKey !== local.publicKey ||
      statement.device.keyId !== local.keyId ||
      statement.device.label !== started.label ||
      statement.device.personId !== started.personId
    )
      throw new Error('This request was for another key on this device. Start again.');
    const device = await client.safeSecrets.approvalDevices.enroll({
      enrollment: await signEnrollment(state, local),
      approval: approved.approval,
    });
    // Done: close the request rather than leave it open until it expires.
    await client.safeSecrets.approvalDevices.pairings.cancel(approved.id).catch(() => undefined);
    return device;
  });
}

/**
 * Takes up a request on a registered device. It reads the request first and keeps its
 * commitment, label and person with a fresh random value; the digits later come from
 * those, never from what the relay reports after the answer.
 */
export async function answerPairing(
  client: VerityClient,
  projectId: string,
  pairingId: string,
): Promise<DevicePairingAnswer> {
  const state = await loadApprovalDevices(client, projectId);
  if (state.thisDevice === undefined) throw new Error('This device does not approve secrets.');
  const pairings = client.safeSecrets.approvalDevices.pairings;
  const answer = answerDevicePairing(
    await pairings.get(pairingId),
    state.thisDevice.keyId,
    getRandomBytes,
  );
  await pairings.respond(pairingId, answer.response);
  return answer;
}

/** The digits to compare, once the new device revealed its key. */
export function confirmingDigits(answer: DevicePairingAnswer, pairing: DevicePairing): string {
  return confirmingPairingDigits(pairing, answer);
}

/**
 * The person saw matching digits and confirms with the biometric check: signs a
 * device-add for exactly the revealed key and hands it to the new device.
 */
export async function confirmPairing(
  client: VerityClient,
  projectId: string,
  answer: DevicePairingAnswer,
  pairing: DevicePairing,
  /** Called once signed, just before the approval is sent: from here it may arrive. */
  signedApproval: () => void = () => undefined,
): Promise<DevicePairing> {
  confirmingPairingDigits(pairing, answer);
  // Approved already, by this answer: a retry after a lost reply has nothing left to sign.
  if (
    pairing.state === 'approved' &&
    pairing.approval.statement.kind === 'device-add' &&
    pairing.approval.statement.deviceKeyId === answer.response.keyId &&
    pairing.approval.statement.device.publicKey === pairing.reveal.publicKey &&
    pairing.approval.statement.device.label === answer.label &&
    pairing.approval.statement.device.personId === answer.personId
  )
    return pairing;
  if (pairing.state !== 'revealed') throw new Error('The new device has not shown its key yet.');
  const state = await loadApprovalDevices(client, projectId);
  const local = await thisDeviceKey(client, state);
  if (local === undefined || local.keyId !== answer.response.keyId)
    throw new Error('This device does not approve secrets.');
  const device: ApprovalDevice = {
    keyId: approvalDeviceKeyId(pairing.reveal.publicKey),
    publicKey: pairing.reveal.publicKey,
    label: answer.label,
    personId: answer.personId,
  };
  const approval = await signed(
    local.handle,
    deviceRegistryStatement(
      { kind: 'device-add', device },
      { safe: state.safe, signerKeyId: local.keyId, now: Date.now(), random: getRandomBytes },
    ),
  );
  signedApproval();
  return client.safeSecrets.approvalDevices.pairings.approve(pairing.id, approval);
}

/** Removes a device, this one included unless it is the last; the Safe has the last word. */
export async function removeApprovalDevice(
  client: VerityClient,
  projectId: string,
  removedKeyId: string,
): Promise<void> {
  return oneAtATime(async () => {
    const state = await loadApprovalDevices(client, projectId);
    const local = await thisDeviceKey(client, state);
    if (local === undefined) throw new Error('Remove devices from a device that approves secrets.');
    if (state.devices.length <= 1)
      throw new Error('The only device that approves secrets cannot be removed.');
    const approval = await signed(
      local.handle,
      deviceRegistryStatement(
        { kind: 'device-remove', removedKeyId },
        { safe: state.safe, signerKeyId: local.keyId, now: Date.now(), random: getRandomBytes },
      ),
    );
    await client.safeSecrets.approvalDevices.remove(approval);
    // The Safe has removed it; cleaning up after that must not report the removal as failed.
    if (removedKeyId === local.keyId) {
      const key = await storageKey(client, state.safe, state.personId);
      const keys = await readLocalKeys(key);
      await SecureStore.setItemAsync(
        key,
        JSON.stringify(keys.filter((candidate) => candidate.keyId !== local.keyId)),
      ).catch(() => undefined);
      await deleteApprovalSigningKey(local.handle).catch(() => undefined);
    }
  });
}
