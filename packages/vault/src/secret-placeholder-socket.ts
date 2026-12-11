import {
  secretPlaceholderIssueSchema,
  secretPlaceholderIssuedSchema,
  secretPlaceholderRenewSchema,
  secretPlaceholderRevokeSchema,
} from '@verity/secret-contracts';
import { z } from 'zod';

import type { SecretPlaceholderRegistry } from './secret-placeholder-registry.js';

/**
 * The placeholder dialogues on the Safe socket (ADR 0036): `placeholder-issue` binds a
 * fresh placeholder to a secret value the Safe resolves itself, `placeholder-renew`
 * extends and narrows a live one, and `placeholder-revoke` ends one. The value never
 * leaves the Safe on any of them; the Server only ever sees the placeholder.
 */

/** The largest value the Safe binds to a placeholder: tokens and keys, including PEM ones.
 *  Every live value is searched in every response, so this stays far below `release`. */
export const PLACEHOLDER_VALUE_BYTES = 16 * 1024;
/** The shortest: a shorter value, redacted from every response, would mangle them. */
export const PLACEHOLDER_VALUE_MIN_BYTES = 8;

const placeholderIssueFrameSchema = z
  .object({
    type: z.literal('placeholder-issue'),
    version: z.literal(1),
    request: secretPlaceholderIssueSchema,
    /** Checked by the caller under the Safe's own source schema, as for `release`. */
    source: z.unknown(),
  })
  .strict();
const placeholderRenewFrameSchema = z
  .object({
    type: z.literal('placeholder-renew'),
    version: z.literal(1),
    request: secretPlaceholderRenewSchema,
  })
  .strict();
const placeholderRevokeFrameSchema = z
  .object({
    type: z.literal('placeholder-revoke'),
    version: z.literal(1),
    request: secretPlaceholderRevokeSchema,
  })
  .strict();

/** The answer to an issue or a renewal. */
export const placeholderFrameSchema = secretPlaceholderIssuedSchema.extend({
  type: z.literal('placeholder'),
});
export const placeholderRevokedFrameSchema = z.object({ type: z.literal('revoked') }).strict();

/** The answer frame, built field by field: nothing else of the registry's reaches it. */
function placeholderFrame(issued: {
  placeholder: string;
  expiresAt: string;
}): z.infer<typeof placeholderFrameSchema> {
  return { type: 'placeholder', placeholder: issued.placeholder, expiresAt: issued.expiresAt };
}

/** The placeholder could not be issued or renewed; it carries no detail. */
export class SecretPlaceholderRefusedError extends Error {
  constructor() {
    super('The Safe refused the placeholder');
    this.name = 'SecretPlaceholderRefusedError';
  }
}

/**
 * The answer frame to a placeholder dialogue, or `undefined` when `frame` is none.
 * `resolve` reads the value of a source the caller validated and owns the returned
 * buffer, which is wiped here once the registry holds its own copy. Every refusal
 * throws {@link SecretPlaceholderRefusedError} or the resolver's own error.
 */
export async function answerPlaceholderFrame(
  frame: unknown,
  options: {
    registry: SecretPlaceholderRegistry | undefined;
    secretIdentity?: () => { id: string; projectId: string } | undefined;
    checkProtectionState?: (() => Promise<void>) | undefined;
    resolve: (source: unknown, projectId: string) => Promise<Uint8Array>;
    /** The project whose sandbox presents this egress certificate, from the gateway's own
     *  peer bindings; a placeholder is bound only to a peer of its own project. */
    projectOfPeer: (fingerprint: string) => string | undefined;
  },
): Promise<object | undefined> {
  const issue = placeholderIssueFrameSchema.safeParse(frame);
  const renew = issue.success ? undefined : placeholderRenewFrameSchema.safeParse(frame);
  const revoke =
    issue.success || renew?.success === true
      ? undefined
      : placeholderRevokeFrameSchema.safeParse(frame);
  if (!issue.success && renew?.success !== true && revoke?.success !== true) {
    // A malformed placeholder frame is refused here, never left to another dialogue.
    const type = (frame as { type?: unknown } | null)?.type;
    if (typeof type === 'string' && type.startsWith('placeholder-')) {
      throw new SecretPlaceholderRefusedError();
    }
    return undefined;
  }
  const { registry } = options;
  if (revoke?.success === true) {
    // Without a running gateway every placeholder has already ended, so a revoke, and
    // the Server's retry of one, still succeeds.
    registry?.revoke(revoke.data.request.placeholder);
    return { type: 'revoked' } satisfies z.infer<typeof placeholderRevokedFrameSchema>;
  }
  if (registry === undefined) throw new SecretPlaceholderRefusedError();

  if (renew?.success === true) {
    const renewed = registry.renew(renew.data.request);
    if (renewed === undefined) throw new SecretPlaceholderRefusedError();
    return placeholderFrame(renewed);
  }
  if (!issue.success) return undefined;
  // Checked before the value is resolved: a value never goes to another project's sandbox.
  const { projectId, peerFingerprint } = issue.data.request;
  if (options.projectOfPeer(peerFingerprint) !== projectId) {
    throw new SecretPlaceholderRefusedError();
  }
  const protectionRevision = registry.protectionRevision;
  const stopRevision = registry.stopRevision;
  const value = await options.resolve(issue.data.source, projectId);
  try {
    if (value.length < PLACEHOLDER_VALUE_MIN_BYTES || value.length > PLACEHOLDER_VALUE_BYTES) {
      throw new SecretPlaceholderRefusedError();
    }
    // Again after the value arrived: a configuration may have rebound the peer meanwhile,
    // and its sweep only reached placeholders that already existed.
    if (options.projectOfPeer(peerFingerprint) !== projectId) {
      throw new SecretPlaceholderRefusedError();
    }
    const issued = registry.issue(issue.data.request, value, {
      secret: options.secretIdentity?.(),
      checkProtectionState: options.checkProtectionState,
      protectionRevision,
      stopRevision,
    });
    return placeholderFrame(issued);
  } catch (error) {
    if (error instanceof SecretPlaceholderRefusedError) throw error;
    throw new SecretPlaceholderRefusedError();
  } finally {
    value.fill(0);
  }
}
