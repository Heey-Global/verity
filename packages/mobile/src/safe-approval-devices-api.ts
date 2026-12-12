// Approval devices of the Secret Safe (docs/adr/0038-device-signed-approvals.md): the
// registry calls, and the device side of adding one by comparing six digits. Everything
// here is pure; the app adds the secure-hardware key and the biometric check.
import { sha256 } from '@noble/hashes/sha2.js';
import {
  DEVICE_APPROVAL_MAX_SECONDS,
  DEVICE_PAIRING_MAX_SECONDS,
  approvalDeviceEnrollmentSchema,
  deviceApprovalSigningText,
  devicePairingCommitmentPreimage,
  devicePairingDigits,
  devicePairingDigitsPreimage,
  devicePairingSchema,
  registeredApprovalDeviceSchema,
  type ApprovalDevice,
  type ApprovalDeviceEnrollment,
  type DeviceApprovalStatement,
  type DevicePairing,
  type DevicePairingResponse,
  type DevicePairingReveal,
  type DevicePairingStart,
  type DeviceSignedApproval,
  type RegisteredApprovalDevice,
} from '@verity/secret-contracts';
import { z } from 'zod';

import type { TransportRequestInit } from './api.js';

export {
  DEVICE_PAIRING_MAX_SECONDS,
  approvalDeviceEnrollmentSchema,
  deviceApprovalSigningText,
  type ApprovalDevice,
  type DeviceApprovalStatement,
  type DevicePairing,
  type DevicePairingResponse,
  type DevicePairingReveal,
  type DeviceSignedApproval,
  type RegisteredApprovalDevice,
};

type Request = (path: string, init: TransportRequestInit) => Promise<Response>;
const json = (method: string, body: unknown): TransportRequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

const registrySchema = z.object({
  devices: z.array(registeredApprovalDeviceSchema),
  personId: z.string(),
});
const pairingResponseSchema = z.object({ pairing: devicePairingSchema });
const pairingListSchema = z.object({ pairings: z.array(devicePairingSchema) });

const pairingPath = (id?: string) =>
  `/safe/approval-device-pairings${id === undefined ? '' : `/${encodeURIComponent(id)}`}`;

/**
 * The calls behind Settings › App & Server › Secret approvals. `request` throws a
 * `VerityApiError` for every non-2xx answer, so a call that returns has succeeded; the
 * app relies on that before it deletes a key after a removal.
 */
export function safeApprovalDevicesClient(request: Request) {
  const pairing = async (path: string, init: TransportRequestInit) =>
    pairingResponseSchema.parse(await (await request(path, init)).json()).pairing;
  return {
    /** The instance's registry, and the person the Server took this session for. */
    list: async () =>
      registrySchema.parse(
        await (await request('/safe/approval-devices', { method: 'GET' })).json(),
      ),
    enroll: async (enrollment: ApprovalDeviceEnrollment): Promise<RegisteredApprovalDevice> => {
      const res = await request('/safe/approval-devices', json('POST', enrollment));
      return z.object({ device: registeredApprovalDeviceSchema }).parse(await res.json()).device;
    },
    remove: async (approval: DeviceSignedApproval): Promise<void> => {
      await request('/safe/approval-devices/remove', json('POST', { approval }));
    },
    pairings: {
      start: (input: DevicePairingStart) => pairing(pairingPath(), json('POST', input)),
      /** Requests this person's registered devices may confirm. */
      list: async () =>
        pairingListSchema.parse(await (await request(pairingPath(), { method: 'GET' })).json())
          .pairings,
      get: (id: string) => pairing(pairingPath(id), { method: 'GET' }),
      respond: (id: string, response: DevicePairingResponse) =>
        pairing(`${pairingPath(id)}/response`, json('POST', response)),
      reveal: (id: string, reveal: DevicePairingReveal) =>
        pairing(`${pairingPath(id)}/reveal`, json('POST', reveal)),
      approve: (id: string, approval: DeviceSignedApproval) =>
        pairing(`${pairingPath(id)}/approval`, json('POST', { approval })),
      cancel: async (id: string): Promise<void> => {
        await request(pairingPath(id), { method: 'DELETE' });
      },
    },
  };
}

export type SafeApprovalDevicesClient = ReturnType<typeof safeApprovalDevicesClient>;

/** The relayed request does not match what this device sent: stop, never confirm. */
export class DevicePairingMismatchError extends Error {
  constructor() {
    super('This request changed on its way between your devices. Start again.');
    this.name = 'DevicePairingMismatchError';
  }
}

type Random = (bytes: number) => Uint8Array;

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/gu, '-')
    .replace(/\//gu, '_')
    .replace(/=+$/u, '');
}

function sha256Hex(text: string): string {
  const digest = sha256(new TextEncoder().encode(text));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** A random value for one side of one request; never reused (ADR 0038). */
export function newPairingNonce(random: Random): string {
  return base64Url(random(32));
}

/** The new device's first step: its reveal, kept on the device, and the commitment sent. */
export function startDevicePairing(publicKey: string, random: Random) {
  const reveal: DevicePairingReveal = { publicKey, nonce: newPairingNonce(random) };
  return { reveal, commitment: sha256Hex(devicePairingCommitmentPreimage(reveal)) };
}

function digitsOf(
  device: { label: string; personId: string },
  reveal: DevicePairingReveal,
  response: DevicePairingResponse,
) {
  return devicePairingDigits(sha256Hex(devicePairingDigitsPreimage({ device, reveal, response })));
}

/**
 * The digits on the new device, once a registered device answered. Computed from the key
 * and nonce this device holds, so a relay that reports another commitment, label or
 * person for the request is refused rather than shown.
 */
export function newDevicePairingDigits(
  pairing: DevicePairing,
  own: { reveal: DevicePairingReveal; label: string; personId: string },
): string {
  if (pairing.state === 'waiting') throw new Error('No device has answered this request yet.');
  if (
    pairing.commitment !== sha256Hex(devicePairingCommitmentPreimage(own.reveal)) ||
    pairing.label !== own.label ||
    pairing.personId !== own.personId
  )
    throw new DevicePairingMismatchError();
  return digitsOf(own, own.reveal, pairing.response);
}

/**
 * What a confirming device answered: its own random value, and the request as it stood
 * before the answer. Only those count later; a relay could otherwise post a new commitment
 * after seeing the random value and search for one whose digits match.
 */
export interface DevicePairingAnswer {
  pairingId: string;
  response: DevicePairingResponse;
  commitment: string;
  label: string;
  personId: string;
}

/** Takes up a waiting request: keeps what it committed to, with a fresh random value. */
export function answerDevicePairing(
  pairing: DevicePairing,
  keyId: string,
  random: Random,
): DevicePairingAnswer {
  if (pairing.state !== 'waiting') throw new Error('Another device already answered this request.');
  return {
    pairingId: pairing.id,
    response: { keyId, nonce: newPairingNonce(random) },
    commitment: pairing.commitment,
    label: pairing.label,
    personId: pairing.personId,
  };
}

/**
 * The digits on the confirming device, once the new device revealed its key. Everything
 * but the reveal comes from this device's own answer: a relay that changed the response,
 * commitment, label or person afterwards is refused, and so is a key that does not match
 * the commitment the device answered.
 */
export function confirmingPairingDigits(pairing: DevicePairing, own: DevicePairingAnswer): string {
  if (pairing.state !== 'revealed' && pairing.state !== 'approved')
    throw new Error('The new device has not shown its key yet.');
  if (
    pairing.id !== own.pairingId ||
    pairing.response.keyId !== own.response.keyId ||
    pairing.response.nonce !== own.response.nonce ||
    pairing.commitment !== own.commitment ||
    pairing.label !== own.label ||
    pairing.personId !== own.personId ||
    sha256Hex(devicePairingCommitmentPreimage(pairing.reveal)) !== own.commitment
  )
    throw new DevicePairingMismatchError();
  return digitsOf(own, pairing.reveal, own.response);
}

/** The key ID of a public key: SHA-256 of its 65 decoded bytes. */
export function approvalDeviceKeyId(publicKey: string): string {
  const standard = publicKey.replace(/-/gu, '+').replace(/_/gu, '/');
  const padded = standard.padEnd(Math.ceil(standard.length / 4) * 4, '=');
  const bytes = Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
  return Array.from(sha256(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

type DeviceStatementFields =
  | { kind: 'device-enroll'; device: ApprovalDevice }
  | { kind: 'device-add'; device: ApprovalDevice }
  | { kind: 'device-remove'; removedKeyId: string };

/** Whole seconds, so every platform writes the same timestamp text. */
function isoSeconds(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/u, 'Z');
}

/**
 * A registry statement for this device to sign. It is valid for the longest time its kind
 * allows, minus a minute, so a slow biometric check still reaches the Safe in time without
 * leaning on the Safe's clock tolerance.
 */
export function deviceRegistryStatement(
  fields: DeviceStatementFields,
  context: { safe: string; signerKeyId: string; now: number; random: Random },
): DeviceApprovalStatement {
  const lifetime = (DEVICE_APPROVAL_MAX_SECONDS[fields.kind] - 60) * 1000;
  return {
    v: 1,
    safe: context.safe,
    approvalId: base64Url(context.random(16)),
    deviceKeyId: context.signerKeyId,
    issuedAt: isoSeconds(context.now),
    expiresAt: isoSeconds(context.now + lifetime),
    ...fields,
  };
}
