import type { SecretAccess } from './secret-access.js';
import {
  brokeredHttpRequestAliases,
  brokeredHttpRequestSchema,
  trustedCliRequestSchema,
  type DeviceSignedApproval,
} from '@verity/secret-contracts';

import {
  assertBrokeredDopplerBinding,
  brokeredDopplerSnapshot,
  type BrokeredDopplerBinding,
} from './brokered-doppler-binding.js';
import { referencedBindings, type ProjectSecretSource } from './doppler-secret-reference.js';
import type { SecretDestinationPolicy } from './secret-destination-policy.js';
import {
  restrictedHttpJsonRequestSchema,
  type RestrictedHttpJsonTransport,
} from './restricted-http-json-connector.js';

/** One of the project's secret sources: a Doppler binding (ADR 0031) or a built-in
 *  secret (ADR 0035). */
export type BrokeredHttpProjectBinding = ProjectSecretSource;

/** The sources a call's references read from, as its approval is bound to them, with
 *  the references a command receives in plaintext. */
export function referencedSnapshot(
  bindings: readonly ProjectSecretSource[],
  references: readonly string[],
  plaintext: readonly string[] = [],
): BrokeredDopplerBinding {
  return brokeredDopplerSnapshot(referencedBindings(bindings, references), plaintext);
}

/** Every secret reference a secret tool request reads; a malformed request reads none
 *  and is refused, so it cannot be approved against an unknown binding. */
export function brokeredSecretReferences(
  toolName: 'verity_http_request' | 'verity_secret_run',
  request: unknown,
): readonly string[] {
  if (toolName === 'verity_http_request')
    return brokeredHttpRequestAliases(brokeredHttpRequestSchema.parse(request));
  return trustedCliRequestSchema.parse(request).secrets.map((entry) => entry.secretAlias);
}

export type BrokeredToolCall = {
  id: string;
  consumptionId?: string;
  name: 'verity_http_request' | 'verity_secret_run';
  input: unknown;
  /** Trusted gateway authority; never read from tool arguments. */
  approvedBinding?: BrokeredDopplerBinding;
  /** Signed on a device for a protected secret (ADR 0038); the Safe checks it. */
  deviceApproval?: DeviceSignedApproval;
};

export type BrokeredHttpToolResult = {
  status: number;
  body: unknown;
  truncated?: boolean;
  note?: 'body withheld (undecodable)' | 'body withheld (truncated)';
};

/** Keep the complete encoded MCP result within the gateway response envelope. */
const MAX_RELAY_RESULT_BYTES = 32 * 1024;

function boundRelayResult(result: BrokeredHttpToolResult): BrokeredHttpToolResult {
  const serializedResult = JSON.stringify(result);
  if (
    serializedResult === undefined ||
    Buffer.byteLength(serializedResult, 'utf8') <= MAX_RELAY_RESULT_BYTES
  ) {
    return result;
  }
  // Never relay a partial body: a cut may expose an unredactable secret prefix.
  return {
    status: result.status,
    body: null,
    truncated: true,
    note: 'body withheld (truncated)',
  };
}

export function createBrokeredHttpTool(options: {
  requireApprovalBinding?: boolean;
  getProjectBindings: (projectId: string) => Promise<readonly ProjectSecretSource[]>;
  secretAccess: Pick<SecretAccess, 'useHttp' | 'recordUse'>;
  consumeApproval: (input: {
    projectId: string;
    sessionId: string;
    turnId: string;
    callId: string;
    requestHash: string;
  }) => Promise<boolean>;
  /** Local delivery only; the Safe service brings its own transport. */
  transport?: RestrictedHttpJsonTransport;
  /** Refuses hosts outside a secret's destinations (ADR 0036). */
  destinations?: Pick<SecretDestinationPolicy, 'assertHost'>;
}) {
  return async (
    projectId: string,
    sessionId: string,
    turnId: string,
    call: BrokeredToolCall,
  ): Promise<BrokeredHttpToolResult> => {
    if (call.name !== 'verity_http_request') {
      throw new Error('invalid brokered HTTP tool call');
    }
    const request = restrictedHttpJsonRequestSchema.parse(call.input);
    if (options.requireApprovalBinding && call.approvedBinding === undefined)
      throw new Error('approved Doppler binding is required');
    const references = brokeredHttpRequestAliases(request);
    const current = async () =>
      referencedSnapshot(await options.getProjectBindings(projectId), references);
    const bindings = await options.getProjectBindings(projectId);
    const binding = referencedSnapshot(bindings, references);
    assertBrokeredDopplerBinding(binding, call.approvedBinding);
    const host = new URL(request.url).hostname;
    await options.destinations?.assertHost(bindings, references, host);
    const result = await options.secretAccess.useHttp({
      request,
      projectId,
      sessionId,
      turnId,
      bindings,
      ...(options.transport === undefined ? {} : { transport: options.transport }),
      ...(call.deviceApproval === undefined ? {} : { deviceApproval: call.deviceApproval }),
      consumeApproval: async (requestHash) => {
        assertBrokeredDopplerBinding(await current(), binding);
        // A destination removed after the card was shown still stops the request.
        await options.destinations?.assertHost(
          await options.getProjectBindings(projectId),
          references,
          host,
        );
        const consumed = await options.consumeApproval({
          projectId,
          sessionId,
          turnId,
          callId: call.consumptionId ?? call.id,
          requestHash,
        });
        assertBrokeredDopplerBinding(await current(), binding);
        if (consumed && options.secretAccess.recordUse !== undefined) {
          await options.secretAccess.recordUse({
            projectId,
            person: { sessionId, turnId },
            references,
            delivery: 'http',
            targetHost: host,
            sources: bindings,
          });
          assertBrokeredDopplerBinding(await current(), binding);
        }
        return consumed;
      },
    });
    return boundRelayResult({
      status: result.status,
      body: result.body ?? null,
      ...(result.truncated === true ? { truncated: true } : {}),
      ...(result.note === undefined ? {} : { note: result.note }),
    });
  };
}

// The CLI streaming entry point shares the HTTP secret broker transport policy.
export { createBrokeredForgeProxy } from './brokered-forge-proxy.js';
