import { z } from 'zod';
import {
  canonicalJson,
  isoUtcTimestampSchema,
  secretContractIdSchema,
  sha256HexSchema,
} from './common.js';
import {
  deviceKeyIdSchema,
  deviceLabelSchema,
  devicePublicKeySchema,
  deviceSignedApprovalSchema,
  exactBase64Url,
} from './device-approval.js';

/**
 * Adding a device by comparing six digits (ADR 0038, "Adding a device"). The registered
 * device must sign the new device's key, not one the Server swaps in on the way. Both
 * devices show digits derived from that key and two random values, each revealed only
 * after the other side has committed, so a relaying Server cannot search for a key of its
 * own with the same digits: one in a million per request, and every attempt is a request
 * the person sees.
 *
 * Like the request digests, this module only builds the exact text to hash; each platform
 * hashes its UTF-8 bytes with its own SHA-256. Every value is ASCII by construction: the
 * label passes `deviceLabelSchema`, which allows printable ASCII only, so the app replaces
 * characters such as a typographic apostrophe before it starts a request, and no Unicode
 * normalization applies. JSON escaping is `canonicalJson`'s: the app and the Server both
 * build the text with this module, and a client written elsewhere must reproduce it
 * byte for byte, as the shared test vector checks.
 */

/** Separates pairing hashes from approval signatures and every other digest. */
export const DEVICE_PAIRING_DOMAIN = 'verity-device-pairing-v1' as const;

/** How long the Server relays one request. Matches the validity of `device-add`. */
export const DEVICE_PAIRING_MAX_SECONDS = 5 * 60;

/** 256 random bits from one side of the comparison, unpadded base64url; never reused. */
export const devicePairingNonceSchema = exactBase64Url(32);
/** The Server's handle for one request, 128 random bits, unpadded base64url. */
export const devicePairingIdSchema = exactBase64Url(16);

/** Step 1, new device → Server: its label and the commitment to key and nonce. */
export const devicePairingStartSchema = z
  .object({ label: deviceLabelSchema, commitment: sha256HexSchema })
  .strict();
export type DevicePairingStart = z.infer<typeof devicePairingStartSchema>;

/** Step 2, registered device → Server: its nonce and the key it will sign with. */
export const devicePairingResponseSchema = z
  .object({ keyId: deviceKeyIdSchema, nonce: devicePairingNonceSchema })
  .strict();
export type DevicePairingResponse = z.infer<typeof devicePairingResponseSchema>;

/** Step 3, new device → Server: the key and nonce it committed to. */
export const devicePairingRevealSchema = z
  .object({ publicKey: devicePublicKeySchema, nonce: devicePairingNonceSchema })
  .strict();
export type DevicePairingReveal = z.infer<typeof devicePairingRevealSchema>;

const pairingBase = {
  id: devicePairingIdSchema,
  /** The person the new device belongs to, from the requesting session. */
  personId: secretContractIdSchema,
  label: deviceLabelSchema,
  commitment: sha256HexSchema,
  expiresAt: isoUtcTimestampSchema,
};

/**
 * One request as the Server relays it, to the new device and to the devices asked to
 * confirm it. Each step is added once; nothing earlier ever changes.
 */
export const devicePairingSchema = z.discriminatedUnion('state', [
  z.object({ ...pairingBase, state: z.literal('waiting') }).strict(),
  z
    .object({ ...pairingBase, state: z.literal('answered'), response: devicePairingResponseSchema })
    .strict(),
  z
    .object({
      ...pairingBase,
      state: z.literal('revealed'),
      response: devicePairingResponseSchema,
      reveal: devicePairingRevealSchema,
    })
    .strict(),
  z
    .object({
      ...pairingBase,
      state: z.literal('approved'),
      response: devicePairingResponseSchema,
      reveal: devicePairingRevealSchema,
      approval: deviceSignedApprovalSchema,
    })
    .strict(),
]);
export type DevicePairing = z.infer<typeof devicePairingSchema>;

/**
 * Step 4, registered device → Server, once the person confirmed matching digits: its
 * signed `device-add` for exactly the revealed key, label and person. The new device then
 * signs its own enrollment and submits both.
 */
export const devicePairingApprovalSchema = z
  .object({ approval: deviceSignedApprovalSchema })
  .strict()
  .refine(({ approval }) => approval.statement.kind === 'device-add', 'a signed device-add');
export type DevicePairingApproval = z.infer<typeof devicePairingApprovalSchema>;

/** The text whose SHA-256 is the new device's `commitment`. */
export function devicePairingCommitmentPreimage(reveal: DevicePairingReveal): string {
  const parsed = devicePairingRevealSchema.parse(reveal);
  return `${DEVICE_PAIRING_DOMAIN}\ncommit\n${canonicalJson(parsed)}`;
}

/**
 * The text whose SHA-256 gives the digits. It names the key the registered device will
 * sign for, both nonces, and that device's own key, so a request answered by one device
 * shows different digits than the same request answered by another. The label and person
 * are in it too: the confirming screen asks about them, and the Server relays them, so a
 * Server that renamed the device would change the digits rather than mislead the person.
 */
export function devicePairingDigitsPreimage(input: {
  device: { label: string; personId: string };
  reveal: DevicePairingReveal;
  response: DevicePairingResponse;
}): string {
  const label = deviceLabelSchema.parse(input.device.label);
  const personId = secretContractIdSchema.parse(input.device.personId);
  const reveal = devicePairingRevealSchema.parse(input.reveal);
  const response = devicePairingResponseSchema.parse(input.response);
  return `${DEVICE_PAIRING_DOMAIN}\ndigits\n${canonicalJson({
    confirmerKeyId: response.keyId,
    confirmerNonce: response.nonce,
    label,
    newNonce: reveal.nonce,
    personId,
    publicKey: reveal.publicKey,
  })}`;
}

/**
 * Six digits from the SHA-256 hex of {@link devicePairingDigitsPreimage}: the first four
 * bytes as an unsigned big-endian number, modulo 1,000,000, zero-padded. The bias of the
 * modulo is below one in four thousand and gives an attacker nothing to choose.
 */
export function devicePairingDigits(digitsSha256: string): string {
  const hex = sha256HexSchema.parse(digitsSha256);
  return (Number.parseInt(hex.slice(0, 8), 16) % 1_000_000).toString().padStart(6, '0');
}
