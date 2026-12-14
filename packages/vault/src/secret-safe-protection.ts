import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { SecretPlaceholderRegistry } from './secret-placeholder-registry.js';

import {
  brokeredHttpRequestAliases,
  brokeredHttpRequestSchema,
  canonicalJson,
  deviceSignedApprovalSchema,
  deviceApprovalIdSchema,
  positiveVersionSchema,
  secretContractIdSchema,
  secretProtectionSchema,
  safeImportBindingText,
  type SafeImportBinding,
  type SafeImportEnvelope,
  deviceApprovalRequestPreimage,
  type DeviceSignedApproval,
} from '@verity/secret-contracts';

import {
  SafeApprovalRefusedError,
  secretProtection,
  type SafeApprovalState,
} from './safe-approval-devices.js';
import type { SealedValue, WrappedOwnerKey } from './safe-keyring.js';
import {
  builtinSourceSchema,
  type BuiltinSecretSource,
  type SecretHttpSource,
} from './secret-safe-source.js';

type BuiltinIdentity = Pick<BuiltinSecretSource['secret'], 'id' | 'projectId' | 'version'> &
  SealedValue;

export function sealedValueFingerprint({ keyId, nonce, ciphertext }: SealedValue): string {
  return sha256(canonicalJson({ keyId, nonce, ciphertext }));
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

import {
  approvalTransaction,
  transactSecretUse,
  assertProjectsRunning,
  requiresEmergencyState,
  type ApprovalContext,
} from './secret-safe-emergency.js';

function protectionFor(state: SafeApprovalState, secret: BuiltinIdentity) {
  return secretProtection(state, { projectId: secret.projectId, secretId: secret.id });
}

function protectedUse(state: SafeApprovalState, secret: BuiltinIdentity): boolean {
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
export function createCliApprovalFence(
  context: ApprovalContext,
  signal: AbortSignal,
  projectId?: string,
  /** A dev-server start, whose approval covers restarts until its signed end (ADR 0038). */
  reusable = false,
) {
  let committedRevisions: readonly (string | undefined)[] = [];
  const revisionsFor = (state: SafeApprovalState, secrets: readonly BuiltinIdentity[]) =>
    secrets.map((secret) => {
      protectedUse(state, secret);
      return protectionFor(state, secret)?.revision;
    });
  const transact = (
    secrets: readonly BuiltinIdentity[],
    prepare: Parameters<typeof approvalTransaction<void>>[1],
  ) =>
    projectId === undefined
      ? approvalTransaction(context, prepare)
      : transactSecretUse(context, projectId, secrets, prepare);
  return {
    authorize: (
      approval: DeviceSignedApproval,
      secrets: readonly BuiltinIdentity[],
      verifyOnly: boolean,
      beforeCommit?: () => Promise<void>,
    ) =>
      transact(secrets, (state) => {
        signal.throwIfAborted();
        const revisions = revisionsFor(state, secrets);
        if (!verifyOnly) committedRevisions = revisions;
        return {
          result: undefined,
          approval,
          verifyOnly,
          ...(reusable ? { reuse: revisions.map((revision) => revision ?? null) } : {}),
          ...(beforeCommit === undefined ? {} : { beforeCommit }),
        };
      }),
    recheck: (secrets: readonly BuiltinIdentity[]) =>
      transact(secrets, (state) => {
        const current = revisionsFor(state, secrets);
        if (current.some((revision, index) => revision !== committedRevisions[index])) {
          throw new SafeApprovalRefusedError('approval-required');
        }
        return { result: undefined };
      }),
  };
}

export async function assertLegacyUse(
  context: ApprovalContext,
  secret: BuiltinIdentity,
  projectId = secret.projectId,
): Promise<void> {
  if (context.approvalStatePath === undefined) return;
  await transactSecretUse(context, projectId, [secret], (state) => {
    if (protectedUse(state, secret)) throw new SafeApprovalRefusedError('approval-required');
    return { result: undefined };
  });
}

export async function assertResealAllowed(
  context: ApprovalContext,
  secret: BuiltinIdentity,
): Promise<void> {
  if (context.approvalStatePath === undefined) return;
  await approvalTransaction(context, (state) => {
    assertProjectsRunning(state, [secret.projectId]);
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
  signal?: AbortSignal,
) {
  if (!requiresEmergencyState(context) && frame.approval === undefined) return;
  const parsed = brokeredHttpRequestSchema.safeParse(frame.request);
  if (!parsed.success) throw new SafeApprovalRefusedError('malformed');
  const sources = new Map(frame.secrets.map((source) => [source.reference, source]));
  const aliases = brokeredHttpRequestAliases(parsed.data);
  const secrets = aliases.flatMap((alias) => {
    const source = sources.get(alias);
    return source !== undefined && 'storage' in source ? [{ alias, secret: source.secret }] : [];
  });
  const identities = secrets.map(({ secret }) => secret);
  await transactSecretUse(context, frame.projectId, identities, (state) => {
    signal?.throwIfAborted();

    const required = secrets.map(({ secret }) => protectedUse(state, secret)).includes(true);
    const approval = frame.approval;
    if (!required && approval === undefined) return { result: undefined };
    if (approval === undefined) throw new SafeApprovalRefusedError('approval-required');
    if (secrets.length !== aliases.length) throw new SafeApprovalRefusedError('unavailable');
    const { statement } = approval;
    if (statement.kind !== 'http') throw new SafeApprovalRefusedError('wrong-kind');
    const byAlias = (a: { alias: string }, b: { alias: string }) => a.alias.localeCompare(b.alias);
    const expected = secrets
      .map(({ alias, secret }) => ({
        alias,
        ownerProjectId: secret.projectId,
        valueSha256: sealedValueFingerprint(secret),
        secretId: secret.id,
        version: secret.version,
      }))
      .sort(byAlias);
    const signed = [...statement.secrets].sort(byAlias);
    if (
      statement.projectId !== frame.projectId ||
      statement.host !== new URL(parsed.data.url).hostname ||
      statement.requestSha256 !== sha256(deviceApprovalRequestPreimage('http', parsed.data)) ||
      canonicalJson(expected) !== canonicalJson(signed)
    ) {
      throw new SafeApprovalRefusedError('malformed');
    }
    return {
      result: undefined,
      approval,
      verifyOnly,
      beforeCommit: () => signal?.throwIfAborted(),
    };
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
    current: builtinSourceSchema.omit({ reference: true }).optional(),
  })
  .strict();
export const protectionAnswerSchema = z
  .object({
    type: z.literal('secret-protection'),
    protection: secretProtectionSchema,
    version: positiveVersionSchema.optional(),
    revision: deviceApprovalIdSchema.optional(),
    valueSha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/u)
      .optional(),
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
      return {
        result: {
          protection: entry?.protection ?? 'none',
          version: entry?.version,
          valueSha256: entry?.valueSha256,
          revision: entry?.revision,
        },
      };
    }
    const { statement } = approval;
    if (statement.kind !== 'protection') throw new SafeApprovalRefusedError('wrong-kind');
    assertProjectsRunning(state, [frame.projectId]);
    if (statement.projectId !== frame.projectId || statement.secretId !== frame.secretId) {
      throw new SafeApprovalRefusedError('malformed');
    }
    if (
      (entry?.protection === 'canary' || statement.revision !== undefined) &&
      statement.revision !== entry?.revision
    ) {
      throw new SafeApprovalRefusedError('malformed');
    }
    const { current } = statement;
    const pinned = entry?.version === current.version && entry.valueSha256 === current.valueSha256;
    if (statement.protection === 'none') {
      if (!pinned || entry.protection === 'none' || statement.revision !== entry.revision)
        throw new SafeApprovalRefusedError('malformed');
      return {
        result: {
          protection: statement.protection,
          version: undefined,
          valueSha256: undefined,
          revision: undefined,
        },
        approval,
        protection: { projectId: frame.projectId, secretId: frame.secretId, protection: 'none' },
      };
    }
    {
      const source = frame.current;
      if (
        source === undefined ||
        context.keyring === undefined ||
        source.secret.id !== frame.secretId ||
        source.secret.projectId !== frame.projectId ||
        source.secret.version !== current.version ||
        current.version < (entry?.version ?? 0) ||
        current.valueSha256 !== sealedValueFingerprint(source.secret) ||
        (entry !== undefined &&
          entry.protection !== 'none' &&
          (entry.version !== current.version || entry.valueSha256 !== current.valueSha256))
      ) {
        throw new SafeApprovalRefusedError('malformed');
      }
      context.keyring.openValue(source.secret, source.ownerKey).fill(0);
    }
    const { version, valueSha256 } = current;
    return {
      result: {
        protection: statement.protection,
        version,
        valueSha256,
        revision: approval.statement.approvalId,
      },
      approval,
      protection: {
        projectId: frame.projectId,
        secretId: frame.secretId,
        protection: statement.protection,
        version,
        valueSha256,
        revision: approval.statement.approvalId,
        importReceipt: pinned ? entry.importReceipt : undefined,
      },
    };
  });
  if (frame.approval !== undefined) {
    context.placeholders?.()?.revokeSecret({ id: frame.secretId, projectId: frame.projectId });
  }
  return { type: 'secret-protection', ...result };
}

type ImportedValue = { ownerKey: WrappedOwnerKey; sealed: SealedValue; recovered?: true };

export async function commitProtectedImport(
  context: ApprovalContext,
  frame: {
    binding: SafeImportBinding;
    envelope: SafeImportEnvelope;
    ownerKey?: WrappedOwnerKey | undefined;
    approval?: DeviceSignedApproval | undefined;
  },
  result: ImportedValue,
  reproduce: (key: WrappedOwnerKey, nonce: string) => SealedValue,
): Promise<ImportedValue> {
  const { binding, approval } = frame;
  if (context.approvalStatePath === undefined && approval === undefined) return result;
  return approvalTransaction(context, (state) => {
    assertProjectsRunning(state, [binding.projectId]);
    const entry = secretProtection(state, binding);
    if (entry?.protection === 'canary') throw new SafeApprovalRefusedError('approval-required');
    if ((entry === undefined || entry.protection === 'none') && approval === undefined)
      return { result };
    if (approval === undefined) throw new SafeApprovalRefusedError('approval-required');
    if (entry === undefined || entry.protection === 'none')
      throw new SafeApprovalRefusedError('malformed');
    const { statement } = approval;
    if (statement.kind !== 'value') throw new SafeApprovalRefusedError('wrong-kind');
    if (
      statement.projectId !== binding.projectId ||
      statement.secretId !== binding.secretId ||
      statement.version !== binding.version ||
      statement.bindingSha256 !== sha256(safeImportBindingText(binding)) ||
      statement.envelopeSha256 !== sha256(canonicalJson(frame.envelope))
    ) {
      throw new SafeApprovalRefusedError('malformed');
    }
    const statementSha256 = sha256(canonicalJson(statement));
    const receipt = entry?.importReceipt;
    if (
      receipt?.approvalId === statement.approvalId &&
      receipt.statementSha256 === statementSha256
    ) {
      if (
        frame.ownerKey !== undefined &&
        (receipt.ownerKey.keyId !== frame.ownerKey.keyId ||
          receipt.ownerKey.wrapped !== frame.ownerKey.wrapped)
      )
        throw new SafeApprovalRefusedError('malformed');
      const sealed = reproduce(receipt.ownerKey, receipt.nonce);
      if (sealedValueFingerprint(sealed) !== entry?.valueSha256) {
        throw new SafeApprovalRefusedError('damaged');
      }
      return {
        result: { ownerKey: receipt.ownerKey, sealed, recovered: true },
        approval,
        retry: true,
      };
    }
    if (binding.version <= (entry?.version ?? 0)) throw new SafeApprovalRefusedError('malformed');
    return {
      result,
      approval,
      protection: {
        projectId: binding.projectId,
        secretId: binding.secretId,
        protection: entry?.protection ?? 'none',
        version: binding.version,
        valueSha256: sealedValueFingerprint(result.sealed),
        revision: entry.revision,
        importReceipt: {
          ownerKey: result.ownerKey,
          nonce: result.sealed.nonce,
          statementSha256,
          approvalId: statement.approvalId,
        },
      },
    };
  });
}
