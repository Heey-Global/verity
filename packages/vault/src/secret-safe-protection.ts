import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { SecretPlaceholderRegistry } from './secret-placeholder-registry.js';

import {
  brokeredHttpRequestAliases,
  brokeredHttpRequestSchema,
  canonicalJson,
  deviceSignedApprovalSchema,
  positiveVersionSchema,
  secretContractIdSchema,
  secretProtectionSchema,
  deviceApprovalRequestPreimage,
  type DeviceSignedApproval,
} from '@verity/secret-contracts';

import {
  SafeApprovalRefusedError,
  safeApprovalFingerprint,
  secretProtection,
  transactSafeApproval,
  type SafeApprovalState,
} from './safe-approval-devices.js';
import type { SafeKeyring, SealedValue } from './safe-keyring.js';
import type { BuiltinSecretSource, SecretHttpSource } from './secret-safe-source.js';

type BuiltinIdentity = Pick<BuiltinSecretSource['secret'], 'id' | 'projectId' | 'version'> &
  SealedValue;

export function sealedValueFingerprint({ keyId, nonce, ciphertext }: SealedValue): string {
  return sha256(canonicalJson({ keyId, nonce, ciphertext }));
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

interface ApprovalContext {
  approvalStatePath: string | undefined;
  keyring: SafeKeyring | undefined;
}

export function approvalTransaction<T>(
  context: ApprovalContext,
  prepare: Parameters<typeof transactSafeApproval<T>>[2],
): Promise<T> {
  const { approvalStatePath, keyring } = context;
  if (approvalStatePath === undefined || keyring === undefined) {
    throw new SafeApprovalRefusedError('unavailable');
  }
  return transactSafeApproval(
    approvalStatePath,
    safeApprovalFingerprint(keyring.importKey.publicKey),
    prepare,
  );
}

function protectionFor(state: SafeApprovalState, secret: BuiltinIdentity) {
  return secretProtection(state, { projectId: secret.projectId, secretId: secret.id });
}

export function protectedUse(state: SafeApprovalState, secret: BuiltinIdentity): boolean {
  const entry = protectionFor(state, secret);
  if (
    entry?.protection === 'canary' ||
    (entry?.version !== undefined &&
      entry.protection !== 'none' &&
      (entry.version !== secret.version || entry.valueSha256 !== sealedValueFingerprint(secret)))
  ) {
    throw new SafeApprovalRefusedError('approval-required');
  }
  return entry?.protection === 'device';
}
export async function assertLegacyUse(
  context: ApprovalContext,
  secret: BuiltinIdentity,
): Promise<void> {
  if (context.approvalStatePath === undefined) return;
  await approvalTransaction(context, (state) => {
    if (protectedUse(state, secret)) throw new SafeApprovalRefusedError('approval-required');
    return { result: undefined };
  });
}

export async function authorizeHttp(
  context: ApprovalContext,
  frame: {
    projectId: string;
    request: unknown;
    secrets: readonly SecretHttpSource[];
    approval?: DeviceSignedApproval | undefined;
  },
  verifyOnly = false,
) {
  if (context.approvalStatePath === undefined && frame.approval === undefined) return;
  const parsed = brokeredHttpRequestSchema.safeParse(frame.request);
  if (!parsed.success) throw new SafeApprovalRefusedError('malformed');
  const sources = new Map(frame.secrets.map((source) => [source.reference, source]));
  const secrets = brokeredHttpRequestAliases(parsed.data)
    .map((alias) => sources.get(alias))
    .flatMap((source) => (source !== undefined && 'storage' in source ? [source.secret] : []));
  if (secrets.length === 0 && frame.approval === undefined) return;
  await approvalTransaction(context, (state) => {
    const required = secrets.map((secret) => protectedUse(state, secret)).includes(true);
    const approval = frame.approval;
    if (!required && approval === undefined) return { result: undefined };
    if (approval === undefined) throw new SafeApprovalRefusedError('approval-required');
    const { statement } = approval;
    if (statement.kind !== 'http') throw new SafeApprovalRefusedError('wrong-kind');
    const byId = new Map<string, BuiltinIdentity>();
    for (const secret of secrets) {
      const previous = byId.get(secret.id);
      if (
        previous !== undefined &&
        (previous.version !== secret.version ||
          previous.projectId !== secret.projectId ||
          sealedValueFingerprint(previous) !== sealedValueFingerprint(secret))
      ) {
        throw new SafeApprovalRefusedError('malformed');
      }
      byId.set(secret.id, secret);
    }
    const expected = [...byId.values()]
      .map(({ id, version }) => ({ secretId: id, version }))
      .sort((a, b) => a.secretId.localeCompare(b.secretId));
    const signed = [...statement.secrets].sort((a, b) => a.secretId.localeCompare(b.secretId));
    if (
      statement.projectId !== frame.projectId ||
      statement.host !== new URL(parsed.data.url).hostname ||
      statement.requestSha256 !== sha256(deviceApprovalRequestPreimage('http', parsed.data)) ||
      canonicalJson(expected) !== canonicalJson(signed)
    ) {
      throw new SafeApprovalRefusedError('malformed');
    }
    return { result: undefined, approval, verifyOnly };
  });
  if (
    !verifyOnly &&
    frame.approval !== undefined &&
    Date.now() >= Date.parse(frame.approval.statement.expiresAt)
  ) {
    throw new SafeApprovalRefusedError('expired');
  }
}
const protectionFrameSchema = z
  .object({
    type: z.literal('secret-protection'),
    projectId: secretContractIdSchema,
    secretId: secretContractIdSchema,
    approval: deviceSignedApprovalSchema.optional(),
  })
  .strict();
export const protectionAnswerSchema = z
  .object({
    type: z.literal('secret-protection'),
    protection: secretProtectionSchema,
    version: positiveVersionSchema.optional(),
  })
  .strict();

export async function answerSecretProtection(
  input: unknown,
  context: ApprovalContext & {
    placeholders: (() => SecretPlaceholderRegistry | undefined) | undefined;
  },
): Promise<z.infer<typeof protectionAnswerSchema> | undefined> {
  const parsed = protectionFrameSchema.safeParse(input);
  if (!parsed.success) return undefined;
  const frame = parsed.data;
  const result = await approvalTransaction(context, (state) => {
    const entry = secretProtection(state, frame);
    const approval = frame.approval;
    if (approval === undefined) {
      return { result: { protection: entry?.protection ?? 'none', version: entry?.version } };
    }
    const { statement } = approval;
    if (statement.kind !== 'protection') throw new SafeApprovalRefusedError('wrong-kind');
    if (statement.projectId !== frame.projectId || statement.secretId !== frame.secretId) {
      throw new SafeApprovalRefusedError('malformed');
    }
    return {
      result: { protection: statement.protection, version: entry?.version },
      approval,
      protection: {
        projectId: frame.projectId,
        secretId: frame.secretId,
        protection: statement.protection,
        version: entry?.version,
        valueSha256: entry?.valueSha256,
      },
    };
  });
  if (frame.approval !== undefined) {
    context.placeholders?.()?.revokeSecret({ id: frame.secretId, projectId: frame.projectId });
  }
  return { type: 'secret-protection', ...result };
}
