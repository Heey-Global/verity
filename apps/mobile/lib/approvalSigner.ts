import { CryptoDigestAlgorithm, digest } from 'expo-crypto';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';

type NativeSigner = {
  availability(): Promise<string>;
  createKey(): Promise<{ handle: string; publicKey: string }>;
  deleteKey(handle: string): Promise<void>;
  sign(handle: string, signingText: string): Promise<string>;
};

const isNative = Platform.OS === 'ios' || Platform.OS === 'android';

function getSigner() {
  return isNative ? requireOptionalNativeModule<NativeSigner>('VerityApprovalSigner') : null;
}

const unavailableReasons = {
  browser: 'Open Verity on a physical iOS or Android device to sign approvals.',
  native_module_unavailable: 'Install a native Verity build that supports Secret Safe approvals.',
  android_version: 'Secret Safe approvals require Android 11 or later.',
  hardware_unavailable: 'This device does not offer supported biometric signing hardware.',
  biometrics_not_enrolled: 'Set up biometrics on this device to sign approvals.',
  biometrics_locked: 'Unlock biometrics on this device before signing approvals.',
  biometrics_temporarily_unavailable: 'Biometric hardware is temporarily unavailable.',
  passcode_required: 'Set a device passcode before setting up approval signing.',
} as const;

export async function approvalSignerAvailability(): Promise<
  { available: true } | { available: false; message: string }
> {
  const signer = getSigner();
  const status =
    signer === null
      ? isNative
        ? 'native_module_unavailable'
        : 'browser'
      : await signer.availability();
  if (status === 'available') return { available: true };
  const message = Object.hasOwn(unavailableReasons, status)
    ? unavailableReasons[status as keyof typeof unavailableReasons]
    : unavailableReasons.hardware_unavailable;
  return { available: false, message };
}

function requireSigner(): NativeSigner {
  const signer = getSigner();
  if (signer === null) {
    throw new Error(
      isNative ? unavailableReasons.native_module_unavailable : unavailableReasons.browser,
    );
  }
  return signer;
}

function decodeBase64(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text), (character) => character.charCodeAt(0));
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/gu, '-')
    .replace(/\//gu, '_')
    .replace(/=+$/u, '');
}

/** Decode the canonical short-form DER integers emitted by P-256 platform signers. */
export function approvalSignatureFromDer(bytes: Uint8Array): string {
  const invalid = () => new Error('Invalid P-256 signature returned by the approval signer.');
  if (bytes.length < 8 || bytes.length > 72 || bytes[0] !== 0x30 || bytes[1] !== bytes.length - 2) {
    throw invalid();
  }
  const raw = new Uint8Array(64);
  let offset = 2;
  for (const index of [0, 32]) {
    const tag = bytes[offset++];
    const length = bytes[offset++] ?? 0;
    const end = offset + length;
    if (tag !== 2 || length < 1 || length > 33 || end > bytes.length || bytes[offset]! >= 0x80) {
      throw invalid();
    }
    if (bytes[offset] === 0 && length > 1) {
      if (bytes[offset + 1]! < 0x80) throw invalid();
      offset += 1;
    }
    const value = bytes.subarray(offset, end);
    if (value.length > 32 || value.every((byte) => byte === 0)) throw invalid();
    raw.set(value, index + 32 - value.length);
    offset = end;
  }
  if (offset !== bytes.length) throw invalid();
  return base64Url(raw);
}

/** Store only the opaque handle locally alongside the server registration. */
export async function createApprovalSigningKey() {
  const signer = requireSigner();
  const { handle, publicKey } = await signer.createKey();
  try {
    const point = decodeBase64(publicKey);
    if (point.length !== 65 || point[0] !== 4) {
      throw new Error('Invalid P-256 public key returned by the approval signer.');
    }
    const hash = new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, point));
    const keyId = Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return { handle, keyId, publicKey: base64Url(point) };
  } catch (error) {
    try {
      await signer.deleteKey(handle);
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        'Could not prepare or remove the approval key.',
      );
    }
    throw error;
  }
}

/** Pass the UTF-8 text from the device-approval contract, including its domain prefix. */
export async function signApprovalText(handle: string, signingText: string): Promise<string> {
  const der = await requireSigner().sign(handle, signingText);
  return approvalSignatureFromDer(decodeBase64(der));
}

/** Removes a key from secure hardware once its device no longer approves. */
export async function deleteApprovalSigningKey(handle: string): Promise<void> {
  await requireSigner().deleteKey(handle);
}
