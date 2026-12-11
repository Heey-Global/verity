import {
  MAX_TRUSTED_CLI_SECRETS,
  base64Schema,
  canonicalJson,
  deviceApprovalRequestPreimage,
  deviceSignedApprovalSchema,
  secretContractIdSchema,
  secretPlaceholderIssueSchema,
  secretPlaceholderIssuedSchema,
  trustedCliRequestSchema,
  type DeviceSignedApproval,
  type SecretPlaceholderIssue,
} from '@verity/secret-contracts';
import { z } from 'zod';

import { RestrictedHttpJsonRejectedError } from './restricted-http-json-connector.js';
import { SafeApprovalRefusedError } from './safe-approval-devices.js';
import { sealedValueFingerprint, sha256 } from './secret-safe-protection.js';
import {
  secretSourceSchema,
  type BuiltinSecretSource,
  type SecretReleaseSource,
} from './secret-safe-source.js';
import type { SecretPlaceholderRegistry } from './secret-placeholder-registry.js';
import {
  PLACEHOLDER_VALUE_BYTES,
  PLACEHOLDER_VALUE_MIN_BYTES,
  SecretPlaceholderRefusedError,
} from './secret-placeholder-socket.js';

const cliDeliverySchema = z.discriminatedUnion('delivery', [
  z.object({ delivery: z.literal('plaintext'), source: secretSourceSchema }).strict(),
  z
    .object({
      delivery: z.literal('placeholder'),
      source: secretSourceSchema,
      placeholder: secretPlaceholderIssueSchema,
    })
    .strict(),
]);
export const cliReleaseFrameSchema = z
  .object({
    type: z.literal('cli-release'),
    projectId: secretContractIdSchema,
    request: trustedCliRequestSchema,
    deliveries: z.array(cliDeliverySchema).min(1).max(MAX_TRUSTED_CLI_SECRETS),
    approval: deviceSignedApprovalSchema.optional(),
  })
  .strict();
export const cliReleaseAnswerSchema = z
  .object({
    type: z.literal('cli-released'),
    deliveries: z
      .array(
        z.discriminatedUnion('delivery', [
          z.object({ delivery: z.literal('plaintext'), value: base64Schema }).strict(),
          secretPlaceholderIssuedSchema.extend({ delivery: z.literal('placeholder') }),
        ]),
      )
      .max(MAX_TRUSTED_CLI_SECRETS),
  })
  .strict();

export type SafeCliDelivery = z.input<typeof cliDeliverySchema>;

/** One signed CLI start can issue both forms of delivery, with one replay record. */
export async function releaseCliDeliveries(
  frame: z.infer<typeof cliReleaseFrameSchema>,
  options: {
    registry: SecretPlaceholderRegistry | undefined;
    projectOfPeer: (fingerprint: string) => string | undefined;
    authorize: (
      approval: DeviceSignedApproval,
      secrets: readonly BuiltinSecretSource['secret'][],
      verifyOnly: boolean,
      beforeCommit?: () => Promise<void>,
    ) => Promise<void>;
    checkEmergencyUse: (secrets: readonly BuiltinSecretSource['secret'][]) => Promise<void>;
    recheck: (secrets: readonly BuiltinSecretSource['secret'][]) => Promise<void>;
    resolve: (source: SecretReleaseSource) => Promise<Uint8Array>;
    logReleases: (secrets: readonly BuiltinSecretSource['secret'][]) => Promise<void>;
    signal: AbortSignal;
    releaseValueBytes: number;
    frameBytes: number;
    checkProtectionState?: (() => Promise<void>) | undefined;
  },
): Promise<z.infer<typeof cliReleaseAnswerSchema>> {
  const { approval, deliveries, projectId, request } = frame;
  const statement = approval?.statement;
  if (statement !== undefined && statement.kind !== 'cli')
    throw new SafeApprovalRefusedError('wrong-kind');
  if (
    deliveries.length !== request.secrets.length ||
    (statement !== undefined &&
      (statement.projectId !== projectId ||
        statement.requestSha256 !== sha256(deviceApprovalRequestPreimage('cli', request))))
  ) {
    throw new SafeApprovalRefusedError('malformed');
  }
  const { registry } = options;
  const stopRevision = registry?.stopRevision;
  const validPeer = (binding: SecretPlaceholderIssue) =>
    binding.purpose === 'cli' &&
    binding.projectId === projectId &&
    options.projectOfPeer(binding.peerFingerprint) === projectId;
  const expected: Extract<DeviceSignedApproval['statement'], { kind: 'cli' }>['secrets'] = [];
  const sourceForAlias = new Map<string, string>();
  for (const [index, delivery] of deliveries.entries()) {
    const requested = request.secrets[index]!;
    if (
      delivery.source.reference !== requested.secretAlias ||
      (requested.plaintext === true && delivery.delivery !== 'plaintext') ||
      (delivery.delivery === 'placeholder' &&
        (registry === undefined || !validPeer(delivery.placeholder)))
    ) {
      throw new SafeApprovalRefusedError('malformed');
    }
    const sourceFingerprint = sha256(canonicalJson(delivery.source));
    const previousSource = sourceForAlias.get(requested.secretAlias);
    if (previousSource !== undefined && previousSource !== sourceFingerprint) {
      throw new SafeApprovalRefusedError('malformed');
    }
    sourceForAlias.set(requested.secretAlias, sourceFingerprint);
    if (!('storage' in delivery.source)) continue;
    const { id, version, projectId: ownerProjectId } = delivery.source.secret;
    const binding = {
      alias: requested.secretAlias,
      env: requested.env,
      ownerProjectId,
      secretId: id,
      version,
      valueSha256: sealedValueFingerprint(delivery.source.secret),
    };
    expected.push(
      delivery.delivery === 'placeholder'
        ? {
            ...binding,
            delivery: delivery.delivery,
            destinations: [...delivery.placeholder.destinations].sort(),
          }
        : { ...binding, delivery: delivery.delivery },
    );
  }
  const secrets = deliveries.flatMap(({ source }) => ('storage' in source ? [source.secret] : []));
  if (secrets.length !== deliveries.length) {
    await options.checkEmergencyUse(secrets);
    throw new SafeApprovalRefusedError('unavailable');
  }
  if (approval === undefined || statement === undefined) {
    await options.checkEmergencyUse(secrets);
    throw new SafeApprovalRefusedError('approval-required');
  }
  const sortByEnv = (a: { env: string }, b: { env: string }) => a.env.localeCompare(b.env);
  if (
    canonicalJson(expected.sort(sortByEnv)) !==
    canonicalJson(
      statement.secrets
        .map((entry) =>
          entry.delivery === 'placeholder'
            ? { ...entry, destinations: [...entry.destinations].sort() }
            : entry,
        )
        .sort(sortByEnv),
    )
  ) {
    throw new SafeApprovalRefusedError('malformed');
  }
  await options.authorize(approval, secrets, true);

  const values: Uint8Array[] = [];
  const issued: string[] = [];
  let releaseReservation: (() => void) | undefined;
  try {
    for (const item of deliveries) {
      const source = item.source;
      const value = await options.resolve(source);
      values.push(value);
      if (item.delivery === 'plaintext') {
        if (value.length === 0 || value.length > options.releaseValueBytes)
          throw new RestrictedHttpJsonRejectedError();
      } else if (
        value.length < PLACEHOLDER_VALUE_MIN_BYTES ||
        value.length > PLACEHOLDER_VALUE_BYTES
      ) {
        throw new SecretPlaceholderRefusedError();
      }
    }
    // Base64 is ASCII and never needs JSON escaping. Reserve room for structural
    // fields and the fixed-size placeholder tokens before spending the approval.
    const overhead = 256 * (deliveries.length + 1);
    const encodedBytes = values.reduce(
      (total, value, index) =>
        total + (deliveries[index]?.delivery === 'plaintext' ? Math.ceil(value.length / 3) * 4 : 0),
      overhead,
    );
    if (encodedBytes >= options.frameBytes) throw new SafeApprovalRefusedError('busy');
    const placeholders = deliveries.filter((item) => item.delivery === 'placeholder');
    if (placeholders.some(({ placeholder }) => !validPeer(placeholder))) {
      throw new SecretPlaceholderRefusedError();
    }
    if (placeholders.length > 0) releaseReservation = registry?.reserve(placeholders.length);
    options.signal.throwIfAborted();
    await options.authorize(approval, secrets, false, async () => {
      if (placeholders.some(({ placeholder }) => !validPeer(placeholder))) {
        throw new SecretPlaceholderRefusedError();
      }
      await options.logReleases(
        deliveries.flatMap(({ delivery, source }) =>
          delivery === 'plaintext' && 'storage' in source ? [source.secret] : [],
        ),
      );
      options.signal.throwIfAborted();
      if (placeholders.some(({ placeholder }) => !validPeer(placeholder))) {
        throw new SecretPlaceholderRefusedError();
      }
    });
    await options.recheck(secrets);
    releaseReservation?.();
    const expiry = Date.parse(statement.expiresAt);
    if (Date.now() >= expiry || options.signal.aborted)
      throw new SafeApprovalRefusedError('expired');
    const result = deliveries.map((item, index) => {
      const value = values[index]!;
      if (item.delivery === 'plaintext') {
        return {
          delivery: item.delivery,
          value: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64'),
        };
      }
      if (registry === undefined || !validPeer(item.placeholder))
        throw new SecretPlaceholderRefusedError();
      const placeholder = registry.issue(item.placeholder, value, {
        approvalExpiresAtMs: expiry,
        secret: 'storage' in item.source ? item.source.secret : undefined,
        protectionRevision: registry.protectionRevision,
        stopRevision,
        checkProtectionState: options.checkProtectionState,
      });
      issued.push(placeholder.placeholder);
      return { delivery: item.delivery, ...placeholder };
    });
    return { type: 'cli-released', deliveries: result };
  } catch (error) {
    for (const placeholder of issued) registry?.revoke(placeholder);
    throw error;
  } finally {
    releaseReservation?.();
    for (const value of values) value.fill(0);
  }
}
