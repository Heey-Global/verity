import { sha256 } from '@noble/hashes/sha2.js';
import {
  DEVICE_APPROVAL_MAX_SECONDS,
  brokeredHttpRequestSchema,
  canonicalJson,
  cliApprovalSecrets,
  devServerApprovalSecrets,
  deviceApprovalRequestPreimage,
  httpApprovalSecrets,
  safeImportBindingText,
  secretApprovalCardSchema,
  secretApprovalNeedsDevice,
  trustedCliRequestSchema,
  type DeviceApprovalStatement,
  type EmergencyStopState,
  type SafeImportBinding,
  type SafeImportEnvelope,
  type SecretApprovalCard,
  type SecretApprovalDelivery,
} from '@verity/secret-contracts';

export { secretApprovalNeedsDevice, type SecretApprovalCard };

/**
 * Statements a registered device signs to allow one use of protected secrets (ADR 0038):
 * a brokered HTTP request, a trusted CLI command, or the starts of a managed dev server.
 * The app builds them from the very request its card shows, so the Safe, which computes
 * the same digest from the request it executes, refuses anything else.
 */

/** Keys the Server adds to a card's input for the app; none is part of the request. */
const PRESENTATION_KEYS = ['secretDestination', 'secretDelivery', 'secretApproval'] as const;

/** The request a card shows, without what the Server added to describe it. */
export function shownRequest(input: unknown): Record<string, unknown> {
  const request = { ...(input as Record<string, unknown>) };
  for (const key of PRESENTATION_KEYS) delete request[key];
  return request;
}

/**
 * The card's `secretApproval`: null when the Server sent none (a request without built-in
 * secrets, or an older Server), `unreadable` when it cannot be read. An unreadable one
 * may hide a protected secret, so the card offers no unsigned allow for it.
 */
export function secretApprovalOf(input: unknown): SecretApprovalCard | 'unreadable' | null {
  const value = (input as { secretApproval?: unknown } | null)?.secretApproval;
  if (value === undefined || value === null) return null;
  const parsed = secretApprovalCardSchema.safeParse(value);
  return parsed.success ? parsed.data : 'unreadable';
}

type Random = (bytes: number) => Uint8Array;

/** What the signing device and its Safe add to every statement. */
export interface StatementContext {
  /** SHA-256 of the Safe's import key as this app pinned it (ADR 0035). */
  safe: string;
  signerKeyId: string;
  now: number;
  random: Random;
}

/** A use of protected secrets, described by the request the card shows. */
export type SecretUse =
  | { kind: 'http'; request: unknown }
  | { kind: 'cli'; request: unknown; delivery: readonly SecretApprovalDelivery[] }
  /** `once`: Allow once, signed for the five minutes it covers starts. */
  | { kind: 'dev-server'; request: DevServerStart; once?: boolean };

/** A managed dev server's start as its view shows it, with each secret's delivery. */
export interface DevServerStart {
  serverId: string;
  command: string;
  workdir: string;
  secretBindings: readonly { secretAlias: string; env: string }[];
  delivery: readonly SecretApprovalDelivery[];
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function sha256Hex(text: string): string {
  return hex(sha256(new TextEncoder().encode(text)));
}

function base64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/gu, '-')
    .replace(/\//gu, '_')
    .replace(/=+$/u, '');
}

/** Whole seconds, so every platform writes the same timestamp text. */
function isoSeconds(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(/\.\d{3}Z$/u, 'Z');
}

/**
 * The managed dev server request a `dev-server` statement signs, as the Server builds
 * it: bindings in the stored order (sorted by variable), each with its delivery. Throws
 * when a secret has no delivery, since nothing can be signed for it.
 */
export function devServerApprovalRequest(start: DevServerStart) {
  const how = new Map(start.delivery.map((entry) => [entry.reference, entry]));
  const bindings = [...start.secretBindings].sort((a, b) =>
    a.env < b.env ? -1 : a.env > b.env ? 1 : 0,
  );
  return {
    serverId: start.serverId,
    command: start.command,
    workdir: start.workdir,
    secretBindings: bindings.map(({ secretAlias, env }) => {
      const entry = how.get(secretAlias);
      if (entry === undefined) throw new TypeError(`no delivery for ${secretAlias}`);
      return entry.delivery === 'placeholder'
        ? {
            secretAlias,
            env,
            delivery: 'placeholder' as const,
            destinations: [...entry.destinations],
          }
        : { secretAlias, env, delivery: 'plaintext' as const };
    }),
  };
}

/** "Allow once" on a dev server covers its starts for five minutes, as the Server does. */
export const DEV_SERVER_ONCE_MS = 5 * 60_000;

/**
 * The statement to sign for `use`, valid for the longest time its kind allows minus a
 * minute, so a slow biometric check still reaches the Safe in time. Throws when the card
 * does not describe every secret the request names: such a statement would be refused.
 */
export function secretUseStatement(
  card: SecretApprovalCard,
  use: SecretUse,
  context: StatementContext,
): DeviceApprovalStatement {
  const lifetime =
    use.kind === 'dev-server' && use.once === true
      ? DEV_SERVER_ONCE_MS
      : (DEVICE_APPROVAL_MAX_SECONDS[use.kind] - 60) * 1000;
  const common = {
    v: 1 as const,
    safe: context.safe,
    approvalId: base64Url(context.random(16)),
    deviceKeyId: context.signerKeyId,
    issuedAt: isoSeconds(context.now),
    expiresAt: isoSeconds(context.now + lifetime),
    projectId: card.projectId,
  };
  if (use.kind === 'http') {
    // Parsed as the Safe parses it, so defaults such as the method are part of the digest.
    const request = brokeredHttpRequestSchema.parse(shownRequest(use.request));
    return {
      ...common,
      kind: 'http',
      secrets: httpApprovalSecrets(card, request),
      requestSha256: sha256Hex(deviceApprovalRequestPreimage('http', request)),
      host: new URL(request.url).hostname,
    };
  }
  if (use.kind === 'cli') {
    const request = trustedCliRequestSchema.parse(shownRequest(use.request));
    return {
      ...common,
      kind: 'cli',
      secrets: cliApprovalSecrets(card, request, use.delivery),
      requestSha256: sha256Hex(deviceApprovalRequestPreimage('cli', request)),
    };
  }
  const request = devServerApprovalRequest(use.request);
  return {
    ...common,
    kind: 'dev-server',
    secrets: devServerApprovalSecrets(card, request),
    requestSha256: sha256Hex(deviceApprovalRequestPreimage('dev-server', request)),
  };
}

/** What every statement of this device carries, valid as long as `kind` allows minus a minute. */
export function statementBase(
  kind: keyof typeof DEVICE_APPROVAL_MAX_SECONDS,
  context: StatementContext,
) {
  const lifetime = (DEVICE_APPROVAL_MAX_SECONDS[kind] - 60) * 1000;
  return {
    v: 1 as const,
    safe: context.safe,
    approvalId: base64Url(context.random(16)),
    deviceKeyId: context.signerKeyId,
    issuedAt: isoSeconds(context.now),
    expiresAt: isoSeconds(context.now + lifetime),
  };
}

/**
 * The `value` statement for a protected secret's new value (ADR 0038): it names the
 * secret, the new version and the digests of the binding and the envelope exactly as the
 * Safe computes them, so the Safe stores only this ciphertext for this version.
 */
export function secretValueStatement(
  binding: SafeImportBinding,
  envelope: SafeImportEnvelope,
  context: StatementContext,
): DeviceApprovalStatement {
  return {
    ...statementBase('value', context),
    kind: 'value',
    projectId: binding.projectId,
    secretId: binding.secretId,
    version: binding.version,
    bindingSha256: sha256Hex(safeImportBindingText(binding)),
    envelopeSha256: sha256Hex(canonicalJson(envelope)),
  };
}

/**
 * The `protection` statement that switches a secret's protection (ADR 0038). It names
 * the stored value the person saw; removing protection also names the activation it ends.
 */
export function secretProtectionStatement(
  change: {
    projectId: string;
    secretId: string;
    protection: 'none' | 'device';
    current: { version: number; valueSha256: string };
    revision?: string | undefined;
  },
  context: StatementContext,
): DeviceApprovalStatement {
  return {
    ...statementBase('protection', context),
    kind: 'protection',
    projectId: change.projectId,
    secretId: change.secretId,
    protection: change.protection,
    current: change.current,
    ...(change.revision === undefined ? {} : { revision: change.revision }),
  };
}

/**
 * The `resume` statement that ends a project's emergency stop (ADR 0038). It names the
 * number and cause of the stop the person saw: a canary that fires meanwhile starts a
 * stop with another number, which this statement then cannot end.
 */
export function emergencyResumeStatement(
  stop: Extract<EmergencyStopState, { stopped: true }>,
  context: StatementContext,
): DeviceApprovalStatement {
  return {
    ...statementBase('resume', context),
    kind: 'resume',
    projectId: stop.projectId,
    stopSequence: stop.sequence,
    cause: stop.cause,
  };
}
