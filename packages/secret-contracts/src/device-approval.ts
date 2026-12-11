import { z } from 'zod';
import {
  canonicalJson,
  isoUtcTimestampSchema,
  positiveVersionSchema,
  secretContractIdSchema,
  sha256HexSchema,
} from './common.js';
import { secretDestinationSchema, secretDestinationsSchema } from './placeholder.js';
import {
  MAX_TRUSTED_CLI_SECRETS,
  brokeredHttpRequestSchema,
  brokeredSecretReferenceSchema,
  trustedCliRequestSchema,
  trustedCliEnvNameSchema,
} from './tool.js';

/**
 * Device-signed approvals (ADR 0038). A registered device signs one statement per use of
 * a protected secret, and the Safe checks it against its own device registry, clock and
 * record of consumed approval IDs. Nothing here verifies a signature: the Safe does that
 * with its own crypto, over {@link deviceApprovalSigningText}.
 *
 * Every string a statement can hold is printable ASCII, so the signed bytes are the same
 * on every platform that encodes the canonical JSON as UTF-8.
 */

/** Separates these signatures from every other use of a device key. */
export const DEVICE_APPROVAL_DOMAIN = 'verity-device-approval-v1' as const;
/** Separates request digests from statement signatures and other hashes. */
export const DEVICE_APPROVAL_REQUEST_DOMAIN = 'verity-device-approval-request-v1' as const;
/** The Safe operation a Server checks before it offers protection, canaries or a stop. */
export const SAFE_DEVICE_APPROVAL_OPERATION = 'device-approval' as const;
/** Capability for Safe-side enforcement, separate from the device registry. */
export const SAFE_SECRET_PROTECTION_OPERATION = 'secret-protection' as const;
export const SAFE_EMERGENCY_STOP_OPERATION = 'emergency-stop' as const;
/** The most approval devices one Safe registers. */
export const SAFE_APPROVAL_DEVICES_MAX = 32;
/** How far a statement's `issuedAt` may lie in the Safe's future. It never extends
 *  `expiresAt`: the Safe refuses a statement at its signed end, and keeps a consumed
 *  approval ID at least that long, so the tolerance opens no window for a replay. */
export const DEVICE_APPROVAL_CLOCK_SKEW_SECONDS = 60;

/** The longest validity of each statement kind, in seconds. A command or dev server is
 *  covered until its signed end; every other statement only has to reach the Safe. */
export const DEVICE_APPROVAL_MAX_SECONDS = {
  http: 5 * 60,
  cli: 60 * 60,
  'dev-server': 12 * 60 * 60,
  value: 5 * 60,
  protection: 5 * 60,
  resume: 5 * 60,
  'device-enroll': 5 * 60,
  'device-add': 5 * 60,
  'device-remove': 5 * 60,
} as const;

/** Unpadded base64url of exactly `bytes` bytes; the last character carries no stray bits.
 *  `prefix` replaces the first characters, one class per character. */
function exactBase64Url(bytes: number, prefix: readonly string[] = []) {
  const chars = Math.ceil((bytes * 8) / 6);
  const spare = chars * 6 - bytes * 8;
  const last = spare === 0 ? '[A-Za-z0-9_-]' : spare === 2 ? '[AEIMQUYcgkosw048]' : '[AQgw]';
  const middle = chars - prefix.length - 1;
  return z.string().regex(new RegExp(`^${prefix.join('')}[A-Za-z0-9_-]{${middle}}${last}$`));
}

/**
 * A device's public key: the 65-byte uncompressed P-256 point (`0x04 || x || y`), as the
 * Secure Enclave and Android's keystore export it, in unpadded base64url. The leading
 * `0x04` fixes the first character to `B` and the second to `A`-`P`: anything else would
 * be another first byte, and so another key ID for the same point. The Safe checks that
 * the point is on the curve.
 */
export const devicePublicKeySchema = exactBase64Url(65, ['B', '[A-P]']);
/** The SHA-256 of the decoded {@link devicePublicKeySchema} bytes, lowercase hex. */
export const deviceKeyIdSchema = sha256HexSchema;
/** ECDSA P-256 / SHA-256 signature as `r || s`, 64 bytes, unpadded base64url. */
export const deviceSignatureSchema = exactBase64Url(64);
/** 128 random bits chosen by the app, unpadded base64url; never reused. */
export const deviceApprovalIdSchema = exactBase64Url(16);
/** A device's name as the person sees it. ASCII only, so it signs the same everywhere;
 *  the app replaces other characters before it signs. */
export const deviceLabelSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[\x20-\x7e]+$/u)
  .refine((value) => value.trim() === value, 'label must not start or end with a space');

/** How the Safe treats a built-in secret (ADR 0038). */
export const secretProtectionSchema = z.enum(['none', 'device', 'canary']);
export type SecretProtection = z.infer<typeof secretProtectionSchema>;

/** One approval device as the Safe registers it. */
export const approvalDeviceSchema = z
  .object({
    keyId: deviceKeyIdSchema,
    publicKey: devicePublicKeySchema,
    label: deviceLabelSchema,
    /** The person the device belongs to; a label for people, not a check in the Safe. */
    personId: secretContractIdSchema,
  })
  .strict();
export type ApprovalDevice = z.infer<typeof approvalDeviceSchema>;

/** A registry entry with how the device got there: on first use of an empty registry, or
 *  by an existing device's `device-add`. A device enrolled after a host reset is a
 *  `first-use` entry; the Safe's log records the reset itself. */
export const registeredApprovalDeviceSchema = approvalDeviceSchema
  .extend({
    addedAt: isoUtcTimestampSchema,
    addedBy: z.union([
      z.object({ kind: z.literal('first-use') }).strict(),
      z.object({ kind: z.literal('device'), keyId: deviceKeyIdSchema }).strict(),
    ]),
  })
  .strict();
export type RegisteredApprovalDevice = z.infer<typeof registeredApprovalDeviceSchema>;

/** Why a project's secrets are stopped. */
export const emergencyStopCauseSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('manual'), personId: secretContractIdSchema }).strict(),
  z.object({ kind: z.literal('canary'), secretId: secretContractIdSchema }).strict(),
]);
export type EmergencyStopCause = z.infer<typeof emergencyStopCauseSchema>;

/** The Safe numbers a project's stops, starting at 1, and never reuses a number. */
const stopSequenceSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

/** A brokered request uses its own secret and, for a JWT, at most its key ID, issuer and
 *  subject (`brokeredHttpRequestAliases`). */
const BROKERED_HTTP_SECRETS_MAX = 4;

/** A secret at one version: a replaced value is a new version and needs a new approval. */
const approvedSecretSchema = z
  .object({
    secretId: secretContractIdSchema,
    version: positiveVersionSchema,
    ownerProjectId: secretContractIdSchema,
    valueSha256: sha256HexSchema,
    alias: z
      .string()
      .min(1)
      .max(256)
      .regex(/^[!-~]+$/u),
  })
  .strict();
const deliveredSecretSchema = z.discriminatedUnion('delivery', [
  approvedSecretSchema
    .extend({
      delivery: z.literal('placeholder'),
      env: trustedCliEnvNameSchema,
      destinations: secretDestinationsSchema,
    })
    .strict(),
  approvedSecretSchema
    .extend({ delivery: z.literal('plaintext'), env: trustedCliEnvNameSchema })
    .strict(),
]);

function uniqueSecrets<T>(schema: z.ZodType<T>, max: number, identity: (entry: T) => string) {
  return z
    .array(schema)
    .min(1)
    .max(max)
    .refine(
      (list) => new Set(list.map(identity)).size === list.length,
      'each request binding appears once',
    );
}

export const MAX_MANAGED_DEV_SERVER_SECRETS = 16;

const managedDevServerBinding = {
  secretAlias: brokeredSecretReferenceSchema.refine(
    (value) => value.split('/').at(-1)!.length <= 128,
  ),
  doppler: z
    .object({
      project: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u),
      config: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u),
      name: z.string().regex(/^[A-Z][A-Z0-9_]{0,127}$/u),
    })
    .strict()
    .optional(),
  // Match the catalog rule in normalizeManagedDevServerSecretBindings.
  env: z
    .string()
    .regex(/^[A-Z_][A-Z0-9_]{0,127}$/u)
    .refine(
      (value) =>
        !/^(?:VERITY_|DOPPLER_|LD_|DYLD_|MALLOC_|LC_|NODE_|PYTHON|BASH|ENV$|PATH$|HOME$|SHELL$|LANG$|USER$|LOGNAME$|HOSTALIASES$|LOCALDOMAIN$|RES_OPTIONS$|TMPDIR$|TZDIR$|PORT$|IFS$|CDPATH$|SHELLOPTS$|BASHOPTS$|GCONV_PATH$|GETCONF_DIR$|GLIBC_TUNABLES$|LOCPATH$|NLSPATH$|PERL|RUBY|JAVA_TOOL_OPTIONS$|_JAVA_OPTIONS$|JDK_JAVA_OPTIONS$)/u.test(
          value,
        ),
    ),
};

export const managedDevServerApprovalRequestSchema = z
  .object({
    serverId: secretContractIdSchema,
    command: z
      .string()
      .min(1)
      .max(2000)
      .refine((value) => value === value.trim() && !value.includes('\0')),
    workdir: z
      .string()
      .min(1)
      .refine(
        (value) =>
          value === '.' ||
          value
            .split('/')
            .every((part) => part !== '' && part !== '.' && part !== '..' && !part.includes('\0')),
      ),
    secretBindings: uniqueSecrets(
      z.discriminatedUnion('delivery', [
        z.object({ ...managedDevServerBinding, delivery: z.literal('plaintext') }).strict(),
        z
          .object({
            ...managedDevServerBinding,
            delivery: z.literal('placeholder'),
            destinations: secretDestinationsSchema,
          })
          .strict(),
      ]),
      MAX_MANAGED_DEV_SERVER_SECRETS,
      (binding) => binding.env,
    ),
  })
  .strict()
  .refine(
    ({ secretBindings }) =>
      secretBindings.every(({ secretAlias, doppler }) => {
        if (doppler === undefined) return true;
        return (
          secretAlias === doppler.name ||
          secretAlias === `${doppler.project}/${doppler.config}/${doppler.name}`
        );
      }),
    'Doppler targets must match their aliases',
  );

const common = {
  v: z.literal(1),
  /** SHA-256 of the Safe's raw X25519 import key, as the app pinned it (ADR 0035). */
  safe: sha256HexSchema,
  approvalId: deviceApprovalIdSchema,
  /** The signing device. */
  deviceKeyId: deviceKeyIdSchema,
  issuedAt: isoUtcTimestampSchema,
  expiresAt: isoUtcTimestampSchema,
};

const statementVariants = [
  z
    .object({
      ...common,
      kind: z.literal('http'),
      projectId: secretContractIdSchema,
      secrets: uniqueSecrets(
        approvedSecretSchema,
        BROKERED_HTTP_SECRETS_MAX,
        (entry) => entry.alias,
      ),
      /** SHA-256 hex of {@link deviceApprovalRequestPreimage} of the brokered request. */
      requestSha256: sha256HexSchema,
      /** The normalized host the request goes to. */
      host: secretDestinationSchema.refine((host) => !host.startsWith('*.'), 'exact host'),
    })
    .strict(),
  z
    .object({
      ...common,
      kind: z.literal('cli'),
      projectId: secretContractIdSchema,
      secrets: uniqueSecrets(deliveredSecretSchema, MAX_TRUSTED_CLI_SECRETS, (entry) => entry.env),
      requestSha256: sha256HexSchema,
    })
    .strict(),
  z
    .object({
      ...common,
      kind: z.literal('dev-server'),
      projectId: secretContractIdSchema,
      secrets: uniqueSecrets(
        deliveredSecretSchema,
        MAX_MANAGED_DEV_SERVER_SECRETS,
        (entry) => entry.env,
      ),
      requestSha256: sha256HexSchema,
    })
    .strict(),
  z
    .object({
      ...common,
      kind: z.literal('value'),
      projectId: secretContractIdSchema,
      secretId: secretContractIdSchema,
      version: positiveVersionSchema,
      /** SHA-256 hex of the import binding text (ADR 0035) of the new value. */
      bindingSha256: sha256HexSchema,
      /** Digest of canonical JSON of the parsed import envelope, including its ciphertext. */
      envelopeSha256: sha256HexSchema,
    })
    .strict(),
  z
    .object({
      ...common,
      kind: z.literal('protection'),
      projectId: secretContractIdSchema,
      secretId: secretContractIdSchema,
      protection: secretProtectionSchema,
      /** The exact encrypted value whose protection is changing. */
      current: z.object({ version: positiveVersionSchema, valueSha256: sha256HexSchema }).strict(),
      /** The current activation being changed. A new activation creates a new revision. */
      revision: deviceApprovalIdSchema.optional(),
    })
    .strict()
    .refine((value) => value.protection !== 'none' || value.revision !== undefined),
  z
    .object({
      ...common,
      kind: z.literal('resume'),
      projectId: secretContractIdSchema,
      /** The number and cause of the stop the person saw. Any later stop has another
       *  number, so this statement cannot end it, and a cause the Server misreported
       *  does not match the Safe's. */
      stopSequence: stopSequenceSchema,
      cause: emergencyStopCauseSchema,
    })
    .strict(),
  z
    .object({ ...common, kind: z.literal('device-enroll'), device: approvalDeviceSchema })
    .strict()
    .refine((s) => s.deviceKeyId === s.device.keyId, 'an enrollment is signed by its own key'),
  z
    .object({ ...common, kind: z.literal('device-add'), device: approvalDeviceSchema })
    .strict()
    .refine((s) => s.deviceKeyId !== s.device.keyId, 'a device cannot add itself'),
  z
    .object({ ...common, kind: z.literal('device-remove'), removedKeyId: deviceKeyIdSchema })
    .strict(),
] as const;

/** What a device signs. Bounded in time by {@link DEVICE_APPROVAL_MAX_SECONDS}. */
export const deviceApprovalStatementSchema = z.union(statementVariants).refine((statement) => {
  const lifetime = Date.parse(statement.expiresAt) - Date.parse(statement.issuedAt);
  return lifetime > 0 && lifetime <= DEVICE_APPROVAL_MAX_SECONDS[statement.kind] * 1000;
}, 'expiresAt must follow issuedAt within the longest validity of the statement kind');
export type DeviceApprovalStatement = z.infer<typeof deviceApprovalStatementSchema>;
export type DeviceApprovalKind = DeviceApprovalStatement['kind'];

/** A statement with its signature, as the app sends it through the Server to the Safe. */
export const deviceSignedApprovalSchema = z
  .object({ statement: deviceApprovalStatementSchema, signature: deviceSignatureSchema })
  .strict();
export type DeviceSignedApproval = z.infer<typeof deviceSignedApprovalSchema>;

/**
 * Adding a device: its own enrollment, which proves it holds the key, and a registered
 * device's `device-add` for the same device. The first device sends no `approval`.
 */
export const approvalDeviceEnrollmentSchema = z
  .object({
    enrollment: deviceSignedApprovalSchema,
    approval: deviceSignedApprovalSchema.optional(),
  })
  .strict()
  .refine(({ enrollment, approval }) => {
    if (enrollment.statement.kind !== 'device-enroll') return false;
    if (approval === undefined) return true;
    return (
      approval.statement.kind === 'device-add' &&
      approval.statement.approvalId !== enrollment.statement.approvalId &&
      approval.statement.safe === enrollment.statement.safe &&
      canonicalJson(approval.statement.device) === canonicalJson(enrollment.statement.device)
    );
  }, 'an enrollment, optionally with a device-add of the same device for the same Safe');
export type ApprovalDeviceEnrollment = z.infer<typeof approvalDeviceEnrollmentSchema>;

/**
 * The text a device signs and the Safe verifies, as UTF-8 (all ASCII by construction):
 * the domain, a line feed and the canonical JSON of the parsed statement. Parsing first
 * refuses anything the schemas do not allow, so no unchecked field is ever signed.
 */
export function deviceApprovalSigningText(statement: DeviceApprovalStatement): string {
  return `${DEVICE_APPROVAL_DOMAIN}\n${canonicalJson(deviceApprovalStatementSchema.parse(statement))}`;
}

/**
 * The text whose SHA-256, over its UTF-8 bytes, is a statement's `requestSha256`: the request domain, the kind
 * and the canonical JSON of the request as its tool schema parses it, with defaults such
 * as the HTTP method filled in. The app computes it from the request its card shows and
 * the Safe from the request it executes; parsing here keeps both on the same form, and an
 * input the tool would refuse throws instead of producing a digest nobody can match.
 * For managed dev servers the digest covers the catalog entry, exact command, normalized
 * workdir, and every alias-to-environment binding.
 */
export function deviceApprovalRequestPreimage(
  kind: 'http',
  request: z.input<typeof brokeredHttpRequestSchema>,
): string;
export function deviceApprovalRequestPreimage(
  kind: 'cli',
  request: z.input<typeof trustedCliRequestSchema>,
): string;
export function deviceApprovalRequestPreimage(
  kind: 'dev-server',
  request: z.input<typeof managedDevServerApprovalRequestSchema>,
): string;
export function deviceApprovalRequestPreimage(
  kind: 'http' | 'cli' | 'dev-server',
  request: unknown,
): string {
  if (kind === 'dev-server') {
    const parsed = managedDevServerApprovalRequestSchema.parse(request);
    const secretBindings = parsed.secretBindings
      .map((binding) =>
        binding.delivery === 'placeholder'
          ? { ...binding, destinations: [...binding.destinations].sort() }
          : binding,
      )
      .sort((a, b) => (a.env < b.env ? -1 : a.env > b.env ? 1 : 0));
    return `${DEVICE_APPROVAL_REQUEST_DOMAIN}\n${kind}\n${canonicalJson({ ...parsed, secretBindings })}`;
  }
  const requestSchemas = {
    http: brokeredHttpRequestSchema,
    cli: trustedCliRequestSchema,
  };
  if (!Object.hasOwn(requestSchemas, kind))
    throw new TypeError(`no request digest for ${String(kind)}`);
  const parsed = requestSchemas[kind].parse(request);
  return `${DEVICE_APPROVAL_REQUEST_DOMAIN}\n${kind}\n${canonicalJson(parsed)}`;
}

/**
 * A project's emergency stop as the Safe keeps it. Only a signed `resume` naming this
 * `sequence` and `cause` ends it. A canary that fires while stopped starts a new stop with
 * the next number and its own cause, so a resume signed for the earlier stop no longer
 * matches. A manual stop while stopped changes nothing, so it cannot hide a canary.
 */
export const emergencyStopStateSchema = z.discriminatedUnion('stopped', [
  z
    .object({
      projectId: secretContractIdSchema,
      stopped: z.literal(false),
      /** The number of the last stop, 0 before the first. Kept after a resume, so the
       *  next stop never reuses a number an earlier, withheld resume names. */
      lastSequence: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    })
    .strict(),
  z
    .object({
      projectId: secretContractIdSchema,
      stopped: z.literal(true),
      sequence: stopSequenceSchema,
      since: isoUtcTimestampSchema,
      cause: emergencyStopCauseSchema,
    })
    .strict(),
]);
export type EmergencyStopState = z.infer<typeof emergencyStopStateSchema>;

/** A manual stop. It needs no signature: it only takes capability away. */
export const emergencyStopRequestSchema = z
  .object({ projectId: secretContractIdSchema, personId: secretContractIdSchema })
  .strict();
export type EmergencyStopRequest = z.infer<typeof emergencyStopRequestSchema>;

/** A pending security alert for one affected project. */
export const safeCanaryIncidentSchema = z
  .object({
    projectId: secretContractIdSchema,
    sequence: stopSequenceSchema,
    at: isoUtcTimestampSchema,
    secretId: secretContractIdSchema,
    ownerProjectId: secretContractIdSchema,
    usedInProjectId: secretContractIdSchema,
  })
  .strict();
export type SafeCanaryIncident = z.infer<typeof safeCanaryIncidentSchema>;

export const safeCanaryCursorSchema = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const safeQueuedCanaryIncidentSchema = safeCanaryIncidentSchema.extend({
  cursor: safeCanaryCursorSchema.positive(),
});
